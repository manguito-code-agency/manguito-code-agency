import { join } from "node:path";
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
import {
  applies,
  effectiveValues,
  findUnmet,
  missingLines,
  requirementLabel,
  settingFlag,
  settleRequirements,
  systemProblem,
} from "../../payload/core/lib/plugins/requires.mjs";
import { commandArgument } from "../output/shell-word.mjs";
import { fit, screenWidth } from "../../payload/core/lib/plugins/screen.mjs";
import {
  ask,
  assertCompatible,
  candidate,
  commit,
  configFlags,
  fetchPlugin,
  flagValues,
  noteUnused,
  place,
  printConsent,
  printSetupHint,
  printSignIn,
  recordDeclined,
  recordProvider,
  remove,
  reply,
  revisionOf,
  sourceOf,
  storedValues,
  tellOwnServers,
  toolbox,
  update,
} from "./plugin.mjs";

const TITLE = "Plugins: tick what you want";
const LEFT_ALONE = "Plugins left as they were.";
const NEW_SESSION = "Open a new session so the harness loads it.";
const NEEDS_TERMINAL =
  "mca: mca plugins needs a terminal; to script it use mca plugin add, remove or list.";
const OFFLINE_CODES = new Set(["FETCH_FAILED", "GIT_MISSING"]);
const UNREACHED_CODES = new Set([
  ...OFFLINE_CODES,
  "REGISTRY_OFFLINE",
  "REGISTRY_RATE_LIMIT",
]);
const RISKS = [
  ["runs hooks", ["hooks"]],
  ["adds servers", ["connectors"]],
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

function missingNow(tools, facts, name, requires, given) {
  const flags = Object.fromEntries(given.get(name) ?? []);
  let stored;
  try {
    stored = storedValues(tools, { name, contributions: { requires } });
  } catch (error) {
    if (!(error instanceof PluginError)) throw error;
    stored = {};
  }
  const values = effectiveValues(
    requires,
    { ...stored, ...flags },
    facts.platform,
  );
  return requires
    .filter((item) => applies(item, values, facts.platform))
    .filter(
      (item) =>
        (item.kind === "tool" && !resolveProgram(item.name, facts).ok) ||
        (item.kind === "config" && !Object.hasOwn(values, item.key)),
    )
    .map(requirementLabel);
}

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
    requires: (contributions.requires ?? []).map(requirementLabel),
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
  const missing = missingNow(tools, facts, item.name, manifest.requires, given);
  const needs = missing.length > 0 ? [`needs: ${missing.join(", ")}`] : [];
  return {
    name: item.name,
    label: item.name,
    detail: item.description || manifest.description,
    license,
    tags: [licenseTag(license), ...risks, ...needs],
    risks,
    requires: manifest.requires.map(requirementLabel),
    depends: manifest.requires.some((item) => item.when),
    declined: declined.includes(item.name),
    ticked:
      preticks &&
      !declined.includes(item.name) &&
      recommends(manifest.recommend, facts),
    spec: `${item.repo}@${item.tag}`,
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
  const found = await searchOrg(tools);
  const installed = session.manifest.pluginList();
  const owned = new Set(installed.map((record) => record.name));
  const facts = localFacts(tools);
  const kit = effectiveKit(session.ws, session.payloadRoot);
  const context = {
    facts,
    given,
    declined: kit.plugins?.declined ?? [],
    preticks: mode !== "plugins",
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
  if (mode !== "plugins") return offered;
  const listed = [...found.candidates, ...found.needsKit];
  return [
    ...installed.map((record) =>
      installedRow(
        tools,
        record,
        listed.find((item) => item.name === record.name),
        facts.platform,
      ),
    ),
    ...offered,
  ];
}

function needsNote({ requires = [], depends }) {
  if (requires.length === 0) return [];
  const listed = requires.map((label) => cleanText(label, 80)).join(", ");
  const answers = depends ? " (depending on your answers)" : "";
  return [`needs ${listed}${answers}`];
}

function summaryLine(row, width) {
  const notes = [
    row.license ? `license ${cleanText(row.license, 64)}` : "no license",
    ...(row.risks ?? []),
    ...needsNote(row),
  ];
  return fit(`  ${row.name} (${notes.join("; ")})`, width);
}

function summaryLines({ add, drop, decline }, width) {
  const listed = (rows) => rows.flatMap((row) => summaryLine(row, width));
  return [
    ...(add.length > 0 ? ["To add:", ...listed(add)] : []),
    ...(drop.length > 0 ? ["To remove:", ...listed(drop)] : []),
    ...(decline.length > 0 ? [`Not wanted: ${decline.join(", ")}`] : []),
  ];
}

async function chooseOnScreen(tools, rows, mode) {
  const { io } = tools;
  const { cancelled, picked } = await io.prompter.list(rows, { title: TITLE });
  if (cancelled) return null;
  const choice = {
    add: picked.filter((row) => !row.installed && !row.locked),
    drop: rows.filter((row) => row.installed && !picked.includes(row)),
    decline: rows
      .filter((row) => !row.installed && !row.locked && !picked.includes(row))
      .filter((row) => mode !== "plugins" && !row.declined)
      .map((row) => row.name),
  };
  const lines = summaryLines(choice, screenWidth(io.term.columns));
  if (lines.length === 0) return choice;
  for (const line of lines) io.out(line);
  return (await io.prompter.agree("Apply?")) ? choice : null;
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
    return leftOut(wanted.name, `missing setting ${keys}; ${add}`);
  }
  const reason = ["its needs are not met", add].filter(Boolean).join("; ");
  return leftOut(wanted.name, reason, {
    lines: missingLines(wanted.name, unmet),
  });
}

async function guided(tools, wanted) {
  const { io } = tools;
  const settled = await settleRequirements([wanted], {
    ...place(tools),
    spawn: tools.ctx.spawn,
    ui: {
      out: io.out,
      ask: (question) => reply(tools, question),
    },
  });
  if (settled.outcome === "cancelled") return { cancelled: true };
  const [ready] = settled.ready;
  return ready === undefined
    ? leftOut(wanted.name, "you skipped what it needs")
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
  printConsent(tools, record, {
    description: verified.manifest.description,
    leftOut: verified.leftOut,
  });
  const known = { ...storedValues(tools, record), ...given };
  tellOwnServers(tools, record, known);
  const asking = options.guided;
  const trusted = inOrganization(record);
  if (!asking && !trusted && !(options.named && options.trust)) {
    return leftOut(
      record.name,
      `not from ${registry.org}; add --trust-plugin`,
      { failed: options.named },
    );
  }
  const question = installQuestion("Install", record, registry.org);
  if (asking && !(await ask(tools, question, trusted))) {
    return leftOut(record.name, "you said no", { refused: true });
  }
  const wanted = candidate(fetched, {
    values: known,
    named: options.named,
  });
  return asking ? guided(tools, wanted) : unattended(tools, wanted, row);
}

async function attempt(name, work) {
  try {
    return await work();
  } catch (error) {
    if (!isExpected(error)) throw error;
    return leftOut(name, error.message, {
      failed: !UNREACHED_CODES.has(error.code),
    });
  }
}

function report(io, installed, left) {
  if (left.length > 0) {
    io.out(`Plugins installed: ${installed.join(", ") || "none"}`);
  }
  for (const { name, reason, lines } of left) {
    for (const line of lines) io.out(line);
    io.out(`Left out ${name}: ${reason}`);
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
  let active = false;
  for (const { wanted, values } of results.filter((item) => item.wanted)) {
    const done = await attempt(wanted.name, async () => {
      assertCompatible(tools, wanted.fetched, values);
      active = commit(tools, wanted, values) || active;
      installed.push(wanted.name);
      recordDeclined(tools.openWorkspace, { drop: [wanted.name] });
      io.out(`Installed ${wanted.name} ${wanted.fetched.record.version}.`);
      printSignIn(tools, wanted, values);
      printSetupHint(io, wanted.fetched.record);
      return null;
    });
    if (done !== null) left.push(done);
  }
  report(io, installed, left);
  if (active) io.out(NEW_SESSION);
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
  const rows = await listRows(tools, options);
  if (options.yes) {
    const add = rows.filter((row) => row.ticked && !row.installed);
    if (add.length === 0 && rows.length > 0) {
      tools.io.out(
        "No plugin is recommended for this workspace; later: mca plugins",
      );
    }
    return { add, drop: [], decline: [] };
  }
  if (rows.length === 0) return { add: [], drop: [], decline: [] };
  return chooseOnScreen(tools, rows, options.mode);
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
    const listed = names.map((name, at) => `${at + 1}) ${name}`).join("  ");
    const typed = (
      await reply(
        tools,
        `More than one plugin provides ${kind}: ${listed}\nWhich one should the kit use?`,
      )
    ).trim();
    const name =
      names[Number(typed) - 1] ?? names.find((item) => item === typed);
    if (name === undefined) {
      io.out(`No ${kind} provider picked; run mca plugins to pick one.`);
      continue;
    }
    recordProvider(openWorkspace, kind, name);
    io.out(`The kit now uses ${name} for ${kind}.`);
  }
}

export async function offerPlugins(ctx, io, openWorkspace, options) {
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
  const choice = await selection(tools, options);
  if (choice === null) {
    io.out(LEFT_ALONE);
    return 0;
  }
  const results = await prepareAll(tools, choice.add, {
    ...options,
    guided: guidedRun,
    replacing: choice.drop.length > 0,
  });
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
  return offerPlugins(ctx, io, openWorkspace, {
    ...pluginOptions(values),
    mode: "plugins",
  });
}
