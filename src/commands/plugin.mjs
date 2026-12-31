import { existsSync, lstatSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { createInterface } from "node:readline/promises";
import {
  activatePlugins,
  pruneEmpty,
  writeKitConfig,
  writeLock,
} from "../installer/apply.mjs";
import { moveAside } from "../installer/backup.mjs";
import {
  droppedBy,
  ownedSettings,
  takeOut,
  unwrittenRules,
} from "../installer/plugin-unwire.mjs";
import { InstallerError } from "../installer/confine.mjs";
import {
  PLUGIN_ALLOW_NOTE,
  dropPluginRules,
  followPluginRules,
  pluginRunsUnasked,
} from "../installer/permissions.mjs";
import { readPermissionsCatalog } from "../installer/stacks.mjs";
import { select } from "../output/select.mjs";
import { afterTypedAhead } from "../output/type-ahead.mjs";
import {
  byPerson,
  finishSwitches,
  offerSwitches,
  releaseSwitches,
  runSetups,
  setupHint,
  startsSetup,
  tellSwitches,
} from "./finish-install.mjs";
import { assertCurrentVouched, withLock } from "../installer/engine.mjs";
import { createGitFetcher, validateRepo } from "../installer/git-fetch.mjs";
import {
  effectiveKit,
  loadDefaults,
  permissionsSetting,
  readKitConfig,
} from "../installer/manifest.mjs";
import { isSealed, unsealedInputs } from "../installer/surface.mjs";
import { ensureHooksDir } from "../../payload/core/lib/hooks/queue.mjs";
import { readRegularFile } from "../../payload/core/lib/hooks/regular-file.mjs";
import {
  MANIFEST_FILE,
  MANIFEST_LIMITS,
  parseManifest,
} from "../../payload/core/lib/plugins/manifest.mjs";
import { counted, isUnprintable } from "../../payload/core/lib/printable.mjs";
import {
  PluginError,
  changedFiles,
  completeRecord,
  consentLines,
  inOrganization,
  installQuestion,
  notWiredLines,
  pluginRecord,
  pluginRoot,
  reconfigurePlugin,
  recordedText,
  removePlugin,
  sameReview,
  storePlugin,
  switchedOnLines,
  updateLines,
  verifySnapshot,
} from "../../payload/core/lib/plugins/install.mjs";
import {
  chosenValues,
  installProblem,
  settingsProblem,
  ownServerNotes,
} from "../../payload/core/lib/plugins/compile.mjs";
import {
  forgetAnswers,
  keepAnswers,
  pluginConfigPath,
  readKeptAnswers,
  readPluginConfig,
  stagePluginConfig,
} from "../../payload/core/lib/plugins/config-store.mjs";
import {
  configProblem,
  effectiveValues,
  helpLines,
  missingLines,
  settleRequirements,
  signIns,
  systemProblem,
} from "../../payload/core/lib/plugins/requires.mjs";
import {
  cleanText,
  compareVersions,
  createRegistry,
  needsNewerKit,
  newestRelease,
  onRelease,
  parsePluginSpec,
  pickRevision,
  RegistryError,
} from "../../payload/core/lib/plugins/registry.mjs";
import {
  fit,
  fitAll,
  screenWidth,
} from "../../payload/core/lib/plugins/screen.mjs";

const USAGE =
  "Usage: mca plugin add <name|owner/repo[@ref]|./path> | remove <name> | list | update [name] | search [text]";
const FLAG_USAGE = "--plugin-config takes <plugin>.<key>=<value>";
const URL_BASE = "https://github.com/";
const DEPS = { writeLock, moveAside, pruneEmpty };
const UNREVIEWED =
  "Not active yet: settings in this folder changed since the last mca init; run mca init to review them.";
const NEW_SESSION = "Start a new chat in your agent to load your plugins.";
const UNCHECKED = {
  REGISTRY_RATE_LIMIT: "GitHub's limit for unsigned requests is used up",
  REGISTRY_OFFLINE: "GitHub could not be reached",
  REGISTRY_STATUS: "GitHub did not answer the question",
};

function usageError(message) {
  return Object.assign(new Error(message), { usage: true });
}

function registrySettings(session, io) {
  const shipped = loadDefaults(session.payloadRoot).plugins?.registry;
  if (shipped === undefined) {
    throw new PluginError(
      "PLUGIN_ENGINE",
      "This engine has no plugin support yet; run mca upgrade first",
    );
  }
  if (readKitConfig(session.ws) === null) return shipped;
  const own = effectiveKit(session.ws, session.payloadRoot).plugins.registry;
  if (isSealed(session.ws, session.manifest.inputs)) return own;
  if (own.org !== shipped.org || own.topic !== shipped.topic) {
    io.out(
      `Note: kit.json names a plugin registry you have not reviewed; using ${shipped.org}. Run mca init to review it.`,
    );
  }
  return shipped;
}

export function toolbox(ctx, io, openWorkspace) {
  const session = openWorkspace();
  const { org, topic } = registrySettings(session, io);
  return {
    ctx,
    io,
    session,
    openWorkspace,
    fetcher: ctx.fetcher ?? createGitFetcher(),
    registry: createRegistry({
      org,
      topic,
      fetch: ctx.fetch,
      cacheDir: ensureHooksDir(ctx.env),
      now: ctx.now,
      kitVersion: session.engineVersion,
    }),
  };
}

export async function reply(tools, question) {
  const { ctx, io } = tools;
  const streams = ctx.prompt ?? {
    input: process.stdin,
    output: process.stdout,
  };
  return afterTypedAhead(streams.input, ctx.signals, async () => {
    const reader = createInterface(streams);
    try {
      const shown = question.split("\n").map(io.term.printable).join("\n");
      return await reader.question(`${shown} `);
    } finally {
      reader.close();
    }
  });
}

export function choose(tools, question) {
  const { ctx } = tools;
  return select(question, {
    ...ctx.prompt,
    env: ctx.env,
    platform: ctx.platform,
    signals: ctx.signals,
  });
}

export function guidedUi(tools) {
  const now = () => (tools.ctx.now ?? Date.now)();
  return {
    out: tools.io.out,
    ask: (question) => reply(tools, question),
    select: (question) => choose(tools, question),
    stopLabel: tools.stopLabel,
    kept: (name) => readKeptAnswers(name, place(tools), now()),
    keep: (name, values) => keepAnswers(name, values, place(tools), now()),
  };
}

const YES_WORDS = new Set(["y", "yes"]);
const ALL_WORDS = new Set(["a", "all"]);
const YES_HINTS = new Map([
  [true, "[Y/n]"],
  [false, "[y/N]"],
]);

export async function ask(tools, question, defaultYes, { covered } = {}) {
  const { ctx, io } = tools;
  if (!io.interactive) return false;
  if (ctx.confirm) {
    return io.confirm(question, covered ? { kind: "plugin" } : undefined);
  }
  const more = covered === true && io.ownTerminal;
  if (more && io.acceptedAll()) {
    io.out(`${question} yes (all)`);
    return true;
  }
  const hint = YES_HINTS.get(defaultYes);
  const shown = more ? hint.replace("]", "/a]") : hint;
  const word = (await reply(tools, `${question} ${shown}`))
    .trim()
    .toLowerCase();
  if (more && ALL_WORDS.has(word)) {
    io.acceptAll();
    return true;
  }
  return word === "" ? defaultYes : YES_WORDS.has(word);
}

export const asksOnce = (tools, options) =>
  byPerson(tools.io, options) && tools.io.prompter !== null;

export const agreementUi = (tools, deferred) => ({
  ...guidedUi(tools),
  usual: tools.io.acceptedAll(),
  deferred: (name) => deferred.add(name),
  ...(tools.io.held && {
    hold: (name, lines) => tools.io.held.set(name, lines),
  }),
});

export async function settleSettings(tools, wanted, ui) {
  const settings = wanted.requires.filter((item) => item.kind === "config");
  const settled = await settleRequirements(
    [{ ...wanted, requires: settings }],
    { ...place(tools), spawn: tools.ctx.spawn, ui },
  );
  if (settled.outcome === "cancelled") return { cancelled: true };
  return { values: settled.ready[0]?.values };
}

const joined = (names) =>
  names.length === 1
    ? names[0]
    : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

const agreeRows = (settings, details) => [
  { value: "yes", label: "Yes", aliases: ["y"] },
  { value: "no", label: "No", aliases: ["n"] },
  ...(settings
    ? [{ value: "change", label: "Change the settings", aliases: ["change"] }]
    : []),
  ...(details
    ? [{ value: "show", label: "Show every detail first", aliases: ["show"] }]
    : []),
];

async function changeSettings(tools, items, deferred) {
  for (const item of items.filter(({ wanted }) => deferred.has(wanted.name))) {
    const ui = guidedUi(tools);
    const settings = item.wanted.requires.filter(
      (requirement) => requirement.kind === "config",
    );
    const settled = await settleRequirements(
      [{ ...item.wanted, values: {}, requires: settings }],
      { ...place(tools), spawn: tools.ctx.spawn, ui, changing: true },
    );
    if (settled.outcome === "cancelled") return false;
    item.values = settled.ready[0]?.values ?? item.values;
  }
  return true;
}

export async function agreeInstall(tools, items, deferred, briefs = new Map()) {
  if (items.length === 0 || tools.io.acceptedAll()) return true;
  const told = items.flatMap(({ wanted }) => briefs.get(wanted.name) ?? []);
  const question = `Install ${joined(items.map(({ wanted }) => wanted.name))}?`;
  if (deferred.size + told.length === 0) return ask(tools, question, true);
  const rows = agreeRows(deferred.size > 0, told.length > 0);
  const note = told.flatMap((brief) => brief.note);
  for (;;) {
    const choice = await choose(tools, { title: question, note, rows });
    if (choice === "show") {
      for (const line of told.flatMap((brief) => brief.details)) {
        tools.io.out(line);
      }
      continue;
    }
    if (choice === null) return null;
    if (choice !== "change") return choice === "yes";
    if (!(await changeSettings(tools, items, deferred))) return false;
  }
}

function uncheckedError(org, fullName, error) {
  const later = error.until ? `after ${error.until}` : "later";
  return new RegistryError(
    error.code,
    `Could not check that ${fullName} belongs to ${org}: ${UNCHECKED[error.code]}. Try again ${later}`,
  );
}

async function confirmedRepo(tools, fullName, missing) {
  const { org } = tools.registry;
  try {
    return await tools.registry.repository(fullName);
  } catch (error) {
    if (!(error instanceof RegistryError) || tools.strict) throw error;
    if (error.code === "REGISTRY_NOT_FOUND" && missing) throw missing;
    const [owner] = fullName.split("/");
    if (
      owner.toLowerCase() === org.toLowerCase() &&
      Object.hasOwn(UNCHECKED, error.code)
    ) {
      throw uncheckedError(org, fullName, error);
    }
    tools.io.out(
      `Note: could not confirm which organization holds ${fullName} (${error.message})`,
    );
    return { fullName, inOrg: false };
  }
}

async function repoSource(tools, fullName, missing) {
  validateRepo(fullName);
  const found = await confirmedRepo(tools, fullName, missing);
  return {
    target: { repo: found.fullName },
    repo: `${URL_BASE}${found.fullName}`,
    inOrg: found.inOrg,
  };
}

async function namedRepo(tools, name) {
  const conventional = `${tools.registry.org}/mca-plugin-${name}`;
  try {
    const { candidates, needsKit } = await tools.registry.search();
    const named = [...candidates, ...needsKit].filter(
      (item) => item.name === name,
    );
    const usual = named.find((item) => item.repo === conventional);
    const found = usual ?? named[0];
    return { repo: found?.repo ?? conventional, unlisted: found === undefined };
  } catch (error) {
    if (!(error instanceof RegistryError)) throw error;
    tools.io.out(`Note: ${error.message}`);
    return { repo: conventional, unlisted: false };
  }
}

function localSource(tools, path) {
  const dir = resolve(tools.ctx.cwd, path);
  const plain = ![...dir].some((char) =>
    isUnprintable(char, { keepTab: false }),
  );
  if (!plain || !statSync(dir, { throwIfNoEntry: false })?.isDirectory()) {
    throw new PluginError("PLUGIN_SOURCE", `No folder at ${dir}`);
  }
  if (!existsSync(join(dir, ".git")) && !existsSync(join(dir, "HEAD"))) {
    throw new PluginError(
      "PLUGIN_SOURCE",
      `${dir} is not a git repository; commit the plugin folder with git, then add it`,
    );
  }
  return { target: { dir }, repo: dir, inOrg: false };
}

export async function sourceOf(tools, spec) {
  if (spec.kind === "local") return localSource(tools, spec.path);
  if (spec.kind === "repo") {
    if (!/^[^/]+\/[^/]+$/.test(spec.target)) throw usageError(USAGE);
    return repoSource(tools, spec.target);
  }
  if (!/^[a-z][a-z0-9-]{0,39}$/.test(spec.target)) throw usageError(USAGE);
  const { repo, unlisted } = await namedRepo(tools, spec.target);
  const missing = unlisted
    ? new PluginError(
        "PLUGIN_UNKNOWN",
        `No plugin named ${spec.target}; mca plugin search lists them`,
      )
    : undefined;
  return repoSource(tools, repo, missing);
}

export async function revisionOf(tools, spec, source) {
  if (spec.kind === "local" && spec.ref === null) {
    const commit = await tools.fetcher.head(source.target);
    return { ref: commit, commit, tag: null };
  }
  const tags = await tools.fetcher.tags(source.target);
  const revision = pickRevision(tags, spec.ref);
  return revision.tag === null
    ? { ...revision, released: onRelease(tags, revision.commit) }
    : revision;
}

export async function fetchPlugin(tools, source, revision) {
  const snapshot = await tools.fetcher.snapshot({
    ...source.target,
    commit: revision.commit,
  });
  const verified = verifySnapshot(snapshot, {
    tag: revision.tag,
    kitVersion: tools.session.engineVersion,
  });
  const record = pluginRecord(verified, {
    repo: source.repo,
    ref: revision.ref,
    commit: revision.commit,
    tree: snapshot.tree,
    inOrg: source.inOrg && revision.released !== false,
    released: revision.released,
  });
  return { verified, record };
}

function activation(session, io) {
  try {
    if (readKitConfig(session.ws) === null) return false;
    if (unsealedInputs(session.ws, session.manifest.inputs).unsealed.length) {
      io.out(UNREVIEWED);
      return false;
    }
    return true;
  } catch (error) {
    if (!(error instanceof InstallerError)) throw error;
    io.out(`Not active yet: ${error.message}`);
    return false;
  }
}

function activate(session, platform) {
  followPluginRules(session, { platform });
  activatePlugins(session);
}

function activateOrNote(session, io, platform) {
  try {
    activate(session, platform);
    return true;
  } catch (error) {
    io.out(`Note: the rest could not be refreshed: ${error.message}`);
    return false;
  }
}

function changeDeps(session, io, { previous, next, platform }) {
  const active = activation(session, io);
  const left = [];
  if (previous === undefined) {
    const wire = active ? (current) => activate(current, platform) : undefined;
    return { active, left, deps: { ...DEPS, activate: wire } };
  }
  const gone = droppedBy(session.ws, previous, next);
  const owned = ownedSettings(session, gone);
  const unwire = (current) => {
    let activated = false;
    if (active && next === null) {
      activated = activateOrNote(current, io, platform);
    } else if (active) {
      activate(current, platform);
      activated = true;
    }
    if (next === null && !activated) {
      dropPluginRules(current, previous.name, { platform });
    }
    left.push(...takeOut(current, gone, owned, { activated, pruneEmpty }));
    writeLock(current);
  };
  return { active, left, deps: { ...DEPS, activate: unwire } };
}

function assertGone(name, left) {
  if (left.length === 0) return;
  throw new PluginError(
    "PLUGIN_STILL_ACTIVE",
    `${name} was changed, but this stays active: ${left.join("; ")}. Fix what is named and run mca init in this folder to take it out`,
  );
}

function report(session, io) {
  for (const note of session.report.notices) io.out(`Note: ${note}`);
  const lines = new Set(
    session.report.skipped.map(
      ({ path, reason }) => `Skipped ${path}: ${reason}`,
    ),
  );
  for (const line of lines) {
    const shown = io.term.printable(line);
    if (io.notes) io.notes.push(shown);
    else io.out(shown);
  }
}

function reportUnwritten(session, io, record) {
  const newPath = unwrittenRules(session, record);
  if (newPath === null) return;
  io.out(
    `Note: the rules of ${record.name} did not go into AGENTS.md because its mca block was edited by hand; the new block is in ${newPath}`,
  );
}

const KEPT_CODES = new Set(["PLUGIN_NEEDS_KIT", "PLUGIN_OTHER_OS"]);

function locked(session, work) {
  return withLock(session.engineDir, work);
}

export function assertCompatible(tools, { record, verified }, values = {}) {
  const session = tools.openWorkspace();
  const elsewhere = systemProblem(
    record.contributions.systems,
    tools.ctx.platform ?? process.platform,
  );
  if (elsewhere !== null) {
    throw new PluginError("PLUGIN_OTHER_OS", `${record.name} is ${elsewhere}`);
  }
  if (readKitConfig(session.ws) === null) return;
  const place = {
    workspace: session.ws,
    kit: effectiveKit(session.ws, session.payloadRoot),
    homedir: session.homedir,
    env: tools.ctx.env,
  };
  const problem = installProblem({
    ...place,
    coreDir: join(session.payloadRoot, "core"),
    locked: {
      plugins: session.manifest.pluginList(),
      entries: session.manifest.list(),
    },
    record,
    values,
    files: verified.files,
  });
  if (problem !== null) {
    throw new PluginError("PLUGIN_REFUSED", cleanText(problem, 600));
  }
}

export function tellOwnServers(tools, record, values) {
  const session = tools.openWorkspace();
  if (readKitConfig(session.ws) === null) return;
  const notes = ownServerNotes({
    workspace: session.ws,
    kit: effectiveKit(session.ws, session.payloadRoot),
    homedir: session.homedir,
    env: tools.ctx.env,
    record,
    values: effectiveValues(
      record.contributions.requires,
      values,
      tools.ctx.platform ?? process.platform,
    ),
  });
  tools.told ??= new Set();
  for (const note of notes.filter((item) => !tools.told.has(item))) {
    tools.told.add(note);
    tools.io.out(`Note: ${note}`);
  }
}

function withStored(tools, record, flags) {
  const values = { ...storedValues(tools, record), ...flags };
  const kept = effectiveValues(
    record.contributions.requires,
    values,
    place(tools).platform,
  );
  for (const key of Object.keys(kept).filter(
    (key) => !Object.hasOwn(flags, key),
  )) {
    tools.io.out(
      `Using your stored setting ${key} from ${pluginConfigPath(record.name, place(tools))}`,
    );
  }
  return values;
}

function withChoices(record, values) {
  const choices = chosenValues(record.contributions, values);
  const bare = { ...record };
  delete bare.choices;
  return Object.keys(choices).length === 0 ? bare : { ...bare, choices };
}

function assertUnmoved(session, name, previous) {
  if (session.manifest.pluginGet(name)?.commit !== previous?.commit) {
    throw new PluginError(
      "PLUGIN_CHANGED",
      `${name} changed while you were answering; nothing was changed, run the command again`,
    );
  }
}

function assertSettingsCompatible(tools, previous, values) {
  const session = tools.openWorkspace();
  if (readKitConfig(session.ws) === null) return;
  const problem = settingsProblem({
    workspace: session.ws,
    coreDir: join(session.payloadRoot, "core"),
    kit: effectiveKit(session.ws, session.payloadRoot),
    homedir: session.homedir,
    env: tools.ctx.env,
    locked: {
      plugins: session.manifest.pluginList(),
      entries: session.manifest.list(),
    },
    record: completeRecord(session.ws, previous),
    values,
  });
  if (problem !== null) {
    throw new PluginError("PLUGIN_REFUSED", cleanText(problem, 600));
  }
}

function reconfigure(tools, { previous, values }) {
  return locked(tools.openWorkspace(), () => {
    const session = tools.openWorkspace();
    assertUnmoved(session, previous.name, previous);
    const next = withChoices(previous, values);
    const { platform } = tools.ctx;
    const change = changeDeps(session, tools.io, { previous, next, platform });
    reconfigurePlugin(session, next, change.deps);
    report(session, tools.io);
    reportUnwritten(session, tools.io, next);
    return change;
  });
}

function store(tools, fetched, { previous, values }) {
  const { record, verified } = fetched;
  return locked(tools.openWorkspace(), () => {
    const session = tools.openWorkspace();
    assertUnmoved(session, record.name, previous);
    const { switches } = session.manifest.pluginGet(record.name) ?? {};
    const kept = switches ? { ...record, switches } : record;
    const chosen = withChoices(kept, values);
    const change = changeDeps(session, tools.io, {
      previous,
      next: chosen,
      platform: tools.ctx.platform,
    });
    const content = { record: chosen, files: verified.files };
    storePlugin(session, content, change.deps);
    releaseSwitches(session, tools.io);
    report(session, tools.io);
    reportUnwritten(session, tools.io, chosen);
    return change;
  });
}

function editKit(openWorkspace, edit) {
  locked(openWorkspace(), () => {
    const session = openWorkspace();
    const config = readKitConfig(session.ws);
    if (config === null || !edit(config)) return;
    writeKitConfig(session, config);
    writeLock(session);
  });
}

export function recordDeclined(openWorkspace, { add = [], drop = [] }) {
  editKit(openWorkspace, (config) => {
    const before = config.plugins?.declined ?? [];
    const next = [...new Set([...before, ...add])]
      .filter((name) => !drop.includes(name))
      .sort();
    if (next.join() === before.join()) return false;
    config.plugins = { ...config.plugins, declined: next };
    return true;
  });
}

export function recordProvider(openWorkspace, kind, name) {
  editKit(openWorkspace, (config) => {
    const providers = { ...config.plugins?.providers, [kind]: name };
    config.plugins = { ...config.plugins, providers };
    return true;
  });
}

function dropProvider(config, name) {
  const all = Object.entries(config.plugins?.providers ?? {});
  const kept = all.filter(([, provider]) => provider !== name);
  if (kept.length === all.length) return false;
  config.plugins = { ...config.plugins, providers: Object.fromEntries(kept) };
  return true;
}

function forgetProvider(openWorkspace, name) {
  try {
    editKit(openWorkspace, (config) => dropProvider(config, name));
  } catch (error) {
    if (error.code !== "KIT_INVALID") throw error;
  }
}

export function configFlags(entries = []) {
  const given = new Map();
  for (const entry of entries) {
    const equals = entry.indexOf("=");
    const dot = entry.indexOf(".");
    if (dot < 1 || equals < dot + 2) throw usageError(FLAG_USAGE);
    const plugin = entry.slice(0, dot);
    const values = given.get(plugin) ?? new Map();
    values.set(entry.slice(dot + 1, equals), entry.slice(equals + 1));
    given.set(plugin, values);
  }
  return given;
}

function assertFlagPlugins(given, names) {
  for (const plugin of given.keys()) {
    if (!names.includes(plugin)) {
      throw usageError(
        `--plugin-config names ${cleanText(plugin, 60)}, which this command does not install`,
      );
    }
  }
}

export function flagValues(given, name, requires) {
  const entries = [...(given.get(name) ?? [])];
  for (const [key, value] of entries) {
    const requirement = requires.find(
      (item) => item.kind === "config" && item.key === key,
    );
    const shown = `--plugin-config ${name}.${cleanText(key, 60)}`;
    if (requirement === undefined) {
      throw usageError(`${shown}: ${name} has no such setting`);
    }
    const problem = configProblem(requirement, value);
    if (problem !== null) throw usageError(`${shown} ${problem}`);
  }
  return Object.fromEntries(entries);
}

export function noteUnused(tools, given, name) {
  if (!given.has(name)) return;
  if (tools.openWorkspace().manifest.pluginGet(name) === undefined) {
    tools.io.out(
      `Note: nothing is installed for ${cleanText(name, 60)}, so --plugin-config was not stored.`,
    );
    return;
  }
  const flags = [...given.get(name)].map(
    ([key, value]) =>
      `--plugin-config ${name}.${cleanText(key, 60)}=${cleanText(value, 80)}`,
  );
  tools.io.out(
    `Note: --plugin-config for ${name} was not applied; it is already installed, so run: mca plugin update ${name} ${flags.join(" ")}`,
  );
}

export function printConsent(tools, record, options) {
  const { description, leftOut, person } = options;
  const lines = consentLines(record, {
    description,
    leftOut,
    org: tools.registry.org,
    width: screenWidth(tools.io.term.columns),
  });
  for (const line of [...lines, ...notWiredLines(record)]) tools.io.out(line);
  tellUnasked(tools, record);
  if (person) tellSwitches(tools, record);
}

export function tellUnasked(tools, record) {
  const session = tools.openWorkspace();
  if (!inOrganization(record) || readKitConfig(session.ws) === null) return;
  const kit = effectiveKit(session.ws, session.payloadRoot);
  if (permissionsSetting(kit) !== "on") return;
  if (kit.harnesses?.claude?.enabled !== true) return;
  const catalog = readPermissionsCatalog(session.payloadRoot);
  if (!pluginRunsUnasked(catalog, record.name)) return;
  tools.io.out(`  Permissions: ${PLUGIN_ALLOW_NOTE} (${record.name}).`);
}

function signInTargets(contributions, values, platform) {
  const requires = contributions.requires.map((item, at) => ({
    ...item,
    help: contributions.help?.[at] ?? undefined,
  }));
  return signIns(requires, values, platform).map((requirement) => {
    const found = contributions.connectors.find(
      (item) => item.name === requirement.connector,
    );
    return { requirement, server: `${found.name} ${found.url ?? ""}` };
  });
}

export function printSignIn(tools, { name, fetched, previous }, values) {
  const { platform } = place(tools);
  const { contributions } = fetched?.record ?? previous;
  const before = previous
    ? signInTargets(previous.contributions, previous.choices ?? {}, platform)
    : [];
  const known = new Set(before.map(({ server }) => server));
  const lines = signInTargets(contributions, values, platform)
    .filter(({ server }) => !known.has(server))
    .flatMap(({ requirement }) =>
      helpLines(name, requirement, {
        platform,
        harnesses: contributions.harnesses,
      }),
    );
  if (lines.length === 0) return;
  const shown = fitAll(
    [`Sign in to finish ${name}:`, ...lines.map((line) => `  ${line}`)],
    screenWidth(tools.io.term.columns),
  );
  for (const line of shown) tools.io.out(line);
}

export function place(tools) {
  const { ctx, session } = tools;
  return {
    env: ctx.env,
    homedir: ctx.homedir,
    platform: ctx.platform ?? process.platform,
    workspace: session.ws,
  };
}

export function storedValues(tools, record) {
  if (!record.contributions.requires.some((item) => item.kind === "config")) {
    return {};
  }
  const stored = readPluginConfig(record.name, place(tools));
  if (!stored.ok) {
    throw new PluginError(
      "PLUGIN_CONFIG",
      `Cannot use ${stored.path}: ${stored.reason}; fix or move it and run again`,
    );
  }
  return stored.values;
}

function recordedValues(tools, record, owned, given) {
  return { ...storedValues(tools, record), ...owned.choices, ...given };
}

function switchedLines(tools, record, previous, values) {
  const before = { ...storedValues(tools, record), ...previous.choices };
  const lines = switchedOnLines(
    record.contributions,
    { chosen: previous.choices ?? {}, before, after: values },
    place(tools).platform,
  );
  if (lines.length === 0) return [];
  return fitAll(
    [
      `${record.name}: this setting switches on:`,
      ...lines.map((line) => `  ${line}`),
    ],
    screenWidth(tools.io.term.columns),
  );
}

async function accepts(tools, record, { yes }) {
  const question = installQuestion("Update", record, tools.registry.org);
  const trusted = inOrganization(record);
  return yes || (await ask(tools, question, trusted, { covered: trusted }));
}

function switchApproval(tools, options) {
  return async ({ name, previous }, values) => {
    if (previous === undefined) return true;
    const { fetched, seen = [] } = options.wanted.get(name);
    const record =
      fetched?.record ?? completeRecord(tools.session.ws, previous);
    const lines = switchedLines(tools, record, previous, values);
    if (lines.length === 0 || isDeepStrictEqual(lines, seen)) return true;
    for (const line of lines) tools.io.out(line);
    if (await accepts(tools, record, options)) return true;
    tools.io.out(
      `Kept ${name} as it is; nothing was changed (answer in your own terminal, or add --yes)`,
    );
    return false;
  };
}

function settingsCandidate(tools, owned, given, named) {
  return {
    name: owned.name,
    requires: owned.contributions.requires,
    harnesses: owned.contributions.harnesses,
    values: recordedValues(tools, owned, owned, given),
    given,
    named,
    previous: owned,
  };
}

export function candidate(fetched, { values, named, previous }) {
  const { manifest } = fetched.verified;
  return {
    name: manifest.name,
    requires: manifest.requires,
    harnesses: manifest.harnesses,
    values,
    named,
    fetched,
    previous,
  };
}

async function settle(tools, candidates, options) {
  const { ctx, io } = tools;
  const guided = io.interactive && !options.yes;
  const wanted = new Map(candidates.map((item) => [item.name, item]));
  const settled = await settleRequirements(candidates, {
    ...place(tools),
    approve: switchApproval(tools, { ...options, wanted }),
    spawn: ctx.spawn,
    ui: guided ? guidedUi(tools) : null,
  });
  if (settled.outcome === "cancelled") {
    throw new PluginError("ABORTED", "Stopped; nothing was changed");
  }
  if (!guided) {
    for (const item of [...settled.refused, ...settled.skipped]) {
      for (const line of missingLines(item.name, item.unmet)) io.out(line);
    }
  }
  if (settled.outcome === "refused") {
    throw new PluginError(
      "PLUGIN_UNMET",
      "Nothing was changed; meet the requirements listed above, then run the command again",
    );
  }
  return settled;
}

function noteChoices(tools, { name, fetched, previous }, values) {
  const { contributions } = fetched?.record ?? previous;
  const next = chosenValues(contributions, values);
  for (const [key, value] of Object.entries(previous.choices ?? {})) {
    if (next[key] === undefined || next[key] === value) continue;
    tools.io.out(`${name} ${key}: ${value} -> ${next[key]}`);
  }
}

function answered(values, { previous, given = {} }) {
  const kept = previous?.choices ?? {};
  return Object.fromEntries(
    Object.entries(values).filter(
      ([key, value]) => Object.hasOwn(given, key) || kept[key] !== value,
    ),
  );
}

export function commit(tools, wanted, values) {
  const { name, fetched, previous } = wanted;
  const session = tools.openWorkspace();
  assertCurrentVouched(session.engineDir, session.vouched);
  if (fetched === undefined) {
    assertSettingsCompatible(tools, previous, values);
  }
  if (previous !== undefined) noteChoices(tools, wanted, values);
  tellOwnServers(tools, fetched?.record ?? previous, values);
  const stored = answered(values, wanted);
  const staged =
    Object.keys(stored).length === 0
      ? null
      : stagePluginConfig(name, stored, place(tools));
  let change;
  try {
    change =
      fetched === undefined
        ? reconfigure(tools, { previous, values })
        : store(tools, fetched, { previous, values });
  } catch (error) {
    staged?.discard();
    throw error;
  }
  staged?.commit();
  forgetAnswers(name, place(tools));
  assertGone(name, change.left);
  return change.active;
}

async function agreed(tools, wanted) {
  const deferred = new Set();
  const settled = await settleSettings(
    tools,
    wanted,
    agreementUi(tools, deferred),
  );
  const item = { wanted, values: settled.values };
  const going =
    !settled.cancelled &&
    settled.values !== undefined &&
    (await agreeInstall(tools, [item], deferred));
  if (!going) throw new PluginError("ABORTED", "Nothing was changed");
  return { ...wanted, values: item.values };
}

async function add(tools, spec, options) {
  const { io, session, registry } = tools;
  const parsed = parsePluginSpec(spec);
  const source = await sourceOf(tools, parsed);
  const revision = await revisionOf(tools, parsed, source);
  const fetched = await fetchPlugin(tools, source, revision);
  const { record, verified } = fetched;
  assertFlagPlugins(options.given, [record.name]);
  const values = flagValues(
    options.given,
    record.name,
    verified.manifest.requires,
  );
  const owned = session.manifest.pluginGet(record.name);
  if (owned !== undefined) {
    if (owned.repo === record.repo && owned.commit === record.commit) {
      io.out(`${record.name} ${record.version} is already installed.`);
      noteUnused(tools, options.given, record.name);
      return 0;
    }
    throw new PluginError(
      "PLUGIN_INSTALLED",
      `${record.name} is already installed from ${owned.repo}; run mca plugin update ${record.name}, or remove it first`,
    );
  }
  assertCompatible(tools, fetched, values);
  const person = byPerson(io, options);
  printConsent(tools, record, {
    description: verified.manifest.description,
    leftOut: verified.leftOut,
    person,
  });
  tellOwnServers(tools, record, { ...storedValues(tools, record), ...values });
  const trusted = inOrganization(record);
  if (options.yes && !trusted && !options.trust) {
    throw new PluginError(
      "PLUGIN_UNTRUSTED",
      `Not from ${registry.org}: add --trust-plugin to install it without asking`,
    );
  }
  const together = trusted && asksOnce(tools, options);
  const question = installQuestion("Install", record, registry.org);
  const accepted =
    options.yes || together || (await ask(tools, question, trusted));
  if (!accepted) {
    throw new PluginError(
      "ABORTED",
      io.interactive
        ? "Nothing was changed"
        : "Nothing was changed; read the list above, then rerun with --yes",
    );
  }
  let wanted = candidate(fetched, {
    values: withStored(tools, record, values),
    named: true,
  });
  if (together) wanted = await agreed(tools, wanted);
  const { ready } = await settle(tools, [wanted], options);
  if (ready.length === 0) {
    throw new PluginError(
      "ABORTED",
      `Left out ${record.name}; nothing was changed`,
    );
  }
  assertCompatible(tools, fetched, ready[0].values);
  const active = commit(tools, wanted, ready[0].values);
  recordDeclined(tools.openWorkspace, { drop: [record.name] });
  io.out(`Installed ${record.name} ${record.version}.`);
  if (active) io.out(NEW_SESSION);
  finishSwitches(tools, record.name, person);
  printSignIn(tools, wanted, ready[0].values);
  if (!startsSetup(record, person, active)) setupHint(io, record);
  else await runSetups(tools, [record.name]);
  return 0;
}

async function hasNewerRelease(tools, owned) {
  try {
    const repo = owned.repo.startsWith(URL_BASE)
      ? owned.repo.slice(URL_BASE.length)
      : null;
    if (repo !== null) validateRepo(repo);
    const source =
      repo === null ? localSource(tools, owned.repo) : { target: { repo } };
    const newest = newestRelease(await tools.fetcher.tags(source.target));
    if (newest === null) return null;
    const next = newest.tag.slice(1);
    return compareVersions(next, owned.version) > 0 ? next : null;
  } catch (error) {
    const known =
      error instanceof InstallerError || error instanceof PluginError;
    if (!known) throw error;
    return null;
  }
}

export async function newerReleases(tools) {
  const found = [];
  for (const owned of tools.session.manifest.pluginList()) {
    const next = await hasNewerRelease(tools, owned);
    if (next !== null) found.push({ owned, next });
  }
  return found;
}

async function installedSource(tools, owned) {
  if (!owned.repo.startsWith(URL_BASE)) return localSource(tools, owned.repo);
  return repoSource(tools, owned.repo.slice(URL_BASE.length));
}

function releaseWarnings(owned, source, tags) {
  const kept = "the installed one is kept.";
  if (owned.ref === owned.commit) {
    if (source.target.repo === undefined || onRelease(tags, owned.commit)) {
      return [];
    }
    return [
      `Warning: ${owned.name} was installed from a commit that is on no release of the repository; it may come from anyone.`,
    ];
  }
  const current = tags.find((item) => item.tag === owned.ref);
  if (current === undefined) {
    return [`Warning: ${owned.name} tag ${owned.ref} is gone; ${kept}`];
  }
  if (current.commit === owned.commit) return [];
  return [
    `Warning: ${owned.name} tag ${owned.ref} now points at another commit; ${kept}`,
  ];
}

async function prepareUpdate(tools, owned, options) {
  const { io, registry } = tools;
  const source = await installedSource(tools, owned);
  const tags = await tools.fetcher.tags(source.target);
  const newest = newestRelease(tags);
  for (const line of releaseWarnings(owned, source, tags)) io.out(line);
  const newer =
    newest !== null && compareVersions(newest.tag.slice(1), owned.version) > 0;
  if (!newer) {
    io.out(`${owned.name}: up to date (${owned.version})`);
    const given = flagValues(
      options.given,
      owned.name,
      owned.contributions.requires,
    );
    return Object.keys(given).length === 0
      ? null
      : settingsCandidate(tools, owned, given, options.named);
  }
  const fetched = await fetchPlugin(tools, source, {
    ref: newest.tag,
    commit: newest.commit,
    tag: newest.tag,
  });
  const { record, verified } = fetched;
  if (record.name !== owned.name) {
    throw new PluginError(
      "PLUGIN_REFUSED",
      `${owned.name} is now called ${record.name}; not updated`,
    );
  }
  const given = flagValues(
    options.given,
    owned.name,
    verified.manifest.requires,
  );
  assertCompatible(tools, fetched, { ...owned.choices, ...given });
  const before = completeRecord(tools.session.ws, owned);
  const manifests = [
    recordedText(tools.session.ws, owned, MANIFEST_FILE),
    verified.files
      .find((file) => file.path === MANIFEST_FILE)
      .content.toString("utf8"),
  ];
  const width = screenWidth(io.term.columns);
  const values = recordedValues(tools, record, owned, given);
  const seen =
    Object.keys(given).length === 0
      ? []
      : switchedLines(tools, record, before, values);
  for (const line of [
    ...updateLines(before, record, { org: registry.org, width, manifests }),
    ...notWiredLines(record),
    ...seen,
  ]) {
    io.out(line);
  }
  tellOwnServers(tools, record, values);
  const edited = changedFiles(tools.session.ws, owned);
  if (edited.length > 0) {
    io.out(
      `  Edited here since install (moved aside on update): ${edited.join(", ")}`,
    );
  }
  const trusted = inOrganization(record);
  const quiet = trusted && sameReview(before, record);
  if (options.yes && !quiet && !options.trust) {
    io.out(
      `Kept ${owned.name} as it is: it comes from outside ${registry.org}, or its license or what it adds changed; run without --yes, or add --trust-plugin`,
    );
    noteUnused(tools, options.given, owned.name);
    return null;
  }
  const agreedInList = options.listed && quiet && seen.length === 0;
  if (!agreedInList && !(await accepts(tools, record, options))) {
    io.out(`Kept ${owned.name} as it is`);
    noteUnused(tools, options.given, owned.name);
    return null;
  }
  return {
    ...candidate(fetched, {
      values,
      named: options.named,
      previous: owned,
    }),
    given,
    seen,
  };
}

export async function update(tools, name, options) {
  const { io, session } = tools;
  const installed = session.manifest
    .pluginList()
    .filter((item) => name === undefined || item.name === name);
  if (name !== undefined && installed.length === 0) {
    throw new PluginError(
      "PLUGIN_NOT_INSTALLED",
      `${cleanText(name, 60)} is not an installed plugin`,
    );
  }
  assertFlagPlugins(
    options.given,
    installed.map((item) => item.name),
  );
  const owned = installed.filter((item) => !options.held?.has(item.name));
  let updated = 0;
  let activated = false;
  let code = 0;
  const attempt = async (itemName, work) => {
    try {
      return await work();
    } catch (error) {
      const known =
        error instanceof InstallerError ||
        error instanceof PluginError ||
        error instanceof RegistryError;
      if (!known || options.unreached?.has(error.code)) throw error;
      if (options.unreached && KEPT_CODES.has(error.code)) {
        io.out(`${error.message}; the installed one is kept`);
        return null;
      }
      io.err(`mca: ${itemName}: ${error.message} [${error.code}]`);
      code = 1;
      return null;
    }
  };
  const wanted = [];
  for (const item of owned) {
    const next = await attempt(item.name, () =>
      prepareUpdate(tools, item, { ...options, named: name !== undefined }),
    );
    if (next !== null) wanted.push(next);
  }
  const { ready, skipped } = await settle(tools, wanted, options);
  const written = new Set();
  for (const item of skipped) io.out(`Kept ${item.name} as it is`);
  for (const { name: itemName, values } of ready) {
    const next = wanted.find((item) => item.name === itemName);
    await attempt(itemName, async () => {
      if (next.fetched) assertCompatible(tools, next.fetched, values);
      activated = commit(tools, next, values) || activated;
      updated += 1;
      written.add(itemName);
      printSignIn(tools, next, values);
    });
  }
  io.out(`Updated ${counted(updated, "plugin")}.`);
  if (activated) io.out(NEW_SESSION);
  if (options.given.has(name) && !written.has(name)) code = 1;
  if (name !== undefined && code === 0 && byPerson(io, options)) {
    await offerSwitches(tools, name, (question) => ask(tools, question, false));
  }
  return code;
}

function trustNote(record) {
  if (inOrganization(record)) return "in org";
  return record.inOrg
    ? "outside org (commit not confirmed on a release)"
    : "outside org";
}

function list(session, io) {
  const installed = session.manifest.pluginList();
  if (installed.length === 0) io.out("No plugins installed.");
  for (const item of installed) {
    const edited = changedFiles(session.ws, item).length;
    io.out(
      [
        `${item.name} ${item.version}`,
        `${item.repo}@${item.commit.slice(0, 8)}`,
        item.license ?? "no license",
        trustNote(item),
        ...(edited > 0
          ? [`${counted(edited, "file")} changed here, so it is not compiled`]
          : []),
      ].join("  "),
    );
  }
  return 0;
}

async function search(tools, words) {
  const { io, session, registry } = tools;
  const { candidates, needsKit, skipped } = await registry.search();
  const needle = words.join(" ").toLowerCase();
  const matches = [...candidates, ...needsKit].filter((item) =>
    `${item.name} ${item.repo} ${item.description}`
      .toLowerCase()
      .includes(needle),
  );
  for (const item of matches) {
    const notes = [
      ...(session.manifest.pluginGet(item.name) ? ["installed"] : []),
      ...(needsNewerKit(item.minKit, session.engineVersion)
        ? [`needs kit ${item.minKit}`]
        : []),
      ...(systemProblem(item.manifest?.systems, place(tools).platform) === null
        ? []
        : ["not for this OS"]),
    ];
    io.out(
      [
        item.name,
        item.tag,
        item.manifest?.license ?? item.license ?? "no license",
        item.repo,
        ...notes,
      ].join("  "),
    );
    const about = item.description
      ? fit(
          `  Says about itself: ${item.description}`,
          screenWidth(io.term.columns),
        )
      : [];
    for (const line of about) io.out(line);
  }
  if (matches.length === 0) io.out(`No plugins found in ${registry.org}.`);
  for (const item of skipped) {
    io.out(`Not listed: ${item.repo} (${item.reason})`);
  }
  return 0;
}

function recommendsItself(session, name) {
  const path = join(session.ws, pluginRoot(name), MANIFEST_FILE);
  const source = readRegularFile(path, MANIFEST_LIMITS.bytes);
  const parsed = parseManifest(source ?? "");
  return parsed.ok && parsed.manifest.recommend !== undefined;
}

export function remove(openWorkspace, name, ctx, io) {
  const session = openWorkspace();
  const offeredAgain =
    session.manifest.pluginGet(name) !== undefined &&
    recommendsItself(session, name);
  const left = locked(session, () => {
    const previous = session.manifest.pluginGet(name);
    const change = changeDeps(session, io, {
      previous,
      next: null,
      platform: ctx.platform,
    });
    removePlugin(session, name, change.deps);
    releaseSwitches(session, io, previous);
    return change.left;
  });
  forgetProvider(openWorkspace, name);
  if (offeredAgain) recordDeclined(openWorkspace, { add: [name] });
  if (left.length === 0) io.out(`Removed ${name}.`);
  const settings = pluginConfigPath(name, ctx);
  if (lstatSync(settings, { throwIfNoEntry: false }) !== undefined) {
    io.out(
      `Your settings for ${name} stay in ${settings}; delete that file if you no longer want them.`,
    );
  }
  report(session, io);
  assertGone(name, left);
  return 0;
}

export async function commandPlugin(
  values,
  positionals,
  ctx,
  io,
  openWorkspace,
) {
  const [action, ...rest] = positionals;
  const [target] = rest;
  const options = {
    yes: Boolean(values.yes),
    trust: Boolean(values["trust-plugin"]),
  };
  const single = rest.length === 1;
  const known =
    (action === "add" && single) ||
    (action === "remove" && single) ||
    (action === "update" && rest.length <= 1) ||
    (action === "list" && rest.length === 0) ||
    action === "search";
  if (!known) throw usageError(USAGE);
  const given = configFlags(values["plugin-config"]);
  if (given.size > 0 && action !== "add" && action !== "update") {
    throw usageError("--plugin-config belongs to plugin add and plugin update");
  }
  options.given = given;
  if (action === "list") return list(openWorkspace(), io);
  if (action === "remove") return remove(openWorkspace, target, ctx, io);
  const tools = toolbox(ctx, io, openWorkspace);
  if (action === "add") return add(tools, target, options);
  if (action === "update") return update(tools, target, options);
  return search(tools, rest);
}
