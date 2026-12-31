import { existsSync } from "node:fs";
import { homedir as osHomedir } from "node:os";
import { join } from "node:path";
import { counted } from "../../payload/core/lib/printable.mjs";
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
import {
  decideOffers,
  offerSkills,
  offersFor,
  runSkillScreen,
} from "./skill-picks.mjs";
import {
  askProgramConsents,
  programConsents,
  recordProgramConsent,
  unansweredSkills,
} from "./consent-ask.mjs";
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

async function settleConsent(
  session,
  { catalog, kit, trusted, consent, print, confirm },
) {
  const gated = (entry) => entry?.program?.length > 0;
  const owned = session.manifest
    .thirdPartyList()
    .map((item) => item.name)
    .filter((name) => gated(catalog.find((entry) => entry.name === name)));
  const answering = programConsents(session.ws, { ...consent, print });
  const waiting = unansweredSkills(session.ws, owned, answering);
  let decided = new Map();
  if (waiting.length === 0) {
    await askProgramConsents(session.ws, owned, answering);
    return { answering, decided };
  }
  const offers = offersFor(session, { kit, trusted }).filter(gated);
  decided = await decideOffers(offers, { print, confirm });
  const accepted = [...decided.keys()].filter((name) => decided.get(name));
  await answering.ensure([...owned, ...accepted]);
  for (const skill of owned.filter((name) => answering.answers.has(name))) {
    recordProgramConsent(
      session.ws,
      skill,
      answering.answers.get(skill),
      answering,
    );
  }
  return { answering, decided };
}

async function updateWorkspaceSkills(path, context) {
  const { engineDir, homedir, now, fetcher, io, steps, consent } = context;
  const { screen, askLicence, vouched } = context;
  const session = openSession({
    workspace: path,
    engineDir,
    homedir,
    now,
    vouched,
    options: { finishLine: !consent.ownTerminal },
  });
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
    const { answering, decided } = await settleConsent(session, {
      catalog,
      kit,
      trusted,
      consent: { ...consent, engineDirs: [session.engineDir] },
      print: io.print,
      confirm: io.confirm,
    });
    const phase = {
      catalog,
      kit,
      trusted,
      fetcher,
      steps,
      consent: answering,
      decided,
      confirm: io.confirm,
      print: io.print,
    };
    let cancelled = false;
    const keep = (lines) => {
      for (const line of lines) {
        io.print(`Note: ${line}; the installed version is kept`);
      }
    };
    const oneByOne = async () => {
      await attempt(async () => {
        const result = await updateSkills(session, { ...phase, askLicence });
        outcome.offline = result.offline;
        outcome.failures.push(...result.failures);
        keep(
          result.offline ? result.kept : [...result.unreached, ...result.kept],
        );
        if (result.updated > 0)
          io.print(`Updated ${counted(result.updated, "skill")}.`);
      });
      if (outcome.offline) return;
      const unreached = [];
      await attempt(async () => {
        outcome.failures.push(
          ...(await offerSkills(session, { ...phase, unreached })),
        );
      });
      for (const line of unreached) io.print(`Note: ${line}; not installed`);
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
      keep(result.kept);
      if (result.updated > 0)
        io.print(`Updated ${counted(result.updated, "skill")}.`);
    };
    if (screen === null || io.acceptedAll?.()) await oneByOne();
    else await attempt(onScreen);
    if (!cancelled) retireSuperseded(session, { catalog, print: io.print });
    if (trusted && installedSkills() !== before) applySync(session);
  } finally {
    writeLock(session);
  }
  io.report(session.report);
  outcome.unanswered = unansweredSkills(
    session.ws,
    session.manifest
      .thirdPartyList()
      .filter((item) => item.program === "withheld")
      .map((item) => item.name),
    { engineDirs: [session.engineDir] },
  );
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
    plugins: session.manifest.pluginList(),
  });
  let allow = yes;
  if (!yes) {
    io.print(`Permissions in ${path}`);
    for (const line of permissionLines(analysis, "pending")) io.print(line);
    allow = await io.ask(PERMISSIONS_QUESTION, { kind: "permissions" });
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
    ask: (question) => io.confirm(question, { kind: "statusline" }),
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
  agent = false,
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
    consent: {
      allow: allowScripts,
      yes,
      ownTerminal,
      ask: io.confirm,
      platform,
    },
  };
  const permissionsContext = {
    engineDir,
    homedir,
    now,
    yes,
    interactive: interactive && !agent,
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
  const unanswered = new Set();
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
    for (const skill of outcome.unanswered) unanswered.add(skill);
    offline ||= outcome.offline;
  }
  const others = targets.filter((path) => path !== workspace);
  if (all && others.some((path) => hasPlugins(path, context))) {
    io.print(OTHER_PLUGINS_NOTE);
  }
  if (offline) io.print(OFFLINE_NOTE);
  if (asked > 0 && !interactive) io.print(NOT_INTERACTIVE_NOTE);
  if (pinnedDeclined > 0) io.print(PINNED_INTERACTIVE_NOTE);
  for (const failure of failures) io.printError(`mca: ${failure}`);
  return {
    upgrade,
    failed: failures.length > 0,
    unanswered: [...unanswered].sort(),
  };
}
