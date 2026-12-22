import { existsSync } from "node:fs";
import { homedir as osHomedir } from "node:os";
import { join } from "node:path";
import { InstallerError } from "./confine.mjs";
import { requireEngine, vouchedHashes } from "./engine.mjs";
import {
  applyStatusLine,
  applySync,
  openSession,
  writeLock,
} from "./apply.mjs";
import { effectiveKit, permissionsSetting } from "./manifest.mjs";
import {
  PERMISSIONS_QUESTION,
  PERMISSIONS_UNANSWERED_NOTE,
  analyzeWorkspace,
  permissionLines,
  permissionNotes,
  setPermissions,
} from "./permissions.mjs";
import {
  NETWORK_CODES,
  PINNED_INTERACTIVE_NOTE,
  loadCatalog,
  retireSuperseded,
  retiredNotice,
  updateSkills,
} from "./skills.mjs";
import { offerSkills, runSkillScreen } from "./skill-picks.mjs";
import { resolveProgramConsent } from "./consent-ask.mjs";
import { chooseStatusLine, statusLineRecord } from "./statusline.mjs";
import { isSealed } from "./surface.mjs";
import { runUpgrade } from "./upgrade.mjs";
import { plainSteps } from "./steps.mjs";

const OFFLINE_NOTE = "Note: skill checks skipped (offline or git unavailable).";
const NOT_INTERACTIVE_NOTE =
  "Note: this shell is not interactive, so every question was answered no; rerun with --yes to accept.";
const OTHER_PLUGINS_NOTE =
  "Note: plugins are checked and offered in the current workspace only; other workspaces have plugins, run mca update in each.";
const OUTSIDE_NOTE =
  "Note: run mca update inside a workspace to update its skills.";

async function updateWorkspaceSkills(path, context) {
  const { engineDir, homedir, now, fetcher, io, steps, consent } = context;
  const { screen, askLicence, vouched } = context;
  const session = openSession({
    workspace: path,
    engineDir,
    homedir,
    now,
    vouched,
  });
  const answering = { ...consent, engineDirs: [session.engineDir] };
  const kit = effectiveKit(session.ws, session.payloadRoot);
  const trusted = isSealed(session.ws, session.manifest.inputs);
  const catalog = loadCatalog(session.payloadRoot, kit, {
    trusted,
    onRetired: retiredNotice(io.print),
  });
  const outcome = { offline: false, failures: [] };
  const installedSkills = () =>
    session.manifest
      .thirdPartyList()
      .map((item) => item.name)
      .join();
  const before = installedSkills();
  const attempt = async (work) => {
    try {
      await work();
    } catch (error) {
      if (!(error instanceof InstallerError)) throw error;
      if (NETWORK_CODES.has(error.code)) outcome.offline = true;
      else outcome.failures.push(`${error.message} [${error.code}]`);
    }
  };
  try {
    for (const owned of session.manifest.thirdPartyList()) {
      const gated = catalog.find((entry) => entry.name === owned.name);
      if (gated?.program?.length > 0) {
        await resolveProgramConsent(session.ws, owned.name, {
          ...answering,
          print: io.print,
        });
      }
    }
    const phase = {
      catalog,
      kit,
      trusted,
      fetcher,
      steps,
      consent: answering,
      confirm: io.confirm,
      print: io.print,
    };
    let cancelled = false;
    const oneByOne = async () => {
      await attempt(async () => {
        const count = await updateSkills(session, { ...phase, askLicence });
        if (count > 0) io.print(`Updated ${count} skill(s).`);
      });
      if (outcome.offline) return;
      await attempt(async () => {
        outcome.failures.push(...(await offerSkills(session, phase)));
      });
    };
    const onScreen = async () => {
      const result = await runSkillScreen(session, {
        ...phase,
        screen,
        updates: true,
      });
      cancelled = result.cancelled;
      outcome.offline = result.offline;
      outcome.failures.push(...result.failures);
      for (const line of result.unreached) io.print(`Note: ${line}`);
      if (result.updated > 0) io.print(`Updated ${result.updated} skill(s).`);
    };
    if (screen === null) await oneByOne();
    else await attempt(onScreen);
    if (!cancelled) retireSuperseded(session, { catalog, print: io.print });
    if (trusted && installedSkills() !== before) applySync(session);
  } finally {
    writeLock(session);
  }
  io.report(session.report);
  return outcome;
}

async function askPermissions(path, context) {
  const { engineDir, homedir, now, io, yes, interactive, platform } = context;
  const session = openSession({
    workspace: path,
    engineDir,
    homedir,
    now,
    options: { claudeVersion: context.claudeVersion },
  });
  const kit = effectiveKit(session.ws, session.payloadRoot);
  if (permissionsSetting(kit) !== null) return;
  if (!interactive) {
    io.print(PERMISSIONS_UNANSWERED_NOTE);
    return;
  }
  const analysis = analyzeWorkspace({
    workspace: session.ws,
    payloadRoot: session.payloadRoot,
    platform,
  });
  let allow = yes;
  if (!yes) {
    io.print(`Permissions in ${path}`);
    for (const line of permissionLines(analysis, "pending")) io.print(line);
    allow = await io.ask(PERMISSIONS_QUESTION);
  }
  const mode = allow ? "on" : "off";
  setPermissions(session, mode, { platform });
  io.report(session.report);
  if (allow) {
    for (const line of permissionNotes(kit, analysis)) io.print(line);
  }
}

async function askStatusLine(path, context) {
  const { engineDir, homedir, now, io, env, platform } = context;
  const session = openSession({
    workspace: path,
    engineDir,
    homedir,
    now,
    options: { env, platform },
  });
  const kit = effectiveKit(session.ws, session.payloadRoot);
  const choice = await chooseStatusLine({
    ...context,
    enabled: kit.harnesses?.claude?.enabled === true,
    record: statusLineRecord(session.manifest),
    workspace: session.ws,
    engine: session.engineRoot,
    ask: io.confirm,
    print: io.print,
  });
  if (choice === null) return;
  session.options.statusline = choice;
  applyStatusLine(session);
  writeLock(session);
  if (session.report.changes.length > 0) io.report(session.report);
}

function hasPlugins(path, { engineDir, homedir, now, vouched }) {
  try {
    const session = openSession({
      workspace: path,
      engineDir,
      homedir,
      now,
      vouched,
    });
    return session.manifest.pluginList().length > 0;
  } catch (error) {
    if (!(error instanceof InstallerError)) throw error;
    return false;
  }
}

function unsyncedNote(upgrade, workspace) {
  const listed = upgrade.workspaces.find((item) => item.path === workspace);
  if (listed !== undefined) {
    return `Note: ${workspace} did not sync (${listed.reason}); run mca init there.`;
  }
  if (existsSync(join(workspace, ".agents", "kit.json"))) {
    return `Note: ${workspace} is a kit workspace that is not registered with this engine; run mca init there.`;
  }
  return `Note: ${workspace} is not a kit workspace; run mca init there.`;
}

function skillTargets({ upgrade, workspace, all, io }) {
  const synced = upgrade.workspaces
    .filter((item) => item.status === "synced")
    .map((item) => item.path);
  if (all) return synced;
  if (workspace === null) {
    io.print(OUTSIDE_NOTE);
    return [];
  }
  if (!synced.includes(workspace)) {
    io.print(unsyncedNote(upgrade, workspace));
    return [];
  }
  return [workspace];
}

export async function runUpdate({
  engineHome,
  packageRoot,
  homedir = osHomedir(),
  now = Date.now,
  steps = plainSteps,
  workspace = null,
  all = false,
  yes = false,
  platform,
  interactive = true,
  ownTerminal = interactive,
  allowScripts = [],
  fetcher,
  io,
  claudeVersion = null,
  force = false,
  statusline = null,
  env = {},
  managedDirs,
  plugins = async () => {},
}) {
  const upgrade = await runUpgrade({
    engineHome,
    packageRoot,
    homedir,
    now,
    steps,
    noteDefaults: (path) => !all && path !== workspace,
    claudeVersion,
    force,
    env,
  });
  io.upgraded(upgrade);
  const engineDir = requireEngine({ engineHome: upgrade.engine, homedir });
  const screen = interactive && !yes ? (io.screen ?? null) : null;
  let asked = 0;
  let pinnedDeclined = 0;
  const confirm = async (question, { explicit = false, kind } = {}) => {
    if (yes && !explicit) return true;
    if (!interactive && explicit) pinnedDeclined += 1;
    else asked += 1;
    if (!interactive) return false;
    return io.confirm(question, { explicit, kind });
  };
  const context = {
    engineDir,
    homedir,
    now,
    fetcher,
    steps,
    screen,
    vouched: vouchedHashes(packageRoot),
    askLicence: interactive && !yes,
    io: { ...io, confirm },
    consent: { allow: allowScripts, yes, ownTerminal, ask: io.confirm },
  };
  const permissionsContext = {
    engineDir,
    homedir,
    now,
    yes,
    interactive,
    platform,
    claudeVersion,
    io: { print: io.print, report: io.report, ask: io.confirm },
  };
  const statusContext = {
    engineDir,
    homedir,
    now,
    yes,
    interactive,
    platform,
    env,
    managedDirs,
    flag: statusline,
    io: { print: io.print, report: io.report, confirm: io.confirm },
  };
  const failures = [];
  let offline = false;
  const targets = skillTargets({ upgrade, workspace, all, io });
  for (const path of targets) {
    if (screen === null) await askPermissions(path, permissionsContext);
    await askStatusLine(path, statusContext);
    if (all) io.print(`Skills in ${path}`);
    const outcome = await updateWorkspaceSkills(path, context);
    if (screen !== null) await askPermissions(path, permissionsContext);
    if (!all || path === workspace) await plugins(path, upgrade.engine);
    failures.push(...outcome.failures);
    if (outcome.offline) {
      offline = true;
      break;
    }
  }
  const others = targets.filter((path) => path !== workspace);
  if (all && others.some((path) => hasPlugins(path, context))) {
    io.print(OTHER_PLUGINS_NOTE);
  }
  if (offline) io.print(OFFLINE_NOTE);
  if (asked > 0 && !interactive) io.print(NOT_INTERACTIVE_NOTE);
  if (pinnedDeclined > 0) io.print(PINNED_INTERACTIVE_NOTE);
  for (const failure of failures) io.printError(`mca: ${failure}`);
  return { upgrade, failed: failures.length > 0 };
}
