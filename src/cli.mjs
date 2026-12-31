import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir as osHomedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import {
  INIT_STEP_COUNT,
  applyInit,
  openSession,
  setConnector,
  writeLock,
} from "./installer/apply.mjs";
import { InstallerError } from "./installer/confine.mjs";
import { commandArgument } from "./output/shell-word.mjs";
import {
  detectWorkspace,
  evaluateWorkspace,
  parseHarnessOverride,
} from "./installer/detect.mjs";
import {
  checkRows,
  collectBannerInfo,
  runDoctor,
  runStatus,
} from "./installer/doctor.mjs";
import {
  assertCurrentVouched,
  vouchedHashes,
  assertRecordedEngineTrusted,
  assertSafeEngineDir,
  isLocalCheckout,
  listWorkspaces,
  previewRollback,
  previewRotation,
  requireEngine,
  resolveEngineHome,
  snapshotPackage,
  versionId,
} from "./installer/engine.mjs";
import {
  createManifest,
  effectiveKit,
  permissionsSetting,
  readKitConfig,
  readInitLock,
  workspaceEngineHome,
} from "./installer/manifest.mjs";
import {
  ROTATION_PLAN_LINE,
  buildPlan,
  formatPlan,
  summarizeItems,
} from "./installer/plan.mjs";
import { formatSurface, isSealed } from "./installer/surface.mjs";
import { formatChecks } from "../payload/core/lib/doctor/index.mjs";
import {
  claudeAllowPath,
  claudeSettingsRel,
} from "../payload/core/lib/compiler/settings/claude.mjs";
import { PROGRAM_FACTS } from "../payload/core/lib/state/program-consent.mjs";
import { readConnectors } from "../payload/core/lib/compiler/settings/connectors.mjs";
import {
  addSkill,
  PINNED_INTERACTIVE_NOTE,
  createGitFetcher,
  reconcilePrograms,
  detectStacks,
  installAuto,
  listSkills,
  loadCatalog,
  removeSkill,
  retireSuperseded,
  retiredNotice,
  selectAutoInstall,
  updateSkills,
} from "./installer/skills.mjs";
import {
  collectProgramConsent,
  finishLines,
  parseAllowScripts,
  programConsents,
  recordProgramConsent,
  unansweredSkills,
} from "./installer/consent-ask.mjs";
import { agentMarkers, agentNote } from "../payload/core/lib/agent-session.mjs";
import { runScriptsOnly } from "./installer/scripts-only.mjs";
import { chooseStatusLine, statusLineRecord } from "./installer/statusline.mjs";
import {
  removeEngine,
  uninstallWorkspace,
  unregister,
} from "./installer/uninstall.mjs";
import {
  kitLaunchers,
  offerPathCommand,
  pathCommandOff,
  pathCommandStatus,
  pathRows,
  pathHost,
  removePathCommand,
  turnPathOn,
  waitsForNewTerminal,
} from "./installer/path-command.mjs";
import { select } from "./output/select.mjs";
import { INSTALLER_VERBS } from "../payload/core/lib/plugins/runner.mjs";
import {
  commandPlugins,
  offerPlugins,
  commandPluginForms,
  pluginOptions,
  updatePlugins,
} from "./commands/plugins.mjs";
import {
  PERMISSIONS_QUESTION,
  FOLDER_PERMISSIONS_NOTE,
  PERMISSIONS_UNANSWERED_NOTE,
  analyzeWorkspace,
  permissionLines,
  permissionNotes,
  rulesFor,
  setPermissions,
  showPermissions,
} from "./installer/permissions.mjs";
import { runUpdate } from "./installer/update.mjs";
import { commandSettings } from "./commands/settings.mjs";
import { chooseSetup, readyBlock, saveSetup } from "./commands/setup.mjs";
import {
  NO_OFFERS_NOTE,
  offerSkills,
  runSkillScreen,
} from "./installer/skill-picks.mjs";
import { pickList, rawModeAvailable } from "./output/pick-list.mjs";
import { runUpgrade } from "./installer/upgrade.mjs";
import { createProgress } from "./output/progress.mjs";
import { afterTypedAhead } from "./output/type-ahead.mjs";
import { APP_NAMES, renderBanner } from "./output/banner.mjs";
import { counted, wrapped } from "./output/text-width.mjs";
import { createTerminal } from "./output/terminal.mjs";
import { summaryBlock } from "./output/summary.mjs";
import { resolveWorkspace } from "../payload/core/lib/compiler/workspace.mjs";
import { assertKitSafe } from "./installer/kit-safety.mjs";
import {
  defaultEngineDir,
  engineOfCore,
  isRegisteredWorkspace,
  trustedEngineDirs,
} from "../payload/core/lib/workspace-trust.mjs";
import { canonicalPath } from "../payload/core/lib/canonical-path.mjs";
import {
  checkClaudeVersion,
  detectClaudeVersion,
} from "../payload/core/lib/doctor/claude-version.mjs";

const defaultPackageRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

function rerunHint(offer, platform = process.platform) {
  if (!offer) return "";
  const { word, note } = commandArgument(offer, platform);
  return `; run again with --workspace ${word}${note}`;
}

function rotationLines(rotated, id) {
  const lines = [
    `The kit folder held versions this release cannot verify (${rotated.versions.join(", ")}). So the key that signs install records was replaced and the workspace list cleared. Run mca init once in every workspace, this one too.`,
  ];
  if (rotated.workspaces.length > 0) {
    lines.push(`Cleared workspaces: ${rotated.workspaces.join(", ")}`);
  }
  if (id.includes("+")) {
    lines.push(
      "This is a local checkout build. Install local checkouts into their own engine with MCA_ENGINE_HOME=<dir> so each edit does not do this.",
    );
  }
  return lines;
}

const flag = { type: "boolean" };
const text = { type: "string" };
const COMMANDS = {
  init: {
    workspace: text,
    engine: text,
    yes: { ...flag, short: "y" },
    "dry-run": flag,
    copy: flag,
    harness: text,
    "allow-few-repos": flag,
    "no-third-party": flag,
    force: flag,
    "trust-kit-json": flag,
    permissions: text,
    "no-permissions": flag,
    "allow-scripts": text,
    statusline: text,
    path: text,
  },
  upgrade: {
    engine: text,
    workspace: text,
    rollback: flag,
    force: flag,
    yes: { ...flag, short: "y" },
  },
  update: {
    engine: text,
    workspace: text,
    all: flag,
    rollback: flag,
    force: flag,
    yes: { ...flag, short: "y" },
    "allow-scripts": text,
    "scripts-only": flag,
    statusline: text,
  },
  uninstall: {
    workspace: text,
    "remove-engine": flag,
    "engine-dir": text,
    engine: text,
    yes: { ...flag, short: "y" },
    force: flag,
    purge: flag,
  },
  status: { workspace: text, engine: text },
  doctor: { workspace: text, engine: text },
  connectors: { workspace: text, engine: text },
  permissions: { workspace: text, engine: text, antigravity: flag },
  skills: {
    workspace: text,
    engine: text,
    force: flag,
    yes: { ...flag, short: "y" },
  },
  plugin: {
    workspace: text,
    engine: text,
    yes: { ...flag, short: "y" },
    "trust-plugin": flag,
    "plugin-config": { type: "string", multiple: true },
  },
  plugins: { workspace: text, engine: text },
  path: { engine: text },
  settings: { workspace: text, engine: text, repo: text, skill: text },
};

const PLUGIN_PICKS = {
  plugins: text,
  "no-plugins": flag,
  "trust-plugin": flag,
  "plugin-config": { type: "string", multiple: true },
};
for (const name of ["init", "update"]) {
  Object.assign(COMMANDS[name], PLUGIN_PICKS);
}

const USAGE = [
  "Usage: mca <command> [options]",
  "For a screen reader, put MCA_PLAIN=1 before the command: plain numbered rows.",
  "",
  "  init [--workspace <dir>] [--engine <dir>] [--yes] [--dry-run] [--copy]",
  "       [--harness claude,antigravity] [--allow-few-repos] [--no-third-party]",
  "       [--force] [--trust-kit-json] [--permissions on|off | --no-permissions]",
  "       [--allow-scripts <skill,...>] [--statusline on|off]",
  "       [--plugins <a,b> | --no-plugins] [--trust-plugin]",
  "       [--plugin-config <plugin>.<key>=<value>] [--path on|off]",
  "  upgrade [--rollback [--yes]] [--force] [--engine <dir>] [--workspace <dir>]",
  "  update [--all] [--yes] [--force] [--allow-scripts <skill,...>] [--engine <dir>] [--workspace <dir>]",
  "         [--statusline on|off] [--plugins <a,b> | --no-plugins] [--trust-plugin]",
  "         [--plugin-config <plugin>.<key>=<value>]",
  "  update --scripts-only --allow-scripts <skill,...> [--all] [--engine <dir>] [--workspace <dir>]",
  "  uninstall [--yes] [--force] [--purge] [--remove-engine]",
  "            [--engine <dir> | --engine-dir <dir>]",
  "            [--workspace <dir>]",
  "  status | doctor [--workspace <dir>] [--engine <dir>]",
  "  connectors [list | on <name> | off <name>] [--workspace <dir>] [--engine <dir>]",
  "  permissions [show [--antigravity] | on | off] [--workspace <dir>] [--engine <dir>]",
  "  skills list | add [name|owner/repo[/path]] | update [name] | remove <name>",
  "         [--yes] [--force] [--workspace <dir>] [--engine <dir>]",
  "  plugin add <name|owner/repo[@ref]|./path> | remove <name> | update [name]",
  "         | list | search [text] [--yes] [--trust-plugin] [--workspace <dir>] [--engine <dir>]",
  "         [--plugin-config <plugin>.<key>=<value>]  (repeatable; add and update)",
  "         in a terminal, plugin, add, remove or update without a name shows a tick list",
  "  plugin <name> <command> [args...]  (a plugin's own command, inside the workspace)",
  "  plugins [--workspace <dir>] [--engine <dir>]",
  "  path [on | off] [--engine <dir>]  (type mca in any folder)",
  "  settings [<name> [<value>]] [--repo <name>] [--skill <name>] [--workspace <dir>] [--engine <dir>]",
  "  <anything else> is forwarded to the engine's current core",
].join("\n");

function usageError(message) {
  return Object.assign(new Error(message), { usage: true });
}

function parseAnswer(reply, offerAll) {
  const word = reply.trim().toLowerCase();
  if (word === "y" || word === "yes") return true;
  if (offerAll && (word === "a" || word === "all")) return "all";
  return false;
}

const SCREEN_READER_LINE =
  "Screen reader? Press Ctrl-C, then put MCA_PLAIN=1 before the command.";

const SECTIONS = {
  "What setup will do": { part: "1/3" },
  "Setting up": { part: "2/3" },
  Ready: { part: "3/3", tone: "ready" },
};

function createIo(ctx) {
  const rawOut = ctx.stdout ?? ((line) => process.stdout.write(`${line}\n`));
  const rawErr = ctx.stderr ?? ((line) => process.stderr.write(`${line}\n`));
  const terminal =
    ctx.terminal ??
    (ctx.stdout === undefined
      ? { stream: process.stdout, env: ctx.env }
      : { env: ctx.env });
  const streams = ctx.prompt ?? {
    input: process.stdin,
    output: process.stdout,
  };
  const term = createTerminal({
    stream: terminal.stream,
    input: streams.input,
    env: terminal.env,
    platform: terminal.platform,
  });
  const write = terminal.stream
    ? (chunk) => terminal.stream.write(chunk)
    : (chunk) => rawOut(chunk.replace(/\n$/, ""));
  const progress = createProgress({
    term,
    write,
    timers: terminal.timers,
  });
  const emit = (target, text) => {
    for (const line of String(text).split("\n")) {
      progress.around(() => target(term.printable(line)));
    }
  };
  const out = (text) => emit(rawOut, text);
  const err = (text) => emit(rawErr, text);
  const banner = (lines) => {
    for (const line of lines) progress.around(() => rawOut(line));
  };
  const interactive =
    ctx.interactive ??
    (ctx.confirm !== undefined || streams.input.isTTY === true);
  const readReply = (question, hint) =>
    afterTypedAhead(streams.input, ctx.signals, async () => {
      const rl = createInterface(streams);
      try {
        return await rl.question(`${term.printable(question)} ${hint} `);
      } finally {
        rl.close();
      }
    });
  const ask =
    ctx.confirm ??
    (async (question, { offerAll }) => {
      if (!interactive) return false;
      const hint = offerAll ? "[y/N/a]" : "[y/N]";
      return parseAnswer(await readReply(question, hint), offerAll);
    });
  const paused = async (work) => {
    const resume = progress.pause();
    try {
      return await work();
    } finally {
      resume();
    }
  };
  const block = (content) =>
    banner(
      summaryBlock(term, term.columns, {
        ...SECTIONS[content.title],
        ...content,
      }),
    );
  const prompter =
    interactive && ctx.confirm === undefined
      ? {
          list: (rows, options) =>
            paused(() =>
              pickList(rows, {
                ...options,
                ...streams,
                env: ctx.env,
                signals: ctx.signals,
              }),
            ),
          agree: (question) =>
            paused(async () => {
              const reply = await readReply(question, "[Y/n]");
              return reply.trim() === "" || parseAnswer(reply, false);
            }),
        }
      : null;
  const screen = rawModeAvailable({ ...streams, env: ctx.env })
    ? prompter
    : null;
  const markers = agentMarkers(ctx.env);
  const ownTerminal =
    markers.length === 0 &&
    interactive &&
    (ctx.confirm !== undefined ||
      ctx.interactive !== undefined ||
      streams.output.isTTY === true);
  let everything = false;
  const acceptAll = () => {
    everything = ownTerminal;
  };
  const confirm = async (question, { kind, explicit = false } = {}) => {
    const offerAll = kind !== undefined && ownTerminal && !explicit;
    if (offerAll && everything) {
      out(`${question} yes (all)`);
      return true;
    }
    const resume = progress.pause();
    try {
      const answer = await ask(question, { offerAll });
      if (answer === "all" && offerAll) acceptAll();
      return answer === true || (answer === "all" && offerAll);
    } finally {
      resume();
    }
  };
  let dressed = false;
  const dress = () => {
    dressed = ownTerminal && term.tty;
    progress.style({ append: dressed });
  };
  return {
    out,
    err,
    dress,
    dressed: () => dressed,
    banner,
    block,
    confirm,
    acceptAll,
    acceptedAll: () => everything,
    interactive,
    ownTerminal,
    markers,
    term,
    progress,
    screen,
    prompter,
  };
}

function engineFor({ opts, env, homedir, cwd, ws }) {
  const explicit = Boolean(opts.engine) || Boolean(env.MCA_ENGINE_HOME);
  if (explicit) {
    return {
      ...resolveEngineHome({ engine: opts.engine, env, homedir, cwd }),
      explicit,
    };
  }
  const recorded = ws ? workspaceEngineHome(ws, readKitConfig(ws)) : null;
  if (recorded) {
    assertRecordedEngineTrusted({ path: recorded, homedir });
    return { path: recorded, source: "kit.json", explicit };
  }
  return { ...resolveEngineHome({ env, homedir, cwd }), explicit };
}

function findWorkspace(opts, cwd) {
  try {
    return canonicalPath(resolveWorkspace({ workspace: opts.workspace, cwd }));
  } catch (error) {
    throw new InstallerError("NOT_A_WORKSPACE", error.message);
  }
}

function printReport(io, report, heading = "Changed") {
  if (report.changes.length === 0) {
    io.out("No file changes.");
  } else {
    io.out(`${heading}:`);
    for (const line of summarizeItems(report.changes)) io.out(line);
  }
  for (const item of report.skipped)
    io.out(`Skipped ${item.path}: ${item.reason}`);
  for (const item of report.conflicts) {
    io.out(
      item.newPath
        ? `Conflict ${item.path}: edited locally; new version at ${item.newPath}`
        : `Conflict ${item.path}: edited locally and no longer shipped; kept`,
    );
  }
  for (const note of report.notices) io.out(`Note: ${note}`);
  printSnippets(io, report);
}

function copyNeedsEngineEnv(plan, engine, homedir) {
  const usesCopy = plan.items.some(
    (item) => item.action === "copy" || item.detail === "copy",
  );
  return usesCopy && resolve(engine.path) !== defaultEngineDir(homedir);
}

function permissionsFlag(opts) {
  const named = opts.permissions;
  if (named !== undefined && named !== "on" && named !== "off") {
    throw usageError("--permissions takes on or off");
  }
  if (!opts["no-permissions"]) return named ?? null;
  if (named === "on") {
    throw usageError("--permissions on and --no-permissions disagree");
  }
  return "off";
}

function statuslineFlag(opts) {
  const named = opts.statusline;
  if (named !== undefined && named !== "on" && named !== "off") {
    throw usageError("--statusline takes on or off");
  }
  return named ?? null;
}

async function resolvePermissions({ opts, flagged, ws, analysis, io }) {
  if (flagged !== null) return { state: flagged, store: flagged, detail: true };
  const current = permissionsSetting(readKitConfig(ws) ?? {});
  if (current === "on" && !io.interactive) {
    const dry = Boolean(opts["dry-run"]);
    if (!dry) io.out(FOLDER_PERMISSIONS_NOTE);
    return { state: "pending", store: null, detail: true, drop: !dry };
  }
  if (current !== null) return { state: current, store: null, detail: true };
  if (opts.yes && io.interactive && io.markers.length === 0) {
    return { state: "on", store: "on", detail: true };
  }
  const agent = io.markers.length > 0;
  if ((opts.yes || agent) && !opts["dry-run"]) {
    io.out(PERMISSIONS_UNANSWERED_NOTE);
  }
  if (opts["dry-run"] || !io.interactive || agent) {
    return { state: "pending", store: null, detail: true };
  }
  for (const line of permissionLines(analysis, "pending")) io.out(line);
  const allowed = await io.confirm(PERMISSIONS_QUESTION, {
    kind: "permissions",
  });
  const state = allowed ? "on" : "off";
  return { state, store: state, detail: false };
}

function needsPerson(flag, io) {
  const why =
    io.markers.length > 0
      ? agentNote(io.markers).replace("This session", "this session")
      : "run it in your own terminal";
  return usageError(`${flag} needs a person at the keyboard: ${why}`);
}

function allowScriptsFlag(opts, io) {
  const allow = parseAllowScripts(opts["allow-scripts"]);
  if (allow.length > 0 && !io.ownTerminal) {
    throw needsPerson("--allow-scripts", io);
  }
  return allow;
}

function assertOwnerTrusts(opts, io) {
  if (opts["trust-plugin"] && !io.ownTerminal) {
    throw needsPerson("--trust-plugin", io);
  }
}

function pathFlag(opts, io) {
  const named = opts.path;
  if (named !== undefined && named !== "on" && named !== "off") {
    throw usageError("--path takes on or off");
  }
  if (named === "on" && io.markers.length > 0) {
    throw needsPerson("--path on", io);
  }
  return named ?? null;
}

function pathTools(ctx, io) {
  const canAsk = io.ownTerminal && io.prompter !== null;
  return {
    host: pathHost({
      env: ctx.env,
      homedir: ctx.homedir,
      platform: ctx.platform,
      registry: ctx.pathRegistry,
    }),
    print: io.out,
    choose: canAsk
      ? (question) =>
          select(question, {
            ...ctx.prompt,
            env: ctx.env,
            platform: ctx.platform,
            signals: ctx.signals,
          })
      : null,
  };
}

function pathBox(io, lines) {
  const rows = pathRows(lines);
  if (rows === null) for (const line of lines) io.out(line);
  else io.block({ title: "The mca command", rows });
}

async function finishPath(ctx, io, { flag, yes, engine, boxed }) {
  const { host, print, choose } = pathTools(ctx, io);
  const report = boxed ? (lines) => pathBox(io, lines) : undefined;
  if (flag === "off") {
    for (const line of pathCommandOff(host)) print(line);
    return;
  }
  if (flag === "on") {
    await turnPathOn(host, { engine, choose, print, report });
    return;
  }
  if (choose !== null && !yes) {
    await offerPathCommand(host, { engine, choose, print, report });
    return;
  }
  const unasked = io.markers.length > 0 || (yes && io.prompter !== null);
  if (unasked && kitLaunchers(host, engine).length === 0) {
    const shim = join(engine, "current", "bin", "mca.mjs");
    print(
      `To type mca in any folder, run in your own terminal: node "${shim}" path on`,
    );
  }
}

async function commandPath(opts, positionals, ctx, io) {
  const [action] = positionals;
  if (positionals.length > 1 || ![undefined, "on", "off"].includes(action)) {
    throw usageError("Usage: mca path [on | off]");
  }
  if (action === "on" && io.markers.length > 0) {
    throw needsPerson("mca path on", io);
  }
  const { host, print, choose } = pathTools(ctx, io);
  if (action !== "on") {
    const lines =
      action === "off" ? pathCommandOff(host) : pathCommandStatus(host);
    for (const line of lines) print(line);
    return 0;
  }
  const { env, homedir, cwd } = ctx;
  const packageRoot = ctx.packageRoot ?? defaultPackageRoot;
  const own =
    opts.engine || env.MCA_ENGINE_HOME
      ? null
      : engineOfCore(join(packageRoot, "payload", "core"));
  const found =
    own ??
    engineFor({
      opts,
      env,
      homedir,
      cwd,
      ws: optionalWorkspace(opts, cwd),
    }).path;
  const engine = requireEngine({ engineHome: found, homedir });
  return (await turnPathOn(host, { engine, choose, print })) ? 0 : 1;
}

async function commandInit(opts, ctx, io) {
  const { env, homedir, cwd } = ctx;
  const flagged = permissionsFlag(opts);
  const statusFlag = statuslineFlag(opts);
  const pathChoice = pathFlag(opts, io);
  const allowScripts = allowScriptsFlag(opts, io);
  const plugins = pluginOptions(opts);
  if (flagged === "on" && io.markers.length > 0) {
    throw needsPerson("--permissions on", io);
  }
  if (flagged === "on" && !io.interactive) {
    throw usageError(
      "--permissions on needs a person at the keyboard: run it in your own terminal",
    );
  }
  const packageRoot = ctx.packageRoot ?? defaultPackageRoot;
  const guided =
    io.prompter !== null && io.ownTerminal && !opts.yes && !opts["dry-run"];
  const agreeToParent = guided ? io.prompter.agree : io.confirm;
  let target = resolve(cwd, opts.workspace ?? ".");
  if (!existsSync(target) || !statSync(target).isDirectory()) {
    throw new InstallerError("WORKSPACE_MISSING", `Not a directory: ${target}`);
  }
  const pathOptions = ctx.pathOptions ?? {};
  let detection = detectWorkspace(target, pathOptions);
  if (detection.status === "in-repo") {
    for (const warning of detection.warnings) io.err(warning);
    const offer = detection.offerParent;
    const accepted =
      !opts.yes &&
      offer !== null &&
      (await agreeToParent(`Install in ${offer} instead?`));
    if (!accepted) {
      throw new InstallerError(
        "WORKSPACE_IN_REPO",
        `This folder is inside the git repo ${detection.gitRoot}, so nothing was installed${rerunHint(offer, ctx.platform)}`,
      );
    }
    target = offer;
    detection = detectWorkspace(target, pathOptions);
  }
  const decision = evaluateWorkspace(detection, {
    yes: Boolean(opts.yes),
    allowFewRepos: Boolean(opts["allow-few-repos"]),
  });
  if (!decision.proceed && !guided) {
    for (const warning of detection.warnings) io.err(warning);
    const confirmed =
      !opts.yes &&
      (await io.confirm(
        "Continue anyway and treat this folder as a workspace?",
      ));
    if (!confirmed) {
      throw new InstallerError(
        "WORKSPACE_FEW_REPOS",
        "This folder does not look like a workspace (a folder that holds your repos), so nothing was changed. To install here anyway, add --yes --allow-few-repos",
      );
    }
  }
  const ws = detection.dir;
  assertKitSafe(ws);
  const harnessOverride = opts.harness
    ? parseHarnessOverride(opts.harness)
    : undefined;
  const engine = engineFor({ opts, env, homedir, cwd, ws });
  assertSafeEngineDir(engine.path, { homedir, workspace: ws });
  const snapshot = snapshotPackage(packageRoot);
  const id = versionId(snapshot, { local: isLocalCheckout(packageRoot) });
  const payloadRoot = join(packageRoot, "payload");
  let entries = [];
  const owned = opts["no-third-party"]
    ? []
    : createManifest(readInitLock(ws, engine.path))
        .thirdPartyList()
        .filter((item) => item.program === "withheld")
        .map((item) => item.name);
  const kit =
    !opts["no-third-party"] || io.term.tty
      ? effectiveKit(ws, payloadRoot, { harnessOverride })
      : null;
  if (!opts["no-third-party"]) {
    entries = selectAutoInstall({
      catalog: loadCatalog(payloadRoot, kit, { trusted: true }),
      stacks: detectStacks(ws, detection.repos),
      kit,
      manifest: createManifest(readInitLock(ws, engine.path)),
    });
  }
  if (io.dressed() && !io.term.plain) sayScreenReader(io);
  if (io.term.tty) {
    showBanner(
      io,
      collectBannerInfo({
        workspace: ws,
        payloadRoot,
        kit,
        version: id,
        enginePath: engine.path,
        homedir,
        thirdParty: entries.length,
      }),
    );
  }
  const analysis = analyzeWorkspace({
    workspace: ws,
    payloadRoot,
    platform: ctx.platform,
    plugins: createManifest(readInitLock(ws, engine.path)).pluginList(),
  });
  const claudeVersion = detectClaudeVersion(pathOptions);
  const statusLine = {
    flag: statusFlag,
    enabled:
      effectiveKit(ws, payloadRoot, { harnessOverride }).harnesses?.claude
        ?.enabled === true,
    record: statusLineRecord(createManifest(readInitLock(ws, engine.path))),
    workspace: ws,
    engine: engine.path,
    env,
    homedir,
    platform: ctx.platform,
    managedDirs: pathOptions.managedDirs,
  };
  const planFor = (permissions, statusline) => {
    const plan = buildPlan({
      workspace: ws,
      detection,
      engine,
      versionId: id,
      packageRoot,
      options: { copy: opts.copy, force: Boolean(opts.force) },
      thirdParty: entries,
      harnessOverride,
      permissions,
      claudeVersion,
    });
    const lines = formatPlan(plan);
    if (statusline === "on") {
      lines.push("Status line: .claude/settings.json gets a statusLine entry.");
    }
    return { plan, lines };
  };
  let detailed = false;
  const chosen = guided
    ? await chooseSetup(ctx, io, {
        ws,
        engine: engine.path,
        payloadRoot,
        kit: kit ?? effectiveKit(ws, payloadRoot, { harnessOverride }),
        version: id,
        detection,
        analysis,
        flagged,
        statusLine,
        entries,
        owned,
        allowScripts,
        plugins,
        notes: [
          ...(decision.proceed ? [] : detection.warnings),
          ...(decision.proceed
            ? []
            : ["This folder will be treated as a workspace."]),
        ],
        permissionLines: () => permissionLines(analysis, "pending"),
        plan: (permissions, statusline) => {
          detailed = true;
          return planFor({ analysis, ...permissions, detail: true }, statusline)
            .lines;
        },
      })
    : undefined;
  if (chosen === null) {
    throw new InstallerError("ABORTED", "Nothing was changed");
  }
  const permissions = {
    analysis,
    ...(chosen?.permissions ??
      (await resolvePermissions({ opts, flagged, ws, analysis, io }))),
  };
  const statusline = chosen
    ? chosen.statusline
    : await chooseStatusLine({
        ...statusLine,
        yes: Boolean(opts.yes),
        interactive: io.interactive,
        dryRun: Boolean(opts["dry-run"]),
        note: !opts["dry-run"],
        ask: (question) => io.confirm(question, { kind: "statusline" }),
        print: io.out,
      });
  if (chosen) entries = chosen.entries;
  const { plan, lines } = planFor(permissions, statusline);
  if (!chosen) for (const line of lines) io.out(line);
  if (copyNeedsEngineEnv(plan, engine, homedir)) {
    io.out(
      "Warning: with copies and a custom kit folder, only the guard runs. Set MCA_ENGINE_HOME where your agent app starts to run every check.",
    );
  }
  if (opts["dry-run"]) {
    io.out("Dry run: nothing was written.");
    return 0;
  }
  const needsTrust = plan.surface.needsTrust && !opts["trust-kit-json"];
  if (opts.yes && needsTrust) {
    throw new InstallerError(
      "KIT_JSON_UNTRUSTED",
      "this folder brings settings or files the kit has not reviewed with you (marked above); the owner must read the plan and the listed settings first, then rerun with --yes --trust-kit-json",
    );
  }
  if (!opts.yes && !chosen && !(await io.confirm("Apply this plan?"))) {
    throw new InstallerError("ABORTED", "Nothing was changed");
  }
  if (chosen && plan.engine.unvouched.length > 0) {
    await confirmLockKey(io, plan);
  }
  const unreviewed = chosen
    ? plan.surface.items.length > 0 && !opts["trust-kit-json"]
    : needsTrust;
  if (!opts.yes && unreviewed) {
    if (chosen) {
      for (const line of formatSurface(plan.surface)) io.out(line);
    }
    const accepted = await io.confirm("Use these settings from this folder?");
    if (!accepted) {
      throw new InstallerError(
        "ABORTED",
        "Nothing was changed; review the marked items, or rerun with --trust-kit-json",
      );
    }
  }
  const fetcher = ctx.fetcher ?? createGitFetcher();
  const asked = [
    ...entries,
    ...owned.map((name) => ({ name, program: [name] })),
  ];
  const short = Boolean(chosen) && !detailed && io.dressed();
  const consentAnswers = await collectProgramConsent(ws, asked, {
    allow: allowScripts,
    yes: Boolean(opts.yes),
    ownTerminal: io.ownTerminal,
    ask: chosen
      ? async (_, { skills }) =>
          skills.every((name) => chosen.helpers.includes(name))
      : io.confirm,
    print: short ? withoutFacts(io.out) : io.out,
    engineDirs: [engine.path],
    platform: ctx.platform,
  });
  const said = [];
  const sayConsent = short ? (line) => said.push(line) : io.out;
  io.progress.style({ transient: short });
  io.progress.plan(INIT_STEP_COUNT);
  const { session, installed } = await applyInit({
    workspace: ws,
    engine,
    packageRoot,
    homedir,
    now: ctx.now,
    options: {
      copy: opts.copy,
      force: Boolean(opts.force),
      allowRules: rulesFor(analysis, permissions.state),
      permissions: permissions.store,
      dropPermissions: permissions.drop === true,
      claudeVersion,
      statusline,
      env,
      platform: ctx.platform,
      finishLine: !io.ownTerminal,
    },
    harnessOverride,
    engineExplicit: engine.explicit,
    inputs: plan.surface.inputs,
    steps: io.progress,
    installSkills:
      entries.length + consentAnswers.size > 0
        ? async (s, steps) => {
            for (const [skill, answer] of consentAnswers) {
              recordProgramConsent(s.ws, skill, answer, {
                print: sayConsent,
                engineDirs: [s.engineDir],
                platform: ctx.platform,
              });
            }
            await installAuto(s, entries, fetcher, steps);
            const catalog = loadCatalog(s.payloadRoot, kit, { trusted: true });
            await reconcilePrograms(s, {
              names: owned.filter((name) => consentAnswers.has(name)),
              catalog,
              fetcher,
            });
            retireSuperseded(s, { catalog, print: io.out });
          }
        : undefined,
  });
  if (installed.rotated !== null) {
    for (const line of rotationLines(installed.rotated, installed.id)) {
      io.out(line);
    }
  }
  const engineNote = installed.reused
    ? installed.previous === installed.id
      ? `reused version ${installed.id}`
      : `switched to version ${installed.id}`
    : `installed version ${installed.id}`;
  if (!short) {
    io.out(`Engine ${installed.engine}: ${engineNote}`);
    printReport(io, session.report);
  }
  if (!short && permissions.state === "on") {
    const applied = effectiveKit(session.ws, session.payloadRoot);
    for (const line of permissionNotes(applied, analysis)) io.out(line);
  }
  const opener = workspaceOpener(ctx, ws, installed.engine);
  const helpers = helperAnswers(consentAnswers, said);
  const problems = [...helpers.problems];
  const sayProblem = short ? (line) => problems.push(line) : io.out;
  if (chosen) keepSetup(sayProblem, opener, chosen);
  if (short) {
    printSnippets(io, session.report);
    printProblems(io, session.report, problems);
    Object.assign(io, { held: new Map(), notes: [], left: [], next: [] });
  }
  const pluginCode = await offerPlugins(ctx, io, opener, {
    ...plugins,
    mode: "init",
    shown: chosen?.shown,
  }).catch((error) => {
    if (short) printStopped(io, session, installed.engine);
    throw error;
  });
  const warnings = oldClaudeWarnings(session, pathOptions);
  if (short) {
    printSetUp(io, session, {
      installed,
      permissions,
      statusline,
      helpers,
      warnings,
    });
  } else {
    for (const message of warnings) io.out(`Warning: ${message}`);
    noteAntigravityModels(io, session);
  }
  if (!chosen) {
    const onPath =
      pathChoice === "on" ||
      kitLaunchers(pathTools(ctx, io).host, installed.engine).length > 0;
    io.out(runHint(installed.engine, onPath));
  }
  if (!io.ownTerminal && !opts["no-third-party"]) {
    const skills = unansweredSkills(
      session.ws,
      session.manifest
        .thirdPartyList()
        .filter((item) => item.program === "withheld")
        .map((item) => item.name),
      { engineDirs: [session.engineDir] },
    );
    printFinish(io, ctx, { workspace: ws, engine: installed.engine, skills });
  }
  await finishPath(ctx, io, {
    flag: pathChoice,
    yes: Boolean(opts.yes),
    engine: installed.engine,
    boxed: Boolean(chosen),
  });
  if (chosen) printReady(ctx, io, session, installed.engine);
  return session.report.attention ? 1 : pluginCode;
}

const HARNESS_NOTES = {
  claude:
    "Claude Code uses the allow rules after you accept its folder trust prompt",
  antigravity:
    "Antigravity keeps its own allow rules; see mca permissions show --antigravity",
};

const done = (label, ...values) => ({ mark: "done", label, values });
const noted = (value) => ({ mark: "note", label: "Note", values: [value] });
const warned = (label, value) => ({ mark: "warn", label, values: [value] });

const HELPER_FACTS = new Set(Object.values(PROGRAM_FACTS));

const withoutFacts = (print) => (line) => {
  if (!HELPER_FACTS.has(line)) print(line);
};

function helperAnswers(answers, said) {
  const expected = new Map(
    [...answers].map(([skill, { answer }]) => [
      `${skill}: helper scripts ${answer}`,
      { skill, answer },
    ]),
  );
  const answered = (wanted) =>
    said
      .map((line) => expected.get(line))
      .filter((item) => item?.answer === wanted)
      .map((item) => item.skill);
  return {
    on: answered("allowed"),
    off: answered("refused"),
    problems: said.filter((line) => !expected.has(line)),
  };
}

function helperRows({ on, off }) {
  const later = "turn them on later: mca settings helpers";
  return [
    ...(on.length > 0 ? [done("Helper scripts", `on: ${on.join(", ")}`)] : []),
    ...(off.length > 0
      ? [warned("Left out", `helper scripts of ${off.join(", ")}; ${later}`)]
      : []),
  ];
}

function newNotes(io, report) {
  const shown = new Set(reportNotes(report));
  return [...new Set(io.notes)].filter((line) => !shown.has(line));
}

function printProblems(io, report, problems) {
  const lines = [...reportNotes(report), ...problems];
  if (lines.length > 0) {
    const rows = lines.map((line) => warned("Note", line));
    io.block({ title: "Check these", rows });
  }
}

function printSnippets(io, report) {
  for (const item of report.snippets) {
    io.out(`Add this to ${item.path} by hand:`);
    io.out(item.text.trimEnd());
  }
}

function reportNotes({ skipped, conflicts, notices }) {
  return [
    ...skipped.map((item) => `Skipped ${item.path}: ${item.reason}`),
    ...conflicts.map((item) =>
      item.newPath
        ? `${item.path} was edited here; the new version is ${item.newPath}`
        : `${item.path} was edited here and is no longer shipped; kept`,
    ),
    ...notices,
  ];
}

function printSetUp(io, session, facts) {
  const { installed, permissions, statusline, helpers, warnings } = facts;
  const { ws, payloadRoot, manifest } = session;
  const kit = effectiveKit(ws, payloadRoot);
  const info = collectBannerInfo({
    workspace: ws,
    payloadRoot,
    kit,
    version: installed.id,
    enginePath: installed.engine,
    thirdParty: manifest.thirdPartyList().length,
  });
  const allowing = permissions.state === "on";
  const held = manifest.get(claudeSettingsRel)?.items?.[claudeAllowPath];
  const allowed = allowing ? (held?.length ?? 0) : 0;
  const written = { claude: allowed > 0, antigravity: allowing };
  const harnessNotes = Object.keys(HARNESS_NOTES)
    .filter((id) => written[id] && kit.harnesses?.[id]?.enabled === true)
    .map((id) => HARNESS_NOTES[id]);
  const statusLineHeld = statusLineRecord(manifest)?.startsWith("node ");
  const extra = info.extra > 0 ? ` and ${info.extra} extra` : "";
  io.block({
    title: "Setting up",
    rows: [
      done("Version", installed.id),
      done("Team", `${info.roles} roles, ${info.skills} kit skills${extra}`),
      ...(allowed > 0
        ? [
            done(
              "Permissions",
              `${counted(allowed, "command")} allowed in Claude Code`,
            ),
          ]
        : []),
      ...(statusline === "on" && statusLineHeld
        ? [done("Status line", "on")]
        : []),
      ...helperRows(helpers),
      ...pluginRows(io, ws, installed.engine),
      ...[...newNotes(io, session.report), ...harnessNotes, ...warnings].map(
        noted,
      ),
    ],
  });
}

function pluginRows(io, ws, engine) {
  return [
    ...createManifest(readInitLock(ws, engine))
      .pluginList()
      .map(({ name, version }) =>
        done(name, `installed ${version}`, ...(io.held.get(name) ?? [])),
      ),
    ...io.left.map((line) => warned("Left out", line)),
  ];
}

function printStopped(io, session, engine) {
  const rows = [
    ...pluginRows(io, session.ws, engine),
    ...newNotes(io, session.report).map(noted),
  ];
  if (rows.length > 0) io.block({ title: "Plugins so far", rows });
  io.out("The kit is set up. Add plugins later: mca plugin");
}

function sayScreenReader(io) {
  const room = io.term.columns - 1;
  for (const line of wrapped(SCREEN_READER_LINE, room)) io.out(line);
}

function showBanner(io, info) {
  if (!io.dressed()) return io.banner(renderBanner(io.term, info));
  io.banner(renderBanner(io.term, { ...info, models: [] }, { fit: true }));
}

function printReady(ctx, io, session, engine) {
  const kit = effectiveKit(session.ws, session.payloadRoot);
  const { host } = pathTools(ctx, io);
  const { hint, ...block } = readyBlock({
    workspace: basename(session.ws),
    engine,
    harnesses: Object.keys(APP_NAMES)
      .filter((id) => kit.harnesses?.[id]?.enabled === true)
      .map((id) => APP_NAMES[id]),
    onPath: kitLaunchers(host, engine).length > 0,
    later: waitsForNewTerminal(host),
    todo: io.next ?? [],
  });
  io.block(block);
  if (hint !== null) {
    io.out("");
    io.out(hint);
  }
}

function keepSetup(print, open, chosen) {
  try {
    saveSetup(open, chosen);
  } catch (error) {
    if (!(error instanceof InstallerError)) throw error;
    print(`Note: ${error.message}; change it later with mca settings`);
  }
}

async function confirmLockKey(io, plan) {
  io.out(
    `Versions this release cannot verify: ${plan.engine.unvouched.join(", ")} (moved from versions/ to quarantine/)`,
  );
  io.out(ROTATION_PLAN_LINE);
  if (!(await io.confirm("Replace that key now?"))) {
    throw new InstallerError("ABORTED", "Nothing was changed");
  }
}

function workspaceOpener(ctx, workspace, engineHome) {
  return () =>
    openSession({
      workspace,
      engineHome,
      homedir: ctx.homedir,
      now: ctx.now,
      options: { claudeVersion: detectClaudeVersion(ctx.pathOptions) },
    });
}

function runHint(enginePath, onPath) {
  const shim = join(enginePath, "current", "bin", "mca.mjs");
  const typed = `Where you read "mca <command>", type: node "${shim}" <command>`;
  return onPath ? typed : `mca is not on your PATH. ${typed}`;
}

function printFinish(io, ctx, { workspace, engine, skills, all = false }) {
  const lines = finishLines({
    workspace,
    skills: [...skills].sort(),
    shim: join(engine, "current", "bin", "mca.mjs"),
    all,
    engine: resolve(engine) === defaultEngineDir(ctx.homedir) ? null : engine,
    platform: ctx.platform,
    markers: io.markers,
  });
  for (const line of lines) io.out(line);
}

function oldClaudeWarnings(session, pathOptions) {
  const kit = effectiveKit(session.ws, session.payloadRoot);
  if (kit.harnesses?.claude?.enabled !== true) return [];
  const warnings = [];
  checkClaudeVersion((_id, status, message) => {
    if (status === "warn") warnings.push(message);
  }, detectClaudeVersion(pathOptions));
  return warnings;
}

function noteAntigravityModels(io, session) {
  const kit = effectiveKit(session.ws, session.payloadRoot);
  if (kit.harnesses?.antigravity?.enabled !== true) return;
  io.out(
    "Antigravity: run the lead on Gemini 4 Neon; roles on inherit follow it.",
  );
  io.out(
    "For planner or security-auditor on another model, open it as its own session: agy --agent planner --model <id from agy models>.",
  );
}

function optionalWorkspace(opts, cwd) {
  try {
    return findWorkspace(opts, cwd);
  } catch (error) {
    if (opts.workspace) throw error;
    return null;
  }
}

async function confirmRotation(opts, io, { engine, homedir, packageRoot }) {
  const preview = previewRotation({
    engineHome: engine.path,
    homedir,
    packageRoot,
  });
  if (preview === null) return;
  io.out(
    `Versions this release cannot verify: ${preview.versions.join(", ")} (moved from versions/ to quarantine/)`,
  );
  io.out(ROTATION_PLAN_LINE);
  if (preview.workspaces.length > 0) {
    io.out(
      `Workspaces that will need mca init: ${preview.workspaces.join(", ")}`,
    );
  }
  if (!opts.yes && !(await io.confirm("Replace that key now?"))) {
    throw new InstallerError(
      "ABORTED",
      "Nothing was changed; rerun with --yes to confirm",
    );
  }
}

function engineLine(result, rollback) {
  if (rollback) return `Rolled back ${result.from} -> ${result.to}`;
  if (result.upToDate) return `Engine is already on ${result.to}.`;
  return `Engine ${result.from ?? "none"} -> ${result.to}`;
}

function printUpgrade(io, result, { rollback }) {
  if (result.rotated !== null) {
    for (const line of rotationLines(result.rotated, result.to)) io.out(line);
  }
  const dressed = io.dressed();
  if (dressed) printUpgradeBlock(io, result, { rollback });
  else io.out(engineLine(result, rollback));
  if (result.upToDate && result.fromEngineCopy) {
    io.out(
      "Nothing newer in this copy. To pull a newer release run: npx -y github:<owner>/<repo>#<tag> upgrade",
    );
  }
  for (const item of result.workspaces) {
    if (item.status !== "synced") {
      if (dressed) continue;
      io.out(`Workspace ${item.path}: ${item.status} (${item.reason})`);
      for (const line of item.notices ?? []) io.out(`Note: ${line}`);
      continue;
    }
    const named = `Workspace ${item.path}:`;
    io.out(dressed ? `\n${named}` : `${named} synced`);
    printReport(io, item.report);
  }
  if (rollback && result.workspaces.some((item) => item.status === "error")) {
    io.out(
      "To finish the rollback: fix the reason above, run mca upgrade with the newer release, then mca upgrade --rollback again.",
    );
  }
}

function workspaceRows(item) {
  const synced = item.status === "synced";
  const state = synced ? "synced" : `${item.status} (${item.reason})`;
  const held = synced
    ? item.report.skipped.length + item.report.conflicts.length
    : 0;
  const mark =
    held > 0
      ? "warn"
      : ({ synced: "done", error: "fail" }[item.status] ?? "warn");
  return [
    { mark, label: "Workspace", values: [item.path, state] },
    ...(synced ? [] : (item.notices ?? []).map(noted)),
  ];
}

function printUpgradeBlock(io, result, { rollback }) {
  const rows = result.workspaces.flatMap(workspaceRows);
  const engine =
    !rollback && result.upToDate
      ? `already on ${result.to}`
      : `${result.from ?? "none"} -> ${result.to}`;
  io.block({
    title: rollback ? "Rolled back" : "Engine update",
    rows: [done("Engine", engine), ...rows],
  });
}

async function commandUpgrade(opts, ctx, io) {
  const { env, homedir, cwd } = ctx;
  const packageRoot = ctx.packageRoot ?? defaultPackageRoot;
  const ws = optionalWorkspace(opts, cwd);
  const engine = engineFor({ opts, env, homedir, cwd, ws });
  let expect;
  if (opts.rollback) {
    const target = previewRollback({
      engineHome: engine.path,
      homedir,
      packageRoot,
    });
    expect = target.to;
    io.out(`Roll back ${target.from} -> ${target.to}`);
    const agree =
      io.prompter !== null && io.ownTerminal ? io.prompter.agree : io.confirm;
    if (!opts.yes && !(await agree(`Switch the engine to ${expect}?`))) {
      throw new InstallerError(
        "ABORTED",
        "Nothing was changed; rerun with --yes to confirm",
      );
    }
  } else {
    await confirmRotation(opts, io, { engine, homedir, packageRoot });
  }
  io.progress.plan(1);
  const result = await runUpgrade({
    env: ctx.env,
    engineHome: engine.path,
    packageRoot,
    homedir,
    now: ctx.now,
    rollback: Boolean(opts.rollback),
    expect,
    steps: io.progress,
    claudeVersion: detectClaudeVersion(ctx.pathOptions),
    force: Boolean(opts.force),
  });
  printUpgrade(io, result, { rollback: Boolean(opts.rollback) });
  return result.workspaces.some((w) => w.status === "error") ? 1 : 0;
}

async function commandUpdate(opts, ctx, io) {
  if (opts.rollback) {
    throw usageError(
      "mca update has no --rollback; use mca upgrade --rollback",
    );
  }
  const allowScripts = allowScriptsFlag(opts, io);
  if (opts["scripts-only"]) {
    return commandScripts(opts, ctx, io, allowScripts);
  }
  const statusline = statuslineFlag(opts);
  const plugins = pluginOptions(opts);
  let pluginCode = 0;
  const { env, homedir, cwd } = ctx;
  const packageRoot = ctx.packageRoot ?? defaultPackageRoot;
  const ws = optionalWorkspace(opts, cwd);
  const engine = engineFor({ opts, env, homedir, cwd, ws });
  await confirmRotation(opts, io, { engine, homedir, packageRoot });
  io.progress.plan(1);
  const result = await runUpdate({
    engineHome: engine.path,
    packageRoot,
    homedir,
    now: ctx.now,
    steps: io.progress,
    workspace: ws,
    all: Boolean(opts.all),
    yes: Boolean(opts.yes),
    force: Boolean(opts.force),
    platform: ctx.platform,
    claudeVersion: detectClaudeVersion(ctx.pathOptions),
    interactive: io.interactive,
    ownTerminal: io.ownTerminal,
    agent: io.markers.length > 0,
    allowScripts,
    statusline,
    env,
    managedDirs: ctx.pathOptions?.managedDirs,
    fetcher: ctx.fetcher ?? createGitFetcher(),
    plugins: async (path, engineHome) => {
      const code = await updatePlugins(
        ctx,
        io,
        workspaceOpener(ctx, path, engineHome),
        plugins,
      );
      pluginCode ||= code;
    },
    io: {
      print: io.out,
      printError: io.err,
      confirm: io.confirm,
      acceptedAll: io.acceptedAll,
      screen: io.screen,
      report: (report) => printReport(io, report),
      upgraded: (upgrade) => printUpgrade(io, upgrade, { rollback: false }),
    },
  });
  if (!io.ownTerminal) {
    printFinish(io, ctx, {
      workspace: ws,
      engine: result.upgrade.engine,
      skills: result.unanswered,
      all: Boolean(opts.all),
    });
  }
  const synced = result.upgrade.workspaces.every((w) => w.status !== "error");
  return synced && !result.failed ? pluginCode : 1;
}

const SCRIPTS_ONLY_FLAGS = [
  "scripts-only",
  "allow-scripts",
  "all",
  "workspace",
  "engine",
];

async function commandScripts(opts, ctx, io, allow) {
  const extra = Object.keys(opts).filter(
    (name) => !SCRIPTS_ONLY_FLAGS.includes(name),
  );
  if (allow.length === 0 || extra.length > 0) {
    throw usageError(
      "Usage: mca update --scripts-only --allow-scripts <skill,...> [--all] [--workspace <dir>] [--engine <dir>]",
    );
  }
  const { env, homedir, cwd } = ctx;
  const ws = optionalWorkspace(opts, cwd);
  const engine = engineFor({ opts, env, homedir, cwd, ws });
  if (!opts.all && (ws === null || !isRegisteredWorkspace(ws, engine.path))) {
    throw new InstallerError(
      "WORKSPACE_UNTRUSTED",
      `${ws ?? cwd} is not a workspace of this engine; run mca init there`,
    );
  }
  return runScriptsOnly({
    engineHome: engine.path,
    workspaces: opts.all
      ? listWorkspaces({ engineHome: engine.path, homedir })
      : [ws],
    all: Boolean(opts.all),
    vouched: vouchedHashes(ctx.packageRoot ?? defaultPackageRoot),
    homedir,
    now: ctx.now,
    consent: { allow, platform: ctx.platform },
    fetcher: ctx.fetcher ?? createGitFetcher(),
    print: io.out,
    printError: io.err,
    report: (report) => printReport(io, report),
  });
}

async function commandUninstall(opts, ctx, io) {
  const { env, homedir, cwd } = ctx;
  let ws = null;
  try {
    ws = findWorkspace(opts, cwd);
  } catch (error) {
    if (!opts["remove-engine"] || opts.workspace) throw error;
  }
  if (opts.engine && opts["engine-dir"] && opts.engine !== opts["engine-dir"]) {
    throw usageError("--engine and --engine-dir name different folders");
  }
  const engineOpts = { engine: opts.engine ?? opts["engine-dir"] };
  const engine = engineFor({ opts: engineOpts, env, homedir, cwd, ws });
  if (
    !opts.yes &&
    !(await io.confirm(`Uninstall from ${ws ?? engine.path}?`))
  ) {
    throw new InstallerError("ABORTED", "Nothing was changed");
  }
  if (ws !== null) {
    const session = openSession({
      workspace: ws,
      engineHome: engine.path,
      homedir,
      now: ctx.now,
      options: { env },
    });
    const { clean, nothing } = uninstallWorkspace(session, {
      force: Boolean(opts.force),
      purge: Boolean(opts.purge),
    });
    unregister(session);
    if (nothing) io.out("Nothing to uninstall.");
    else printReport(io, session.report, "Removed");
    if (!clean) {
      io.out("Some files were kept; review them or rerun with --force.");
    }
  }
  const { host } = pathTools(ctx, io);
  const launchers = kitLaunchers(host, engine.path);
  if (opts["remove-engine"]) {
    const removed = removeEngine({ engineHome: engine.path, homedir });
    io.out(`Removed engine ${removed.engine}`);
    if (launchers.length > 0) {
      for (const line of removePathCommand(host, launchers)) io.out(line);
    }
  } else if (launchers.length > 0) {
    io.out(
      `${launchers[0].name} stays on your PATH for your other workspaces; "${launchers[0].name} path off" removes it.`,
    );
  }
  return 0;
}

function commandStatus(opts, ctx, io) {
  const ws = findWorkspace(opts, ctx.cwd);
  const engine = engineFor({
    opts,
    env: ctx.env,
    homedir: ctx.homedir,
    cwd: ctx.cwd,
    ws,
  });
  const status = runStatus({
    workspace: ws,
    engineHome: engine.path,
    homedir: ctx.homedir,
  });
  if (io.term.tty && status.harnesses) {
    const dir = join(status.engine, "current", "payload");
    showBanner(
      io,
      collectBannerInfo({
        workspace: ws,
        payloadRoot: dir,
        kit: effectiveKit(ws, dir),
        version: status.version ?? "unknown",
        enginePath: status.engine,
        homedir: ctx.homedir,
        thirdParty: status.skills.length,
      }),
    );
  }
  io.out(`Workspace: ${status.workspace}`);
  io.out(
    `Engine: ${status.engine ?? engine.path}${status.version ? ` (current ${status.version})` : ""}`,
  );
  io.out(
    `Workspace installed version: ${status.installed ?? "none"}${status.upToDate ? " (up to date)" : ""}`,
  );
  if (status.problem) io.out(`Problem: ${status.problem}`);
  if (status.harnesses)
    io.out(`Apps: ${status.harnesses.join(", ") || "none"}`);
  if (status.connectors)
    io.out(`Connectors: ${status.connectors.join(", ") || "none"}`);
  io.out(`Links and copies: ${status.links}`);
  io.out(`Extra skills: ${status.skills.join(", ") || "none"}`);
  if (status.registered !== undefined)
    io.out(`Registered: ${status.registered ? "yes" : "no"}`);
  return status.problem ? 1 : 0;
}

async function commandDoctor(opts, ctx, io) {
  const ws = findWorkspace(opts, ctx.cwd);
  const engine = engineFor({
    opts,
    env: ctx.env,
    homedir: ctx.homedir,
    cwd: ctx.cwd,
    ws,
  });
  const result = await runDoctor({
    workspace: ws,
    engineHome: engine.path,
    homedir: ctx.homedir,
    pathOptions: ctx.pathOptions,
    packageRoot: ctx.packageRoot ?? defaultPackageRoot,
    env: ctx.env,
    spawn: ctx.spawn,
  });
  const lines = formatChecks(result.checks);
  if (io.dressed()) {
    io.block({ title: "Doctor", rows: checkRows(result.checks) });
    io.out("");
    io.out(lines.at(-1));
  } else {
    for (const line of lines) io.out(line);
  }
  return result.ok ? 0 : 1;
}

function sessionFor(opts, ctx) {
  const ws = findWorkspace(opts, ctx.cwd);
  const engine = engineFor({
    opts,
    env: ctx.env,
    homedir: ctx.homedir,
    cwd: ctx.cwd,
    ws,
  });
  return openSession({
    workspace: ws,
    engineHome: engine.path,
    homedir: ctx.homedir,
    now: ctx.now,
    options: {
      force: Boolean(opts.force),
      claudeVersion: detectClaudeVersion(ctx.pathOptions),
    },
  });
}

function commandConnectors(opts, positionals, ctx, io) {
  const [action, name] = positionals;
  const session = sessionFor(opts, ctx);
  if (action === undefined || action === "list") {
    for (const item of readConnectors(
      effectiveKit(session.ws, session.payloadRoot),
    )) {
      io.out(`${item.name}: ${item.enabled ? "on" : "off"}`);
    }
    return 0;
  }
  if ((action !== "on" && action !== "off") || !name) {
    throw usageError("Usage: mca connectors on|off <name>");
  }
  setConnector(session, name, action === "on");
  printReport(io, session.report);
  return 0;
}

function commandPermissions(opts, positionals, ctx, io) {
  const [action = "show"] = positionals;
  const platform = ctx.platform;
  const known = ["show", "on", "off"].includes(action);
  if (!known || positionals.length > 1) {
    throw usageError(
      "Usage: mca permissions [show [--antigravity] | on | off]",
    );
  }
  if (opts.antigravity && action !== "show") {
    throw usageError("--antigravity belongs to mca permissions show");
  }
  if (action === "on" && !io.ownTerminal) {
    throw needsPerson("mca permissions on", io);
  }
  const session = sessionFor(opts, ctx);
  if (action === "show") {
    const lines = showPermissions(session, {
      antigravity: Boolean(opts.antigravity),
      platform,
    });
    for (const line of lines) io.out(line);
    return 0;
  }
  const analysis = setPermissions(session, action, { platform });
  printReport(io, session.report);
  if (action === "on") {
    const kit = effectiveKit(session.ws, session.payloadRoot);
    for (const line of permissionNotes(kit, analysis)) io.out(line);
  }
  return 0;
}

function commandOwnSettings(opts, positionals, ctx, io) {
  if (!io.ownTerminal) throw needsPerson("mca settings", io);
  return commandSettings(opts, positionals, ctx, io, {
    open: () => sessionFor(opts, ctx),
    fetcher: () => ctx.fetcher ?? createGitFetcher(),
  });
}

async function commandSkills(opts, positionals, ctx, io) {
  const [action, target] = positionals;
  const session = sessionFor(opts, ctx);
  const kit = effectiveKit(session.ws, session.payloadRoot);
  const catalog = loadCatalog(session.payloadRoot, kit, {
    trusted: isSealed(session.ws, session.manifest.inputs),
    onRetired: retiredNotice(io.out),
  });
  const fetcher = ctx.fetcher ?? createGitFetcher();
  const consent = programConsents(session.ws, {
    ownTerminal: io.ownTerminal && !opts.yes,
    ask: io.confirm,
    print: io.out,
    engineDirs: [session.engineDir],
    platform: ctx.platform,
  });
  let pinnedDeclined = false;
  const confirm = async (question, { explicit = false, kind } = {}) => {
    if (opts.yes && !explicit) return true;
    if (explicit && !io.interactive) pinnedDeclined = true;
    return io.confirm(question, { explicit, kind });
  };
  if (action === "list") {
    const { rows, available, offline } = await listSkills(session, {
      catalog,
      fetcher,
      steps: io.progress,
    });
    for (const row of rows) {
      const latest =
        row.latest === null
          ? ""
          : row.newer
            ? `  newer upstream ${row.latest.slice(0, 8)}`
            : "  up to date";
      io.out(
        `${row.name}  ${row.repo}@${row.commit.slice(0, 8)}  ${row.license}${latest}`,
      );
    }
    if (rows.length === 0) io.out("No extra skills installed.");
    if (offline)
      io.out("Note: upstream check skipped (offline or git unavailable).");
    for (const entry of available)
      io.out(`available: ${entry.name}  ${entry.repo}  ${entry.license}`);
    return 0;
  }
  let code = 0;
  const askLicence = io.interactive && !opts.yes;
  const screen = opts.yes ? null : io.screen;
  const phase = () => ({
    catalog,
    kit,
    trusted: isSealed(session.ws, session.manifest.inputs),
    fetcher,
    steps: io.progress,
    confirm,
    print: io.out,
    consent,
  });
  const pickSkills = async (updates) => {
    const result = await runSkillScreen(session, {
      ...phase(),
      emptyNote: updates ? undefined : NO_OFFERS_NOTE,
      screen,
      updates,
    });
    for (const line of [...unreachedLines(result), ...result.failures]) {
      io.err(`mca: ${line}`);
      code = 1;
    }
    printKept(result.kept);
    if (updates && !result.cancelled) {
      io.out(`Updated ${counted(result.updated, "skill")}.`);
    }
  };
  const printKept = (lines) => {
    for (const line of lines) {
      io.out(`Note: ${line}; the installed version is kept`);
    }
  };
  const updateInstalled = async () => {
    const result = await updateSkills(session, {
      name: target,
      catalog,
      fetcher,
      confirm,
      print: io.out,
      steps: io.progress,
      askLicence,
    });
    const outcome =
      session.report.changes.length > 0
        ? "earlier changes stay"
        : "nothing changed";
    for (const line of unreachedLines(result, target)) {
      io.err(`mca: ${line} (offline? ${outcome})`);
      code = 1;
    }
    const loud = [...result.failures, ...(target ? result.kept : [])];
    for (const line of loud) {
      io.err(`mca: ${line}`);
      code = 1;
    }
    if (!target) printKept(result.kept);
    io.out(`Updated ${counted(result.updated, "skill")}.`);
  };
  const offerToAdd = async () => {
    if (screen !== null) return pickSkills(false);
    const context = { ...phase(), emptyNote: NO_OFFERS_NOTE };
    for (const failure of await offerSkills(session, context)) {
      io.err(`mca: ${failure}`);
      code = 1;
    }
  };
  try {
    if (action === "add" && !target && io.interactive) {
      await offerToAdd();
    } else if (action === "add" && target) {
      await addSkill(session, {
        spec: target,
        catalog,
        fetcher,
        confirm,
        steps: io.progress,
      });
    } else if (action === "update" && !target && screen !== null) {
      await pickSkills(true);
    } else if (action === "update") {
      await updateInstalled();
    } else if (action === "remove" && target) {
      const removed = removeSkill(session, { name: target, catalog });
      if (!removed.installed)
        io.out(`${target}: not installed; offer turned off.`);
    } else {
      throw usageError(
        "Usage: mca skills list | add [name|owner/repo[/path]] | update [name] | remove <name>",
      );
    }
  } catch (error) {
    if (
      !(error instanceof InstallerError) ||
      !["FETCH_FAILED", "GIT_MISSING"].includes(error.code)
    )
      throw error;
    const outcome =
      session.report.changes.length > 0
        ? "earlier changes stay"
        : "nothing changed";
    io.err(`mca: ${error.message} [${error.code}] (offline? ${outcome})`);
    code = 1;
  }
  writeLock(session);
  printReport(io, session.report);
  if (io.markers.length > 0 && ["add", "update"].includes(action)) {
    const withheld = session.manifest
      .thirdPartyList()
      .filter((item) => item.program === "withheld")
      .map((item) => item.name);
    const engines = { engineDirs: [session.engineDir] };
    if (unansweredSkills(session.ws, withheld, engines).length > 0) {
      io.out(agentNote(io.markers));
    }
  }
  if (pinnedDeclined) io.out(PINNED_INTERACTIVE_NOTE);
  return code;
}

function unreachedLines({ offline, unreached }, target) {
  if (!offline || target !== undefined) return unreached;
  return [unreached[0].slice(unreached[0].indexOf(": ") + 2)];
}

function isPluginScript(command, [name, script]) {
  if (command !== "plugin" || script === undefined) return false;
  return !name.startsWith("-") && !INSTALLER_VERBS.has(name);
}

function forwardedWorkspace(argv) {
  const { values } = parseArgs({
    args: argv,
    strict: false,
    allowPositionals: true,
    options: { workspace: text },
  });
  return values.workspace;
}

function forward(argv, ctx, io, { attached = false, inherit = attached } = {}) {
  const workspace = attached ? undefined : forwardedWorkspace(argv);
  const ws = findWorkspace({ workspace }, ctx.cwd);
  const engines = trustedEngineDirs({
    env: ctx.env,
    homedir: ctx.homedir,
  });
  const home = engines.find((engine) => isRegisteredWorkspace(ws, engine));
  if (home === undefined) {
    throw new InstallerError(
      "WORKSPACE_UNTRUSTED",
      `${ws} is not registered with the engine; run mca init there, or set MCA_ENGINE_HOME to its engine`,
    );
  }
  const engineDir = requireEngine({ engineHome: home, homedir: ctx.homedir });
  const script = join(
    engineDir,
    "versions",
    assertCurrentVouched(
      engineDir,
      vouchedHashes(ctx.packageRoot ?? defaultPackageRoot),
    ),
    "payload",
    "core",
    "bin",
    "mca.mjs",
  );
  const run = (ctx.spawnSync ?? spawnSync)(
    process.execPath,
    [script, ...argv],
    {
      cwd: ctx.cwd,
      encoding: "utf8",
      stdio: inherit ? "inherit" : ["inherit", "pipe", "pipe"],
    },
  );
  if (run.stdout) io.out(run.stdout.replace(/\n$/, ""));
  if (run.stderr) io.err(run.stderr.replace(/\n$/, ""));
  return run.status ?? 1;
}

export async function run(argv, context = {}) {
  const ctx = {
    env: process.env,
    cwd: process.cwd(),
    homedir: osHomedir(),
    ...context,
  };
  const io = createIo(ctx);
  const [command, ...rest] = argv;
  try {
    if (
      command === undefined ||
      command === "help" ||
      command === "--help" ||
      command === "-h"
    ) {
      io.out(USAGE);
      return command === undefined ? 2 : 0;
    }
    if (command === "--version" || command === "-v") {
      const pkg = JSON.parse(
        readFileSync(
          join(ctx.packageRoot ?? defaultPackageRoot, "package.json"),
          "utf8",
        ),
      );
      io.out(pkg.version);
      return 0;
    }
    if (isPluginScript(command, rest)) {
      return forward(argv, ctx, io, { attached: true });
    }
    if (!(command in COMMANDS)) {
      const typedAnswer =
        command === "consent" &&
        io.markers.length === 0 &&
        process.stdin.isTTY === true &&
        process.stdout.isTTY === true;
      return forward(argv, ctx, io, { inherit: typedAnswer });
    }
    let parsed;
    try {
      parsed = parseArgs({
        args: rest,
        allowPositionals: [
          "connectors",
          "permissions",
          "skills",
          "plugin",
          "path",
          "settings",
        ].includes(command),
        options: COMMANDS[command],
      });
    } catch (error) {
      throw usageError(error.message);
    }
    const { values, positionals } = parsed;
    assertOwnerTrusts(values, io);
    if (!values.yes) io.dress();
    switch (command) {
      case "init":
        return await commandInit(values, ctx, io);
      case "upgrade":
        return await commandUpgrade(values, ctx, io);
      case "update":
        return await commandUpdate(values, ctx, io);
      case "uninstall":
        return await commandUninstall(values, ctx, io);
      case "settings":
        return await commandOwnSettings(values, positionals, ctx, io);
      case "path":
        return await commandPath(values, positionals, ctx, io);
      case "status":
        return commandStatus(values, ctx, io);
      case "doctor":
        return await commandDoctor(values, ctx, io);
      case "connectors":
        return commandConnectors(values, positionals, ctx, io);
      case "permissions":
        return commandPermissions(values, positionals, ctx, io);
      case "plugin":
        return await commandPluginForms(values, positionals, ctx, io, () =>
          sessionFor(values, ctx),
        );
      case "plugins":
        return await commandPlugins(values, ctx, io, () =>
          sessionFor(values, ctx),
        );
      default:
        return await commandSkills(values, positionals, ctx, io);
    }
  } catch (error) {
    if (error.usage) {
      io.err(`mca: ${error.message}`);
      io.err(USAGE);
      return 2;
    }
    if (error.code === "ABORT_ERR") {
      io.err("Stopped.");
      return 1;
    }
    if (error.code === "ABORTED" && io.dressed()) {
      io.err(`Stopped. ${error.message}.`);
      return 1;
    }
    io.err(`mca: ${error.message}${error.code ? ` [${error.code}]` : ""}`);
    return 1;
  }
}
