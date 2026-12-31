import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { detectStacks } from "../installer/skills.mjs";
import { findChildRepos } from "../installer/detect.mjs";
import { InstallerError } from "../installer/confine.mjs";
import { effectiveKit } from "../installer/manifest.mjs";
import { remoteHosts } from "../installer/stacks.mjs";
import { resolveProgram } from "../../payload/core/lib/plugins/check-run.mjs";
import { configuredServers } from "../../payload/core/lib/plugins/compile.mjs";
import {
  PluginError,
  commonLicense,
  completeRecord,
  inOrganization,
  installQuestion,
} from "../../payload/core/lib/plugins/install.mjs";
import { PROVIDER_JOBS } from "../../payload/core/lib/plugins/manifest.mjs";
import { providersOf } from "../../payload/core/lib/plugins/provide.mjs";
import { recommends } from "../../payload/core/lib/plugins/recommend.mjs";
import {
  RegistryError,
  cleanText,
  parsePluginSpec,
} from "../../payload/core/lib/plugins/registry.mjs";
import { readKeptAnswers } from "../../payload/core/lib/plugins/config-store.mjs";
import {
  applies,
  effectiveValues,
  findUnmet,
  forecast,
  missingLines,
  requirementLabel,
  settingFlag,
  settleRequirements,
  systemProblem,
} from "../../payload/core/lib/plugins/requires.mjs";
import { commandArgument } from "../output/shell-word.mjs";
import { fit, screenWidth } from "../../payload/core/lib/plugins/screen.mjs";
import {
  agreeInstall,
  agreementUi,
  ask,
  asksOnce,
  assertCompatible,
  candidate,
  choose,
  commandPlugin,
  commit,
  configFlags,
  fetchPlugin,
  flagValues,
  guidedUi,
  newerReleases,
  noteUnused,
  place,
  printConsent,
  printSignIn,
  recordDeclined,
  recordProvider,
  remove,
  revisionOf,
  settleSettings,
  sourceOf,
  storedValues,
  tellOwnServers,
  tellUnasked,
  toolbox,
  update,
} from "./plugin.mjs";
import {
  applyWanted,
  byPerson,
  finishSwitches,
  runSetups,
  setupHint,
  startsSetup,
  tellSwitches,
} from "./finish-install.mjs";

const TITLES = {
  init: "Plugins: tick what you want",
  update: "Plugins: tick what you want",
  plugins: "Plugins: tick what you want",
  add: "Add plugins: tick what you want",
  remove: "Installed plugins: untick what to remove",
};
const NOTHING_TO_SHOW = {
  add: "No plugin left to add.",
  remove: "No plugins installed.",
};
const OFFERS_ONLY = new Set(["init", "update", "add"]);
const RECOMMENDS = new Set(["init", "update"]);
const PICKER_FORMS = new Map([
  [undefined, "plugins"],
  ["add", "add"],
  ["remove", "remove"],
]);
const UPDATE_TITLE = "Plugin updates: untick what to keep as it is";
const LEFT_ALONE = "Plugins left as they were.";
const KEEP_STOP = "Stop here, keep what is done";
const FIRST_STEPS = {
  tool: ({ name, min }) => `install ${name} ${min} or newer`,
  auth: ({ name }) => `sign in (${name})`,
};
const NEW_SESSION = "Start a new chat in your agent to load your plugins.";
const NEEDS_TERMINAL =
  "mca: mca plugins needs a terminal; to script it use mca plugin add, remove or list.";
const OFFLINE_CODES = new Set(["FETCH_FAILED", "GIT_MISSING"]);
const UNREACHED_CODES = new Set([
  ...OFFLINE_CODES,
  "REGISTRY_OFFLINE",
  "REGISTRY_RATE_LIMIT",
]);
const KIND_NAMES = { notify: "phone pings", tracker: "issue tracking" };
const RISKS = [
  ["runs hooks", ["hooks"]],
  ["adds connectors", ["connectors"]],
  ["writes in your repos", ["repoWrites"]],
  ["has scripts", ["commands", "provides"]],
];

const unavailable = (error, org) =>
  ({
    REGISTRY_OFFLINE: "GitHub could not be reached",
    REGISTRY_RATE_LIMIT: "GitHub's request limit is used up",
    REGISTRY_NO_ORG: `no GitHub organization named ${org}`,
  })[error.code] ?? cleanText(error.message, 120);

const filled = (value) =>
  value !== undefined && Object.keys(value).length > 0 && value.length !== 0;

function riskTags(contributes, provides) {
  const all = { ...contributes, provides };
  return RISKS.filter(([, keys]) => keys.some((key) => filled(all[key]))).map(
    ([tag]) => tag,
  );
}

const licenseTag = (license) => ({
  text: license ? `license ${license}` : "no license",
  flagged: !commonLicense(license),
});

function localFacts(tools) {
  const here = place(tools);
  const repos = findChildRepos(here.workspace);
  return {
    ...here,
    hosts: new Set(
      repos.flatMap((repo) => remoteHosts(join(here.workspace, repo))),
    ),
    connectors: new Set(configuredServers(here)),
    stacks: new Set(detectStacks(here.workspace, repos)),
  };
}

function knownValues(tools, name, requires, given) {
  const flags = Object.fromEntries(given.get(name) ?? []);
  try {
    const stored = storedValues(tools, { name, contributions: { requires } });
    return { ...stored, ...flags };
  } catch (error) {
    if (!(error instanceof PluginError)) throw error;
    return flags;
  }
}

export function settingText({ requirement, value }) {
  const { key, type, generate } = requirement;
  if (value === undefined) {
    return generate ? `a random ${key}` : `asks you for ${key}`;
  }
  const shown = type === "choice" || value === requirement.default;
  return shown ? `${key}: ${cleanText(value, 80)}` : `your own ${key}`;
}

function missingText(item, settings) {
  if (item.kind !== "config") return `needs ${requirementLabel(item)}`;
  const found = settings.find(
    ({ requirement }) => requirement.key === item.key,
  );
  return settingText(found ?? { requirement: item });
}

function missingNow(facts, requires, known) {
  const values = effectiveValues(requires, known, facts.platform);
  return requires
    .filter((item) => applies(item, values, facts.platform))
    .filter(
      (item) =>
        (item.kind === "tool" && !resolveProgram(item.name, facts).ok) ||
        (item.kind === "config" && !Object.hasOwn(values, item.key)),
    );
}

const otherNeeds = (requires) =>
  requires.filter((item) => item.kind !== "config").map(requirementLabel);

async function searchOrg(tools) {
  const { io, registry } = tools;
  try {
    const found = await registry.search();
    if (found.candidates.length + found.needsKit.length === 0) {
      io.out(`No plugins in ${registry.org} yet; later: mca plugins`);
    }
    return found;
  } catch (error) {
    if (!(error instanceof RegistryError)) throw error;
    io.out(
      `Plugin list unavailable (${unavailable(error, registry.org)}); later: mca plugins`,
    );
    return { candidates: [], needsKit: [] };
  }
}

const newerRow = (item) => lockedRow(item, `needs kit ${item.minKit}`);

function installedRow(tools, record, listed, platform) {
  const { contributions } = record;
  const risks = riskTags(contributions, contributions.provides);
  const elsewhere = systemProblem(contributions.systems, platform);
  return {
    name: record.name,
    label: record.name,
    detail: listed?.description || `installed ${record.version}`,
    license: record.license,
    tags: [
      "installed",
      licenseTag(record.license),
      ...risks,
      ...(inOrganization(record) ? [] : ["outside"]),
      ...(elsewhere === null ? [] : ["not for this OS"]),
    ],
    risks,
    requires: otherNeeds(contributions.requires ?? []),
    depends: (contributions.requires ?? []).some((item) => item.when),
    ticked: true,
    installed: true,
    spec: record.repo,
    onInspect: () => {
      const owned = completeRecord(tools.session.ws, record);
      printConsent(tools, owned, { leftOut: 0 });
    },
  };
}

function lockedRow(item, why) {
  return {
    name: item.name,
    label: item.name,
    detail: item.description,
    tags: [licenseTag(item.manifest?.license ?? item.license), why],
    ticked: false,
    locked: true,
  };
}

function offeredRow(tools, item, { facts, given, declined, preticks }) {
  const { manifest } = item;
  if (systemProblem(manifest.systems, facts.platform) !== null) {
    return lockedRow(item, "not for this OS");
  }
  const license = manifest.license ?? item.license;
  const risks = riskTags(manifest.contributes, manifest.provides);
  const known = knownValues(tools, item.name, manifest.requires, given);
  const missing = missingNow(facts, manifest.requires, known);
  const kept = readKeptAnswers(
    item.name,
    place(tools),
    (tools.ctx.now ?? Date.now)(),
  );
  const recommended = preticks && recommends(manifest.recommend, facts);
  const ahead = forecast(manifest.requires, known, kept, facts.platform);
  const needs = missing.map((item) => missingText(item, ahead.settings));
  return {
    name: item.name,
    label: item.name,
    detail: item.description || manifest.description,
    license,
    tags: [licenseTag(license), ...risks, ...needs],
    risks,
    requires: otherNeeds(manifest.requires),
    asks: manifest.requires
      .filter((item) => item.kind === "config")
      .filter((item) => !Object.hasOwn(known, item.key))
      .map((requirement) => settingText({ requirement })),
    depends: manifest.requires.some((item) => item.when),
    declined: declined.includes(item.name),
    manifest,
    forecast: ahead,
    recommended,
    ticked: recommended && !declined.includes(item.name),
    spec: `${item.repo}@${item.tag}`,
    commit: item.commit,
  };
}

async function fetchRow(tools, row) {
  const parsed = parsePluginSpec(row.spec);
  const source = await sourceOf(tools, parsed);
  const revision = await revisionOf(tools, parsed, source);
  return fetchPlugin(tools, source, revision);
}

async function inspect(tools, row) {
  const { io } = tools;
  try {
    const fetched = await fetchRow(tools, row);
    printConsent(tools, fetched.record, {
      description: fetched.verified.manifest.description,
      leftOut: fetched.verified.leftOut,
    });
  } catch (error) {
    if (!isExpected(error)) throw error;
    io.out(`${row.name}: ${error.message}`);
  }
}

async function listRows(tools, { mode, given }) {
  const { session } = tools;
  const found =
    mode === "remove"
      ? { candidates: [], needsKit: [] }
      : await searchOrg(tools);
  const installed = session.manifest.pluginList();
  const owned = new Set(installed.map((record) => record.name));
  const facts = localFacts(tools);
  const kit = effectiveKit(session.ws, session.payloadRoot);
  const context = {
    facts,
    given,
    declined: kit.plugins?.declined ?? [],
    preticks: RECOMMENDS.has(mode),
  };
  const rows = [
    ...found.candidates
      .filter((item) => !owned.has(item.name))
      .map((item) => offeredRow(tools, item, context)),
    ...found.needsKit.filter((item) => !owned.has(item.name)).map(newerRow),
  ];
  const offered = rows.map((row) =>
    row.locked ? row : { ...row, onInspect: () => inspect(tools, row) },
  );
  if (OFFERS_ONLY.has(mode)) return offered;
  const listed = [...found.candidates, ...found.needsKit];
  const own = [
    ...installed.map((record) =>
      installedRow(
        tools,
        record,
        listed.find((item) => item.name === record.name),
        facts.platform,
      ),
    ),
  ];
  return mode === "remove" ? own : [...own, ...offered];
}

function listedAs(candidates, org, spec) {
  const { kind, target, ref } = parsePluginSpec(spec);
  if (ref !== null || kind === "local") return undefined;
  if (kind === "repo") {
    const wanted = target.toLowerCase();
    return candidates.find((item) => item.repo.toLowerCase() === wanted);
  }
  const named = candidates.filter((item) => item.name === target);
  const usual = `${org}/mca-plugin-${target}`;
  return named.find((item) => item.repo === usual) ?? named[0];
}

export async function summaryRows({
  ctx,
  workspace,
  kit,
  registry,
  given,
  names,
}) {
  const tools = { ctx, registry, session: { ws: workspace } };
  const { candidates } = await registry.search();
  const context = {
    facts: localFacts(tools),
    given,
    declined: kit.plugins?.declined ?? [],
    preticks: true,
  };
  const offered = (item) => offeredRow(tools, item, context);
  if (names.length > 0) {
    const rows = namedRows(names).flatMap(({ name, spec }) => {
      const item = listedAs(candidates, registry.org, spec);
      const row = item && offered(item);
      return row && !row.locked ? [{ ...row, name }] : [];
    });
    return { rows, declined: [] };
  }
  const recommended = candidates.map(offered).filter((row) => row.recommended);
  return {
    rows: recommended.filter((row) => row.ticked),
    declined: recommended.filter((row) => row.declined).map((row) => row.name),
  };
}

function needsNote({ requires = [], asks = [], depends }) {
  const listed = requires.map((label) => cleanText(label, 80)).join(", ");
  const notes = [...(listed ? [`needs ${listed}`] : []), ...asks];
  if (depends && notes.length > 0) {
    notes.push(`${notes.pop()} (depending on your answers)`);
  }
  return notes;
}

const rowNotes = (row) => [
  row.license ? `license ${cleanText(row.license, 64)}` : "no license",
  ...(row.risks ?? []),
  ...needsNote(row),
];

const summaryLine = (row, width) =>
  fit(`  ${row.name} (${rowNotes(row).join("; ")})`, width);

function collected(tools, work) {
  const lines = [];
  const out = (line) => lines.push(line);
  work({ ...tools, io: { ...tools.io, out, notes: undefined } });
  return lines;
}

function alsoDoes({ contributes, afterInstall }) {
  const hosts = (contributes.connectors ?? [])
    .filter((connector) => connector.url)
    .map(({ url }) => `connects to ${cleanText(new URL(url).host, 80)}`);
  return [...new Set(hosts), ...(afterInstall ? ["runs its own setup"] : [])];
}

function briefOf(tools, row, { record, verified }) {
  const told = collected(tools, (quiet) => {
    tellUnasked(quiet, record);
    tellSwitches(quiet, record);
  });
  return {
    note: [
      `${row.name}: ${[...rowNotes({ ...row, asks: [] }), ...alsoDoes(verified.manifest)].join(", ")}`,
      ...told.map((line) => line.trim()),
    ],
    details: collected(tools, (quiet) =>
      printConsent(quiet, record, {
        description: verified.manifest.description,
        leftOut: verified.leftOut,
      }),
    ),
  };
}

const asListed = (row, { record, verified }) =>
  row.commit !== undefined &&
  row.commit === record.commit &&
  isDeepStrictEqual(row.manifest, verified.manifest);

function summaryLines({ add, drop, decline }, width) {
  const listed = (rows) => rows.flatMap((row) => summaryLine(row, width));
  return [
    ...(add.length > 0 ? ["To add:", ...listed(add)] : []),
    ...(drop.length > 0 ? ["To remove:", ...listed(drop)] : []),
    ...(decline.length > 0
      ? [`Not added: ${decline.join(", ")}. Later: mca plugin`]
      : []),
  ];
}

async function chooseOnScreen(tools, rows, options) {
  const { mode } = options;
  const { io } = tools;
  const { cancelled, picked } = await io.prompter.list(rows, {
    title: TITLES[mode],
  });
  if (cancelled) return null;
  const choice = {
    add: picked.filter((row) => !row.installed && !row.locked),
    drop: rows.filter((row) => row.installed && !picked.includes(row)),
    decline: rows
      .filter((row) => !row.installed && !row.locked && !picked.includes(row))
      .filter((row) => RECOMMENDS.has(mode) && !row.declined)
      .map((row) => row.name),
  };
  const told = asksOnce(tools, options) ? { ...choice, add: [] } : choice;
  for (const line of summaryLines(told, screenWidth(io.term.columns))) {
    io.out(line);
  }
  return choice;
}

function isExpected(error) {
  return (
    error.usage === true ||
    error instanceof InstallerError ||
    error instanceof PluginError ||
    error instanceof RegistryError
  );
}

const leftOut = (name, reason, { lines = [], failed, refused } = {}) => ({
  name,
  reason,
  lines,
  failed: failed === true,
  refused: refused === true,
});

function updateCommand(row, wanted, flags, platform) {
  const { record } = wanted.fetched;
  const outside = !inOrganization(record);
  const { word, note } = outside
    ? commandArgument(row.spec, platform)
    : { word: wanted.name, note: "" };
  const command = [
    "run mca update --plugins",
    word,
    ...(outside ? ["--trust-plugin"] : []),
    ...flags,
  ].join(" ");
  return `${command}${note}`;
}

async function unattended(tools, wanted, row) {
  const { platform, workspace, env, homedir } = place(tools);
  const unmet = await findUnmet(wanted, {
    env,
    homedir,
    platform,
    workspace,
    spawn: tools.ctx.spawn,
  });
  if (unmet.length === 0) {
    const values = effectiveValues(wanted.requires, wanted.values, platform);
    return { wanted, values };
  }
  const flags = unmet
    .filter(({ requirement }) => requirement.kind === "config")
    .map(({ requirement }) => settingFlag(wanted.name, requirement));
  const add =
    flags.length > 0 ? updateCommand(row, wanted, flags, platform) : "";
  const rejected = unmet.some(({ requirement }) =>
    Object.hasOwn(wanted.values, requirement.key),
  );
  if (flags.length === unmet.length && !rejected) {
    const keys = unmet.map(({ requirement }) => requirement.key).join(", ");
    return leftOut(wanted.name, `it needs ${keys}; ${add}`);
  }
  const missing = "something it needs is missing (see the lines above)";
  const reason = [missing, add].filter(Boolean).join("; ");
  return leftOut(wanted.name, reason, {
    lines: missingLines(wanted.name, unmet),
  });
}

function droppedReason(name, [dropped], usual) {
  const requirement = usual ? dropped?.unmet[0].requirement : undefined;
  return Object.hasOwn(FIRST_STEPS, requirement?.kind ?? "")
    ? `${FIRST_STEPS[requirement.kind](requirement)}, then run: mca plugin add ${name}`
    : "you left out something it needs";
}

async function guided(tools, wanted, ui = guidedUi(tools)) {
  const settled = await settleRequirements([wanted], {
    ...place(tools),
    spawn: tools.ctx.spawn,
    ui,
  });
  if (settled.outcome === "cancelled") return { cancelled: true };
  const [ready] = settled.ready;
  return ready === undefined
    ? leftOut(
        wanted.name,
        droppedReason(wanted.name, settled.skipped, ui.usual),
      )
    : { wanted, values: ready.values };
}

async function prepare(tools, row, options) {
  const { io, registry, openWorkspace } = tools;
  const fetched = await fetchRow(tools, row);
  const { record, verified } = fetched;
  if (openWorkspace().manifest.pluginGet(record.name) !== undefined) {
    io.out(`${record.name} is already installed.`);
    return null;
  }
  const shown = options.shown?.get(row.name);
  const moved = shown?.commit && shown.commit !== record.commit;
  if (
    shown &&
    (moved || !isDeepStrictEqual(shown.manifest, verified.manifest))
  ) {
    return leftOut(
      record.name,
      `it changed after the summary was shown; add it with mca plugin add ${record.name}`,
      { failed: true },
    );
  }
  const given = flagValues(
    options.given,
    record.name,
    verified.manifest.requires,
  );
  if (!options.replacing) {
    assertCompatible(tools, fetched, {
      ...storedValues(tools, record),
      ...given,
    });
  }
  const trusted = inOrganization(record);
  if (shown && trusted) {
    if (!io.held) {
      tellUnasked(tools, record);
      tellSwitches(tools, record);
    }
  } else if (options.briefs && trusted && asListed(row, fetched)) {
    options.briefs.set(record.name, briefOf(tools, row, fetched));
  } else {
    printConsent(tools, record, {
      description: verified.manifest.description,
      leftOut: verified.leftOut,
      person: byPerson(io, options),
    });
  }
  const known = { ...storedValues(tools, record), ...given };
  tellOwnServers(tools, record, known);
  const asking = options.guided;
  const unseen = options.named && io.acceptedAll() && !shown;
  const together = options.together && trusted && !unseen;
  if (!asking && !trusted && !(options.named && options.trust)) {
    return leftOut(
      record.name,
      `not from ${registry.org}; add --trust-plugin`,
      { failed: options.named },
    );
  }
  const question = installQuestion("Install", record, registry.org);
  if (asking && !together && !(await ask(tools, question, trusted))) {
    return leftOut(record.name, "you said no", { refused: true });
  }
  const wanted = candidate(fetched, {
    values: known,
    named: options.named,
  });
  if (together) return settingsOnly(tools, wanted, options.deferred);
  return asking ? guided(tools, wanted) : unattended(tools, wanted, row);
}

async function settingsOnly(tools, wanted, deferred) {
  const ui = agreementUi(tools, deferred);
  const settled = await settleSettings(tools, wanted, ui);
  if (settled.cancelled) return settled;
  return settled.values === undefined
    ? leftOut(wanted.name, "you left out something it needs")
    : { wanted, values: settled.values, checksLater: true };
}

async function agreedResults(tools, results, { deferred, briefs }) {
  const own = results.filter((item) => item.checksLater);
  const agreed = await agreeInstall(tools, own, deferred, briefs);
  if (agreed === null) return null;
  if (agreed) return results;
  return results.map((item) =>
    item.checksLater
      ? leftOut(item.wanted.name, "you said no", { refused: true })
      : item,
  );
}

async function checkNeeds(tools, { wanted, values }, changed) {
  const ui = {
    ...guidedUi(tools),
    usual: tools.io.acceptedAll(),
    ...(changed && { stopLabel: KEEP_STOP }),
  };
  return guided(tools, { ...wanted, values }, ui);
}

async function attempt(name, work) {
  try {
    return await work();
  } catch (error) {
    if (!isExpected(error) && typeof error.syscall !== "string") throw error;
    return leftOut(name, error.message, {
      failed: !UNREACHED_CODES.has(error.code),
    });
  }
}

function report(io, installed, left) {
  if (left.length > 0 && !io.left) {
    io.out(`Plugins installed: ${installed.join(", ") || "none"}`);
  }
  for (const { name, reason, lines } of left) {
    for (const line of lines) io.out(line);
    const later = reason.includes("mca ") ? "" : "; later: mca plugin";
    if (io.left) io.left.push(`${name}: ${reason}${later}`);
    else io.out(`Left out ${name}: ${reason}`);
  }
}

async function prepareAll(tools, rows, options) {
  const results = [];
  for (const row of rows) {
    const result = await attempt(row.name, () => prepare(tools, row, options));
    if (result?.cancelled) return null;
    if (result !== null) results.push(result);
  }
  return results;
}

async function installAll(tools, results, options) {
  const { io } = tools;
  const left = results.filter((item) => item.reason !== undefined);
  const installed = [];
  const setups = [];
  const person = byPerson(io, options);
  let active = false;
  let stopped = false;
  for (const item of results.filter((result) => result.wanted)) {
    const { wanted } = item;
    let { values } = item;
    const done = await attempt(wanted.name, async () => {
      if (stopped) return leftOut(wanted.name, "you stopped");
      if (item.checksLater) {
        const changed =
          RECOMMENDS.has(options.mode) ||
          installed.length > 0 ||
          options.removed;
        const checked = await checkNeeds(tools, item, changed);
        stopped = checked.cancelled === true;
        if (stopped) return leftOut(wanted.name, "you stopped");
        if (checked.reason !== undefined) return checked;
        values = checked.values;
      }
      assertCompatible(tools, wanted.fetched, values);
      active = commit(tools, wanted, values) || active;
      installed.push(wanted.name);
      recordDeclined(tools.openWorkspace, { drop: [wanted.name] });
      if (!io.held) {
        io.out(`Installed ${wanted.name} ${wanted.fetched.record.version}.`);
      }
      finishSwitches(tools, wanted.name, person);
      printSignIn(tools, wanted, values);
      const { record } = wanted.fetched;
      if (startsSetup(record, person, active)) setups.push(wanted.name);
      else setupHint(io, record);
      return null;
    });
    if (done !== null) left.push(done);
  }
  report(io, installed, left);
  await runSetups(tools, setups);
  if (active && !io.held) io.out(NEW_SESSION);
  for (const name of options.given.keys()) {
    if (!installed.includes(name)) noteUnused(tools, options.given, name);
  }
  if (options.named) return left.length > 0 ? 1 : 0;
  return options.guided && left.some((item) => item.failed) ? 1 : 0;
}

const namedRows = (names) =>
  names.map((spec) => ({ name: cleanText(spec, 60), spec }));

async function selection(tools, options) {
  if (options.named) {
    return { add: namedRows(options.names), drop: [], decline: [] };
  }
  if (options.shown) {
    return { add: [...options.shown.values()], drop: [], decline: [] };
  }
  const rows = await listRows(tools, options);
  const unlisted = tools.io.acceptedAll() && options.mode === "init";
  if (options.yes || unlisted) {
    const add = rows.filter((row) => row.ticked && !row.installed);
    if (add.length === 0 && rows.length > 0) {
      tools.io.out(
        "No plugin is recommended for this workspace; later: mca plugins",
      );
    }
    return { add, drop: [], decline: [] };
  }
  if (rows.length === 0) {
    const nothing = NOTHING_TO_SHOW[options.mode];
    if (nothing) tools.io.out(nothing);
    return { add: [], drop: [], decline: [] };
  }
  return chooseOnScreen(tools, rows, options);
}

export function pluginOptions(values) {
  const listed = values.plugins;
  const names = (listed ?? "")
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean);
  const usage = (message) => Object.assign(new Error(message), { usage: true });
  if (listed !== undefined && names.length === 0) {
    throw usage("--plugins takes plugin names, like --plugins a,b");
  }
  if (listed !== undefined && values["no-plugins"]) {
    throw usage("--plugins and --no-plugins cannot be used together");
  }
  return {
    names,
    named: names.length > 0,
    none: Boolean(values["no-plugins"]),
    yes: Boolean(values.yes),
    trust: Boolean(values["trust-plugin"]),
    given: configFlags(values["plugin-config"]),
  };
}

function noteNotStored(io, openWorkspace, given, names) {
  for (const name of names) noteUnused({ io, openWorkspace }, given, name);
}

async function pickProviders(tools) {
  const { io, openWorkspace } = tools;
  for (const kind of Object.keys(PROVIDER_JOBS)) {
    const session = openWorkspace();
    const { platform } = place({ ...tools, session });
    const records = providersOf(session.manifest.pluginList(), kind, platform);
    const names = records.map((record) => record.name);
    const kit = effectiveKit(session.ws, session.payloadRoot);
    if (names.length < 2 || names.includes(kit.plugins?.providers?.[kind])) {
      continue;
    }
    const name = await choose(tools, {
      title: `Which plugin should the kit use for ${KIND_NAMES[kind]}?`,
      rows: names.map((item) => ({ value: item, label: item })),
    });
    if (name === null) {
      io.out(`Nothing picked for ${KIND_NAMES[kind]}. Pick later: mca plugins`);
      continue;
    }
    recordProvider(openWorkspace, kind, name);
    io.out(`The kit now uses ${name} for ${KIND_NAMES[kind]}.`);
  }
}

function applyAccepted(io, openWorkspace, options) {
  if (!byPerson(io, options)) return;
  try {
    applyWanted(openWorkspace, io);
  } catch (error) {
    if (!isExpected(error)) throw error;
    io.out(`Note: ${error.message}`);
  }
}

export async function offerPlugins(ctx, io, openWorkspace, options) {
  applyAccepted(io, openWorkspace, options);
  const guidedRun = io.interactive && !options.yes;
  const canAsk = guidedRun && io.prompter !== null;
  if (options.none || !(options.named || options.yes || canAsk)) {
    noteNotStored(io, openWorkspace, options.given, options.given.keys());
    return 0;
  }
  let tools;
  try {
    tools = toolbox(ctx, io, openWorkspace);
  } catch (error) {
    if (!isExpected(error)) throw error;
    io.out(`Plugin list unavailable (${error.message}); later: mca plugins`);
    return 0;
  }
  if (RECOMMENDS.has(options.mode)) tools.stopLabel = KEEP_STOP;
  const shown = io.acceptedAll() ? options.shown : undefined;
  const choice = await selection(tools, { ...options, shown });
  if (choice === null) {
    io.out(LEFT_ALONE);
    return 0;
  }
  const together = guidedRun && asksOnce(tools, options);
  const deferred = new Set();
  const picked = together && !options.named && !io.acceptedAll();
  const briefs = picked ? new Map() : undefined;
  const prepared = await prepareAll(tools, choice.add, {
    ...options,
    shown,
    together,
    deferred,
    briefs,
    guided: guidedRun,
    replacing: choice.drop.length > 0,
  });
  const results =
    prepared === null || !together
      ? prepared
      : await agreedResults(tools, prepared, { deferred, briefs });
  if (results === null) {
    io.out(LEFT_ALONE);
    return options.named ? 1 : 0;
  }
  if (guidedRun) {
    const refused = results.filter((item) => item.refused);
    const names = refused.map((item) => item.name);
    recordDeclined(openWorkspace, {
      add: [...choice.decline, ...names],
      drop: choice.add
        .map((row) => row.name)
        .filter((name) => !names.includes(name)),
    });
  }
  const stuck = [];
  for (const row of choice.drop) {
    const failed = await attempt(row.name, async () => {
      remove(openWorkspace, row.name, ctx, io);
      return null;
    });
    if (failed !== null) stuck.push(failed);
  }
  for (const { name, reason } of stuck) io.out(`${name}: ${reason}`);
  recordDeclined(openWorkspace, { add: choice.drop.map((row) => row.name) });
  const code = await installAll(tools, results, {
    ...options,
    guided: guidedRun,
    removed: choice.drop.length > stuck.length,
  });
  if (guidedRun) await pickProviders(tools);
  return stuck.length > 0 ? 1 : code;
}

const UPDATE_SKIPPED =
  "Plugin update check skipped (GitHub could not be reached); later: mca plugin update";

function installedNames(openWorkspace) {
  try {
    return openWorkspace()
      .manifest.pluginList()
      .map((record) => record.name);
  } catch (error) {
    if (!(error instanceof InstallerError)) throw error;
    return [];
  }
}

async function checkUpdates(ctx, io, openWorkspace, options, installed) {
  const wanted = !options.named || options.yes;
  const asking = options.yes || io.interactive;
  if (options.none || !wanted || !asking || installed.length === 0) {
    const names = [...options.given.keys()].filter((name) =>
      installed.includes(name),
    );
    noteNotStored(io, openWorkspace, options.given, names);
    return 0;
  }
  const given = new Map(
    [...options.given].filter(([name]) => installed.includes(name)),
  );
  try {
    const tools = { ...toolbox(ctx, io, openWorkspace), strict: true };
    return await update(tools, undefined, {
      ...options,
      given,
      named: false,
      unreached: UNREACHED_CODES,
    });
  } catch (error) {
    if (!isExpected(error)) throw error;
    if (error.code === "ABORTED") {
      io.out(error.message);
      return null;
    }
    const offline = UNREACHED_CODES.has(error.code);
    io.out(offline ? UPDATE_SKIPPED : `Plugin update check: ${error.message}`);
    return 0;
  }
}

export async function updatePlugins(ctx, io, openWorkspace, options) {
  const before = installedNames(openWorkspace);
  const checked = await checkUpdates(ctx, io, openWorkspace, options, before);
  if (checked === null) return 0;
  const given = new Map(
    [...options.given].filter(([name]) => !before.includes(name)),
  );
  const offered = await offerPlugins(ctx, io, openWorkspace, {
    ...options,
    given,
    mode: "update",
  });
  return checked || offered;
}

export async function commandPlugins(values, ctx, io, openWorkspace) {
  if (!io.interactive || io.prompter === null) {
    io.err(NEEDS_TERMINAL);
    return 1;
  }
  return offerHere(values, ctx, io, openWorkspace, "plugins");
}

function offerHere(values, ctx, io, openWorkspace, mode) {
  openWorkspace();
  return offerPlugins(ctx, io, openWorkspace, {
    ...pluginOptions(values),
    mode,
  });
}

const onScreen = (values, io) =>
  io.interactive && io.prompter !== null && !values.yes;

async function pickUpdates(values, ctx, io, openWorkspace) {
  const options = { ...pluginOptions(values), named: false };
  const tools = toolbox(ctx, io, openWorkspace);
  const newer = await newerReleases(tools);
  if (newer.length === 0) return update(tools, undefined, options);
  const rows = newer.map(({ owned, next }) => ({
    name: owned.name,
    label: owned.name,
    detail: `${owned.version} -> ${next}`,
    ticked: true,
  }));
  const { cancelled, picked } = await io.prompter.list(rows, {
    title: UPDATE_TITLE,
  });
  if (cancelled) {
    io.out(LEFT_ALONE);
    return 0;
  }
  const held = new Set(
    rows.filter((row) => !picked.includes(row)).map((row) => row.name),
  );
  return update(tools, undefined, { ...options, held, listed: true });
}

export async function commandPluginForms(
  values,
  positionals,
  ctx,
  io,
  openWorkspace,
) {
  const [action] = positionals;
  if (positionals.length <= 1 && onScreen(values, io)) {
    if (action === "update") {
      return pickUpdates(values, ctx, io, openWorkspace);
    }
    const removing = action === "remove" && values["plugin-config"];
    if (PICKER_FORMS.has(action) && !removing) {
      const mode = PICKER_FORMS.get(action);
      return offerHere(values, ctx, io, openWorkspace, mode);
    }
  }
  return commandPlugin(values, positionals, ctx, io, openWorkspace);
}
