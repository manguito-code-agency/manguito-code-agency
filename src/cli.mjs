import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir as osHomedir } from "node:os";
import { dirname, join, resolve } from "node:path";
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
import { isSealed } from "./installer/surface.mjs";
import { formatChecks } from "../payload/core/lib/doctor/index.mjs";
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
import { commandPlugin } from "./commands/plugin.mjs";
import { INSTALLER_VERBS } from "../payload/core/lib/plugins/runner.mjs";
import {
  commandPlugins,
  offerPlugins,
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
import {
  NO_OFFERS_NOTE,
  offerSkills,
  runSkillScreen,
} from "./installer/skill-picks.mjs";
import { pickList, rawModeAvailable } from "./output/pick-list.mjs";
import { runUpgrade } from "./installer/upgrade.mjs";
import { createProgress } from "./output/progress.mjs";
import { renderBanner } from "./output/banner.mjs";
import { createTerminal } from "./output/terminal.mjs";
import { resolveWorkspace } from "../payload/core/lib/compiler/workspace.mjs";
import { assertKitSafe } from "./installer/kit-safety.mjs";
import {
  defaultEngineDir,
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
    `The engine held versions this release does not vouch for (${rotated.versions.join(", ")}), so its lock key was replaced and its workspace list cleared. Every workspace, this one included, needs mca init once.`,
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
  "",
  "  init [--workspace <dir>] [--engine <dir>] [--yes] [--dry-run] [--copy]",
  "       [--harness claude,antigravity] [--allow-few-repos] [--no-third-party]",
  "       [--force] [--trust-kit-json] [--permissions on|off | --no-permissions]",
  "       [--allow-scripts <skill,...>] [--statusline on|off]",
  "       [--plugins <a,b> | --no-plugins] [--trust-plugin]",
  "       [--plugin-config <plugin>.<key>=<value>]",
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
  "  plugin <name> <command> [args...]  (a plugin's own command, inside the workspace)",
  "  plugins [--workspace <dir>] [--engine <dir>]",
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

function createIo(ctx) {
  const rawOut = ctx.stdout ?? ((line) => process.stdout.write(`${line}\n`));
  const rawErr = ctx.stderr ?? ((line) => process.stderr.write(`${line}\n`));
  const terminal =
    ctx.terminal ??
    (ctx.stdout === undefined
      ? { stream: process.stdout, env: ctx.env }
      : { env: ctx.env });
  const term = createTerminal({
    stream: terminal.stream,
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
  const streams = ctx.prompt ?? {
    input: process.stdin,
    output: process.stdout,
  };
  const interactive =
    ctx.interactive ??
    (ctx.confirm !== undefined || streams.input.isTTY === true);
  const readReply = async (question, hint) => {
    const rl = createInterface(streams);
    try {
      return await rl.question(`${term.printable(question)} ${hint} `);
    } finally {
      rl.close();
    }
  };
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
  const acceptedKinds = new Set();
  const confirm = async (question, { kind, explicit = false } = {}) => {
    const offerAll = kind !== undefined && !explicit;
    if (offerAll && acceptedKinds.has(kind)) {
      out(`${question} yes (all)`);
      return true;
    }
    const resume = progress.pause();
    try {
      const answer = await ask(question, { offerAll });
      if (answer === "all" && offerAll) {
        acceptedKinds.add(kind);
        return true;
      }
      return answer === true;
    } finally {
      resume();
    }
  };
  const markers = agentMarkers(ctx.env);
  const ownTerminal =
    markers.length === 0 &&
    interactive &&
    (ctx.confirm !== undefined ||
      ctx.interactive !== undefined ||
      streams.output.isTTY === true);
  return {
    out,
    err,
    banner,
    confirm,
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
  for (const item of report.snippets) {
    io.out(`Add this to ${item.path} by hand:`);
    io.out(item.text.trimEnd());
  }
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
  if (opts.yes && io.interactive) {
    return { state: "on", store: "on", detail: true };
  }
  if (opts.yes && !opts["dry-run"]) io.out(PERMISSIONS_UNANSWERED_NOTE);
  if (opts["dry-run"] || !io.interactive) {
    return { state: "pending", store: null, detail: true };
  }
  for (const line of permissionLines(analysis, "pending")) io.out(line);
  const state = (await io.confirm(PERMISSIONS_QUESTION)) ? "on" : "off";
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

async function commandInit(opts, ctx, io) {
  const { env, homedir, cwd } = ctx;
  const flagged = permissionsFlag(opts);
  const statusFlag = statuslineFlag(opts);
  const allowScripts = allowScriptsFlag(opts, io);
  const plugins = pluginOptions(opts);
  if (flagged === "on" && !io.interactive) {
    throw usageError(
      "--permissions on needs a person at the keyboard: run it in your own terminal",
    );
  }
  const packageRoot = ctx.packageRoot ?? defaultPackageRoot;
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
      (await io.confirm(`Install in ${offer} instead?`));
    if (!accepted) {
      throw new InstallerError(
        "WORKSPACE_IN_REPO",
        `Refusing to install inside the git work tree ${detection.gitRoot}${rerunHint(offer, ctx.platform)}`,
      );
    }
    target = offer;
    detection = detectWorkspace(target, pathOptions);
  }
  const decision = evaluateWorkspace(detection, {
    yes: Boolean(opts.yes),
    allowFewRepos: Boolean(opts["allow-few-repos"]),
  });
  if (!decision.proceed) {
    for (const warning of detection.warnings) io.err(warning);
    const confirmed =
      !opts.yes &&
      (await io.confirm(
        "Continue anyway and treat this folder as a workspace?",
      ));
    if (!confirmed) {
      throw new InstallerError(
        "WORKSPACE_FEW_REPOS",
        "This does not look like a workspace; pass --yes --allow-few-repos to install anyway",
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
  if (io.term.tty) {
    io.banner(
      renderBanner(
        io.term,
        collectBannerInfo({
          workspace: ws,
          payloadRoot,
          kit,
          version: id,
          enginePath: engine.path,
          homedir,
          thirdParty: entries.length,
        }),
      ),
    );
  }
  const analysis = analyzeWorkspace({
    workspace: ws,
    payloadRoot,
    platform: ctx.platform,
  });
  const permissions = {
    analysis,
    ...(await resolvePermissions({ opts, flagged, ws, analysis, io })),
  };
  const claudeVersion = detectClaudeVersion(pathOptions);
  const statusline = await chooseStatusLine({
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
    yes: Boolean(opts.yes),
    interactive: io.interactive,
    dryRun: Boolean(opts["dry-run"]),
    note: !opts["dry-run"],
    ask: io.confirm,
    print: io.out,
  });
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
  for (const line of formatPlan(plan)) io.out(line);
  if (statusline === "on") {
    io.out("Status line: .claude/settings.json gets a statusLine entry.");
  }
  if (copyNeedsEngineEnv(plan, engine, homedir)) {
    io.out(
      "Warning: copy mode with a non-default engine; hooks run guard-only unless MCA_ENGINE_HOME is set in your harness's environment.",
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
  if (!opts.yes && !(await io.confirm("Apply this plan?"))) {
    throw new InstallerError("ABORTED", "Nothing was changed");
  }
  if (!opts.yes && needsTrust) {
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
  const consentAnswers = await collectProgramConsent(ws, asked, {
    allow: allowScripts,
    yes: Boolean(opts.yes),
    ownTerminal: io.ownTerminal,
    ask: io.confirm,
    print: io.out,
    engineDirs: [engine.path],
    platform: ctx.platform,
  });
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
                print: io.out,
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
  io.out(`Engine ${installed.engine}: ${engineNote}`);
  printReport(io, session.report);
  if (permissions.state === "on") {
    const applied = effectiveKit(session.ws, session.payloadRoot);
    for (const line of permissionNotes(applied, analysis)) io.out(line);
  }
  const pluginCode = await offerPlugins(
    ctx,
    io,
    workspaceOpener(ctx, ws, installed.engine),
    { ...plugins, mode: "init" },
  );
  warnOldClaude(io, session, pathOptions);
  noteAntigravityModels(io, session);
  io.out(runHint(installed.engine));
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
  return session.report.attention ? 1 : pluginCode;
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

function runHint(enginePath) {
  const shim = join(enginePath, "current", "bin", "mca.mjs");
  return `Run the kit CLI with: node "${shim}" <command> (for example status or doctor). Where a message says mca <command>, run that command this way.`;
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

function warnOldClaude(io, session, pathOptions) {
  const kit = effectiveKit(session.ws, session.payloadRoot);
  if (kit.harnesses?.claude?.enabled !== true) return;
  checkClaudeVersion((_id, status, message) => {
    if (status === "warn") io.out(`Warning: ${message}`);
  }, detectClaudeVersion(pathOptions));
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
    `Versions in the engine not vouched by this release: ${preview.versions.join(", ")} (moved out of versions/ into quarantine/)`,
  );
  io.out(ROTATION_PLAN_LINE);
  if (preview.workspaces.length > 0) {
    io.out(
      `Workspaces that will need mca init: ${preview.workspaces.join(", ")}`,
    );
  }
  if (!opts.yes && !(await io.confirm("Replace the engine's lock key now?"))) {
    throw new InstallerError(
      "ABORTED",
      "Nothing was changed; rerun with --yes to confirm",
    );
  }
}

function printUpgrade(io, result, { rollback }) {
  if (result.rotated !== null) {
    for (const line of rotationLines(result.rotated, result.to)) io.out(line);
  }
  if (rollback) io.out(`Rolled back ${result.from} -> ${result.to}`);
  else if (result.upToDate) io.out(`Engine is already on ${result.to}.`);
  else io.out(`Engine ${result.from ?? "none"} -> ${result.to}`);
  if (result.upToDate && result.fromEngineCopy) {
    io.out(
      "Nothing newer in this copy. To pull a newer release run: npx -y github:<owner>/<repo>#<tag> upgrade",
    );
  }
  for (const item of result.workspaces) {
    if (item.status !== "synced") {
      io.out(`Workspace ${item.path}: ${item.status} (${item.reason})`);
      for (const line of item.notices ?? []) io.out(`Note: ${line}`);
      continue;
    }
    io.out(`Workspace ${item.path}: synced`);
    printReport(io, item.report);
  }
  if (rollback && result.workspaces.some((item) => item.status === "error")) {
    io.out(
      "To finish the rollback: fix the reason above, run mca upgrade with the newer release, then mca upgrade --rollback again.",
    );
  }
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
    if (!opts.yes && !(await io.confirm(`Switch the engine to ${expect}?`))) {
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
  if (opts["remove-engine"]) {
    const removed = removeEngine({ engineHome: engine.path, homedir });
    io.out(`Removed engine ${removed.engine}`);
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
    io.banner(
      renderBanner(
        io.term,
        collectBannerInfo({
          workspace: ws,
          payloadRoot: dir,
          kit: effectiveKit(ws, dir),
          version: status.version ?? "unknown",
          enginePath: status.engine,
          homedir: ctx.homedir,
          thirdParty: status.skills.length,
        }),
      ),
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
    io.out(`Harnesses enabled: ${status.harnesses.join(", ") || "none"}`);
  if (status.connectors)
    io.out(`Connectors: ${status.connectors.join(", ") || "none"}`);
  io.out(`Links and copies: ${status.links}`);
  io.out(`Third-party skills: ${status.skills.join(", ") || "none"}`);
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
  for (const line of formatChecks(result.checks)) io.out(line);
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
  if (action === "on" && !io.interactive) {
    throw usageError("run mca permissions on in your own terminal");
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
    if (rows.length === 0) io.out("No third-party skills installed.");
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
      io.out(`Updated ${result.updated} skill(s).`);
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
    io.out(`Updated ${result.updated} skill(s).`);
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
        ].includes(command),
        options: COMMANDS[command],
      });
    } catch (error) {
      throw usageError(error.message);
    }
    const { values, positionals } = parsed;
    assertOwnerTrusts(values, io);
    switch (command) {
      case "init":
        return await commandInit(values, ctx, io);
      case "upgrade":
        return await commandUpgrade(values, ctx, io);
      case "update":
        return await commandUpdate(values, ctx, io);
      case "uninstall":
        return await commandUninstall(values, ctx, io);
      case "status":
        return commandStatus(values, ctx, io);
      case "doctor":
        return await commandDoctor(values, ctx, io);
      case "connectors":
        return commandConnectors(values, positionals, ctx, io);
      case "permissions":
        return commandPermissions(values, positionals, ctx, io);
      case "plugin":
        return await commandPlugin(values, positionals, ctx, io, () =>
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
    io.err(`mca: ${error.message}${error.code ? ` [${error.code}]` : ""}`);
    return 1;
  }
}
