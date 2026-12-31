import { lstatSync } from "node:fs";
import { InstallerError } from "./confine.mjs";
import {
  applyConfig,
  journalLock,
  writeKitSetting,
  writeLock,
} from "./apply.mjs";
import {
  parseJsonObject,
  getPath,
  releaseOwnedItems,
  renderJson,
  setPath,
} from "./json-merge.mjs";
import {
  KIT_REL,
  effectiveKit,
  permissionsSetting,
  readKitConfig,
  recordPermissions,
  sha256,
} from "./manifest.mjs";
import { detectWorkspaceStacks, readPermissionsCatalog } from "./stacks.mjs";
import { isSealed } from "./surface.mjs";
import { readRegularFile } from "../../payload/core/lib/hooks/regular-file.mjs";
import {
  claudeAllowPath,
  claudeDenyPath,
  claudeSettingsRel,
} from "../../payload/core/lib/compiler/settings/claude.mjs";
import { counted } from "../output/text-width.mjs";
import { inOrganization } from "../../payload/core/lib/plugins/install.mjs";

export const PERMISSIONS_UNANSWERED_NOTE =
  "Note: permissions are not answered in this workspace; run mca permissions on in your own terminal, or mca permissions off.";

export const FOLDER_PERMISSIONS_NOTE =
  "Note: this folder asks for permissions on, which needs a person at the keyboard; the setting was left unset. Run mca permissions on in your own terminal, or mca permissions off.";

export const PERMISSIONS_QUESTION =
  "Let the agent run these read and check commands without asking?";

const SETTINGS_MAX_BYTES = 1024 * 1024;
const MAX_INLINE_RULES = 12;
const REGEX_SPECIALS = new Set("\\^$.|?*+()[]{}");

const WHEN = {
  always: () => true,
  "github-remote": (repos) => repos.some((repo) => repo.github),
  "package-scripts": (repos) =>
    repos.some((repo) => repo.packageManager !== null),
  "ecosystem-marker": (repos) =>
    repos.some((repo) => repo.ecosystems.length > 0),
  "plugin-installed": (repos, group, plugins) => plugins.has(group.plugin),
};

const PLUGIN_WHEN = "plugin-installed";

const trustedNames = (records) =>
  new Set(records.filter(inOrganization).map((record) => record.name));

export function pluginRules(catalog, names, platform = process.platform) {
  return catalog.groups
    .filter(
      (group) => group.when === PLUGIN_WHEN && names.includes(group.plugin),
    )
    .flatMap((group) => wrapRules(catalog, group.rules ?? [], platform));
}

function unsafeRule(rule) {
  return new InstallerError(
    "CATALOG_INVALID",
    `permissions.json would allow a command it never allows: ${rule}`,
  );
}

function formOf(catalog, key) {
  const form = catalog.harnessForms?.[key];
  if (typeof form !== "string") {
    throw new InstallerError(
      "CATALOG_INVALID",
      `permissions.json is invalid: harnessForms.${key} is missing`,
    );
  }
  return form;
}

function fill(form, token, value) {
  return form.replaceAll(token, () => value);
}

function escapeText(text) {
  let escaped = "";
  for (const char of text) {
    escaped += REGEX_SPECIALS.has(char) ? `\\${char}` : char;
  }
  return escaped;
}

function scriptForms(spec, pm, name) {
  const forms = [...spec.forms];
  if (spec.directForms && (spec.directOnly ?? []).includes(name)) {
    forms.push(...spec.directForms);
  }
  return forms.map((form) => fill(fill(form, "{pm}", pm), "{s}", name));
}

function scriptPlan(catalog, repos) {
  const rules = [];
  const blocked = new Set();
  for (const [pm, spec] of Object.entries(catalog.packageManagers)) {
    const users = repos.filter((repo) => repo.packageManager === pm);
    for (const name of catalog.scripts.names) {
      const allowed = users.some((repo) => repo.scripts.allowed.includes(name));
      const screened = users.some((repo) =>
        repo.scripts.screened.some((item) => item.name === name),
      );
      if (screened) blocked.add(`${pm}\0${name}`);
      if (allowed && !screened) rules.push(...scriptForms(spec, pm, name));
    }
  }
  return { rules, blocked };
}

function ecosystemRules(catalog, repos) {
  const present = new Set(repos.flatMap((repo) => repo.ecosystems));
  return catalog.ecosystems
    .filter((entry) => present.has(entry.id))
    .flatMap((entry) => entry.exact);
}

function wrapRule(catalog, rule, platform) {
  const wrapped = [fill(formOf(catalog, "claudeBash"), "{rule}", rule)];
  if (platform === "win32") {
    wrapped.push(fill(formOf(catalog, "claudePowerShell"), "{rule}", rule));
  }
  return wrapped;
}

function repoSummary(catalog, repo, blocked, platform) {
  const spec = catalog.packageManagers[repo.packageManager];
  const leftOut = repo.scripts.screened.map((item) => ({
    ...item,
    items: wrapRules(
      catalog,
      scriptForms(spec, repo.packageManager, item.name),
      platform,
    ),
  }));
  const allowed = [];
  for (const name of repo.scripts.allowed) {
    if (!blocked.has(`${repo.packageManager}\0${name}`)) {
      allowed.push(name);
      continue;
    }
    leftOut.push({
      name,
      reason: "another repo with the same package manager screens it",
      items: wrapRules(
        catalog,
        scriptForms(spec, repo.packageManager, name),
        platform,
      ),
    });
  }
  return {
    name: repo.name,
    packageManager: repo.packageManager,
    allowed,
    leftOut,
    ecosystems: repo.ecosystems,
    github: repo.github,
  };
}

function wrapRules(catalog, rules, platform) {
  return rules.flatMap((rule) => wrapRule(catalog, rule, platform));
}

function groupRules(group, catalog, repos, plan) {
  if (group.source === "scripts") return plan.rules;
  if (group.source === "ecosystems") return ecosystemRules(catalog, repos);
  return group.rules ?? [];
}

export function analyzeWorkspace({
  workspace,
  payloadRoot,
  platform = process.platform,
  plugins = [],
}) {
  const installed = trustedNames(plugins);
  const catalog = readPermissionsCatalog(payloadRoot);
  const repos = detectWorkspaceStacks(workspace, catalog);
  const plan = scriptPlan(catalog, repos);
  const groups = [];
  for (const group of catalog.groups) {
    if (!WHEN[group.when]?.(repos, group, installed)) continue;
    const bash = [...new Set(groupRules(group, catalog, repos, plan))];
    const tools = group.tools ?? [];
    if (bash.length + tools.length === 0) continue;
    for (const rule of [...bash, ...tools]) {
      if (catalog.neverAllowed.includes(rule)) throw unsafeRule(rule);
    }
    groups.push({
      id: group.id,
      plugin: group.plugin,
      bash,
      tools,
      items: [...tools, ...wrapRules(catalog, bash, platform)],
    });
  }
  return {
    platform,
    catalog,
    groups,
    repos: repos
      .filter(
        (repo) =>
          repo.packageManager !== null ||
          repo.ecosystems.length > 0 ||
          repo.github,
      )
      .map((repo) =>
        repo.packageManager === null
          ? { ...repo, allowed: [], leftOut: [] }
          : repoSummary(catalog, repo, plan.blocked, platform),
      ),
    items: [...new Set(groups.flatMap((group) => group.items))],
  };
}

export function rulesFor(analysis, state) {
  if (state === "on") return analysis.items;
  if (state === "off") return [];
  return null;
}

function antigravityRule(catalog, rule, platform) {
  const starred = rule.endsWith(" *");
  const base = starred ? rule.slice(0, -2) : rule;
  if (!starred) {
    return fill(
      formOf(catalog, "antigravityExact"),
      "{pattern}",
      escapeText(base),
    );
  }
  if (platform === "win32") {
    return fill(
      formOf(catalog, "antigravityWindows"),
      "{pattern}",
      escapeText(base),
    );
  }
  return fill(formOf(catalog, "antigravityPosix"), "{rule}", base);
}

export function antigravityRules(analysis) {
  const bash = analysis.groups.flatMap((group) => group.bash);
  const covered = new Set(
    bash.filter((rule) => rule.endsWith(" *")).map((rule) => rule.slice(0, -2)),
  );
  return bash
    .filter((rule) => !covered.has(rule))
    .map((rule) => antigravityRule(analysis.catalog, rule, analysis.platform));
}

export function antigravityLines(analysis) {
  const rules = antigravityRules(analysis);
  if (rules.length === 0) return [];
  return [
    "Antigravity keeps its allow rules in its own settings; the kit never writes them. To get the same rules there, add:",
    ...rules.map((rule) => `  ${rule}`),
  ];
}

const HEADERS = {
  on: (count) =>
    `Permissions: on (${count} rules the agent runs without asking)`,
  off: () => "Permissions: off (the kit adds no allow rules)",
  pending: (count) =>
    `Permissions: not set yet; these ${count} rules would be added if you allow them`,
};

function groupLine(group) {
  const all = [...group.bash, ...group.tools];
  if (all.length > MAX_INLINE_RULES) {
    return `  ${group.id}: ${all.length} rules, listed per repo below`;
  }
  return `  ${group.id}: ${all.join(", ")}`;
}

function repoLine(repo) {
  const parts = [];
  if (repo.packageManager !== null) {
    parts.push(
      `${repo.packageManager}, allowed ${repo.allowed.join(", ") || "none"}`,
    );
  }
  if (repo.ecosystems.length > 0) parts.push(repo.ecosystems.join(", "));
  if (repo.github) parts.push("GitHub remote");
  const left = repo.leftOut.map((item) => `${item.name} (${item.reason})`);
  if (left.length > 0) parts.push(`left out ${left.join("; ")}`);
  return `  ${repo.name}: ${parts.join("; ")}`;
}

export function permissionLines(analysis, state, { detail = true } = {}) {
  const header = HEADERS[state] ?? HEADERS.pending;
  const lines = [header(analysis.items.length)];
  if (state === "off" || !detail) return lines;
  lines.push(...analysis.groups.map(groupLine));
  lines.push(...analysis.repos.map(repoLine));
  return lines;
}

export function permissionNotes(kit, analysis) {
  const lines = [];
  if (kit.harnesses?.claude?.enabled === true) {
    lines.push(
      "Note: Claude Code applies these allow rules after you accept its folder trust prompt for this workspace.",
    );
  }
  if (kit.harnesses?.antigravity?.enabled === true) {
    lines.push(...antigravityLines(analysis));
  }
  return lines;
}

export function syncAllowRules(session, { platform } = {}) {
  const { ws, manifest, payloadRoot } = session;
  if (!isSealed(ws, manifest.inputs)) return null;
  const state = permissionsSetting(effectiveKit(ws, payloadRoot));
  if (state === null) return null;
  if (state === "off") return [];
  const analysis = analyzeSession(session, platform);
  noteNewPluginRules(session, analysis);
  return analysis.items;
}

function analyzeSession(session, platform) {
  return analyzeWorkspace({
    workspace: session.ws,
    payloadRoot: session.payloadRoot,
    platform,
    plugins: session.manifest.pluginList(),
  });
}

const heldAllow = (entry) => entry?.items?.[claudeAllowPath] ?? [];

function noteNewPluginRules(session, analysis) {
  if (!claudeEnabled(effectiveKit(session.ws, session.payloadRoot))) return;
  const entry = session.manifest.get(claudeSettingsRel);
  const known = [
    ...heldAllow(entry),
    ...(entry?.declined?.[claudeAllowPath] ?? []),
  ];
  for (const group of analysis.groups.filter(({ plugin }) => plugin)) {
    if (group.items.every((rule) => known.includes(rule))) continue;
    session.report.notices.push(`${group.plugin}: ${PLUGIN_ALLOW_NOTE}.`);
  }
}

const claudeEnabled = (kit) => kit.harnesses?.claude?.enabled === true;

export const PLUGIN_ALLOW_NOTE = "its viewing commands run without asking";

export function pluginRunsUnasked(catalog, name) {
  return catalog.groups.some(
    (group) => group.when === PLUGIN_WHEN && group.plugin === name,
  );
}

export function followPluginRules(session, { platform } = {}) {
  const kit = effectiveKit(session.ws, session.payloadRoot);
  if (permissionsSetting(kit) !== "on") return;
  if (!isSealed(session.ws, session.manifest.inputs)) return;
  const catalog = readPermissionsCatalog(session.payloadRoot);
  const names = catalog.groups.flatMap((group) => group.plugin ?? []);
  const every = pluginRules(catalog, names, platform);
  const installed = [...trustedNames(session.manifest.pluginList())];
  const held = heldAllow(session.manifest.get(claudeSettingsRel));
  session.options = {
    ...session.options,
    allowRules: [
      ...held.filter((rule) => !every.includes(rule)),
      ...pluginRules(catalog, installed, platform),
    ],
  };
}

export function dropPluginRules(session, name, { platform } = {}) {
  const catalog = readPermissionsCatalog(session.payloadRoot);
  const every = pluginRules(catalog, [name], platform);
  const entry = session.manifest.get(claudeSettingsRel);
  const rules = heldAllow(entry).filter((rule) => every.includes(rule));
  if (rules.length === 0) return;
  const file = `${session.ws}/${claudeSettingsRel}`;
  const text = readRegularFile(file, SETTINGS_MAX_BYTES);
  const gone = { [claudeAllowPath]: rules };
  const { written } = takeOut(session, text, gone);
  session.manifest.upsert({
    ...entry,
    sha256: written === null ? entry.sha256 : sha256(written),
    items: without(entry.items, gone),
  });
}

function retiredNow(entry, retired) {
  const held = entry?.items ?? {};
  const allow = held[claudeAllowPath] ?? [];
  const deny = held[claudeDenyPath] ?? [];
  return {
    [claudeAllowPath]: allow.filter((rule) => retired.allow.includes(rule)),
    [claudeDenyPath]: retired.deny ? deny : [],
  };
}

function without(record, gone) {
  const next = { ...record };
  for (const [path, rules] of Object.entries(gone)) {
    if (next[path] === undefined) continue;
    next[path] = next[path].filter((rule) => !rules.includes(rule));
    if (next[path].length === 0) delete next[path];
  }
  return next;
}

function takeOut(session, text, gone) {
  const parsed = text === null ? { ok: false } : parseJsonObject(text);
  if (!parsed.ok) {
    for (const rule of Object.values(gone).flat()) {
      session.report.notice(
        `${claudeSettingsRel} could not be read as plain JSON; delete this rule from it by hand: ${rule}`,
      );
    }
    return { written: null, taken: {}, missing: [] };
  }
  let value = parsed.value;
  const taken = {};
  for (const path of Object.keys(gone)) {
    const result = releaseOwnedItems(value, path, { items: gone });
    value = result.value;
    taken[path] = result.removed;
  }
  const removed = Object.values(taken).flat();
  const missing = (gone[claudeAllowPath] ?? []).filter(
    (rule) => !removed.includes(rule),
  );
  if (removed.length === 0) return { written: null, taken, missing };
  const next = renderJson(value);
  session.confinement.writeFile(claudeSettingsRel, next);
  for (const rule of removed) {
    session.report.notice(
      `removed kit permission rule from ${claudeSettingsRel}: ${rule}`,
    );
  }
  return { written: next, taken, missing };
}

function withRulesBack(text, taken) {
  const parsed = text === null ? { ok: false } : parseJsonObject(text);
  if (!parsed.ok) return null;
  const value = parsed.value;
  for (const [path, rules] of Object.entries(taken)) {
    if (rules.length === 0) continue;
    const found = getPath(value, path);
    const list = found.found ? found.value : [];
    if (!Array.isArray(list)) return null;
    setPath(value, path, [
      ...list,
      ...rules.filter((rule) => !list.includes(rule)),
    ]);
  }
  return renderJson(value);
}

function restoreSettings(session, { before, written, taken }) {
  const file = `${session.ws}/${claudeSettingsRel}`;
  const now = readRegularFile(file, SETTINGS_MAX_BYTES);
  if (now === written) {
    session.confinement.writeFile(claudeSettingsRel, before);
    return { digest: null, note: null };
  }
  const merged = withRulesBack(now, taken);
  if (merged === null) {
    const rules = Object.values(taken).flat().join(", ");
    return {
      digest: now === null ? null : sha256(now),
      lost: taken,
      note: `${file} changed during the rollback and cannot be read as plain JSON; it was left as it is, without: ${rules}`,
    };
  }
  session.confinement.writeFile(claudeSettingsRel, merged);
  return { digest: sha256(merged), note: null };
}

export function retireRules(session, retired) {
  const entry = session.manifest.get(claudeSettingsRel);
  const gone = retiredNow(entry, retired);
  const declined = (entry?.declined?.[claudeAllowPath] ?? []).filter((rule) =>
    retired.allow.includes(rule),
  );
  const rules = [...Object.values(gone).flat(), ...declined];
  if (rules.length === 0) return null;
  const file = `${session.ws}/${claudeSettingsRel}`;
  const present = lstatSync(file, { throwIfNoEntry: false }) !== undefined;
  const before = readRegularFile(file, SETTINGS_MAX_BYTES);
  const { written, taken, missing } = present
    ? takeOut(session, before, gone)
    : { written: null, taken: {}, missing: gone[claudeAllowPath] };
  const putSettingsBack = () =>
    written === null
      ? { digest: null, note: null }
      : restoreSettings(session, { before, written, taken });
  session.manifest.upsert({
    ...entry,
    sha256: written === null ? entry.sha256 : sha256(written),
    items: without(entry.items, gone),
    declined: without(entry.declined, { [claudeAllowPath]: declined }),
  });
  try {
    journalLock(session);
  } catch (error) {
    const { note } = putSettingsBack();
    if (note !== null) error.message = `${error.message}; ${note}`;
    throw error;
  }
  for (const rule of [...declined, ...missing]) {
    session.report.notice(
      `the release you are going back to cannot record that you removed ${rule}, so a later upgrade allows it again`,
    );
  }
  const undo = () => {
    const { digest, note, lost = {} } = putSettingsBack();
    session.manifest.upsert({
      ...entry,
      sha256: digest ?? entry.sha256,
      items: without(entry.items, lost),
    });
    journalLock(session);
    return note;
  };
  return { rules, undo };
}

export function setPermissions(session, mode, { platform } = {}) {
  const config = readKitConfig(session.ws);
  if (config === null) {
    throw new InstallerError("NOT_A_WORKSPACE", `No ${KIT_REL} here`);
  }
  if (recordPermissions(config, mode)) {
    writeKitSetting(session, config);
    session.report.change("update", KIT_REL, `permissions.defaults ${mode}`);
  }
  const analysis = analyzeSession(session, platform);
  session.options = {
    ...session.options,
    allowRules: rulesFor(analysis, mode),
  };
  applyConfig(session);
  writeLock(session);
  return analysis;
}

function ownRuleCount(session, active) {
  const text = readRegularFile(
    `${session.ws}/${claudeSettingsRel}`,
    SETTINGS_MAX_BYTES,
  );
  if (text === null) return null;
  try {
    const list = JSON.parse(text).permissions?.allow;
    if (!Array.isArray(list)) return 0;
    return list.filter((rule) => !active.includes(rule)).length;
  } catch {
    return null;
  }
}

function listLines(title, rules) {
  if (rules.length === 0) return [];
  return [`${title} (${rules.length}):`, ...rules.map((rule) => `  ${rule}`)];
}

function pluginGroupLines(analysis, setting) {
  if (setting !== "on") return [];
  return analysis.groups
    .filter((group) => group.plugin !== undefined)
    .map(
      (group) =>
        `Group ${group.id}, from the ${group.plugin} plugin: ${group.bash.join(", ")}`,
    );
}

export function showPermissions(session, { antigravity, platform } = {}) {
  const kit = effectiveKit(session.ws, session.payloadRoot);
  const setting = permissionsSetting(kit);
  const entry = session.manifest.get(claudeSettingsRel);
  const active = entry?.items?.[claudeAllowPath] ?? [];
  const declined = entry?.declined?.[claudeAllowPath] ?? [];
  const own = ownRuleCount(session, active);
  const state = setting ?? "not set yet";
  const lines = [`Permissions: ${state}`];
  lines.push(...listLines("Allow rules the kit added", active));
  lines.push(...listLines("Rules you removed, never added again", declined));
  lines.push(`Your own allow rules: ${own === null ? "unknown" : own}`);
  const analysis = analyzeSession(session, platform);
  lines.push(...pluginGroupLines(analysis, setting));
  if (antigravity) lines.push(...antigravityLines(analysis));
  return lines;
}

function staleWarnings(analysis, active) {
  const explained = new Set();
  const warnings = [];
  for (const repo of analysis.repos) {
    for (const item of repo.leftOut) {
      const held = item.items.filter((rule) => active.includes(rule));
      if (held.length === 0) continue;
      held.forEach((rule) => explained.add(rule));
      warnings.push(
        `${repo.name}: script ${item.name} ${item.reason}; run mca update to drop its rule`,
      );
    }
  }
  const rest = active.filter(
    (rule) => !analysis.items.includes(rule) && !explained.has(rule),
  );
  if (rest.length > 0) {
    warnings.push(
      `${counted(rest.length, "allow rule")} no longer ${rest.length === 1 ? "applies" : "apply"} (${rest.join(", ")}); run mca update to drop ${rest.length === 1 ? "it" : "them"}`,
    );
  }
  return warnings;
}

function activeGroups(analysis, active) {
  return analysis.groups
    .filter((group) => group.items.some((rule) => active.includes(rule)))
    .map((group) => group.id);
}

export function permissionsHealth({ ws, root, lock, platform }) {
  const kit = effectiveKit(ws, root);
  const setting = permissionsSetting(kit);
  if (kit.permissions?.defaults !== undefined && setting === null) {
    return [
      {
        status: "warn",
        message:
          'permissions.defaults in kit.json must be "on" or "off"; no rules are added',
      },
    ];
  }
  if (setting === null) {
    return [
      {
        status: "warn",
        message:
          "not answered yet; run mca update to be asked, or mca permissions on or off",
      },
    ];
  }
  if (setting === "off") {
    return [{ status: "ok", message: "off; the kit adds no allow rules" }];
  }
  const analysis = analyzeWorkspace({
    workspace: ws,
    payloadRoot: root,
    platform,
    plugins: lock.plugins ?? [],
  });
  const entry = lock.entries.find((item) => item.path === claudeSettingsRel);
  const active = entry?.items?.[claudeAllowPath] ?? [];
  const declined = entry?.declined?.[claudeAllowPath] ?? [];
  const results = staleWarnings(analysis, active).map((message) => ({
    status: "warn",
    message,
  }));
  const missing = analysis.items.filter(
    (rule) => !active.includes(rule) && !declined.includes(rule),
  );
  const claudeOn = kit.harnesses?.claude?.enabled === true;
  if (claudeOn && missing.length > 0) {
    results.push({
      status: "warn",
      message: `${counted(missing.length, "kit allow rule")} ${missing.length === 1 ? "is" : "are"} not in ${claudeSettingsRel} yet; run mca update`,
    });
  }
  if (results.length > 0) return results;
  const groups = activeGroups(analysis, active).join(", ") || "none";
  return [
    {
      status: "ok",
      message: `on; ${active.length} rules active (${groups})`,
    },
  ];
}
