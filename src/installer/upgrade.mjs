import { join } from "node:path";
import { homedir as osHomedir } from "node:os";
import { InstallerError, isInside } from "./confine.mjs";
import {
  currentVersion,
  installVersion,
  isLocalCheckout,
  listWorkspaces,
  previewRollback,
  requireEngine,
  rollback as rollbackEngine,
  snapshotPackage,
  versionId,
  vouchedHashes,
} from "./engine.mjs";
import { convergeBase, openSession, writeLock } from "./apply.mjs";
import { effectiveKit, isValidWorkspace, readKitConfig } from "./manifest.mjs";
import { retireRules, syncAllowRules } from "./permissions.mjs";
import { releasePlugins } from "./plugin-release.mjs";
import { detectStacks, pendingOffers } from "./skills.mjs";
import { findChildRepos } from "./detect.mjs";
import { isSealed } from "./surface.mjs";
import { plainSteps } from "./steps.mjs";
import { whatsNewLines } from "./whats-new.mjs";
import { canonicalPath } from "../../payload/core/lib/canonical-path.mjs";
import { remainingScripts } from "./skill-gate.mjs";
import { GATED_SKILLS } from "../../payload/core/lib/state/program-consent.mjs";

const ITEMS_FIRST_VERSION = [0, 2, 3];
const RULE_FIRST_VERSIONS = { WebFetch: [0, 3, 0] };
const PLUGINS_FIRST_VERSION = [0, 3, 0];
const SKILL_COPIES_FIRST_VERSION = [0, 3, 3];

function toNumber(part) {
  const number = Number(part);
  return String(number) === part ? number : NaN;
}

function isBefore(version, first) {
  const core = String(version).split("+")[0].split("-")[0].split(".");
  const parts = core.map(toNumber);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return true;
  for (let index = 0; index < 3; index += 1) {
    if (parts[index] !== first[index]) return parts[index] < first[index];
  }
  return false;
}

export function releasesKitItems(version) {
  return isBefore(version, ITEMS_FIRST_VERSION);
}

export function rulesUnknownTo(version) {
  return Object.keys(RULE_FIRST_VERSIONS).filter((rule) =>
    isBefore(version, RULE_FIRST_VERSIONS[rule]),
  );
}

function retiredBy(version) {
  const plugins = isBefore(version, PLUGINS_FIRST_VERSION);
  return { allow: rulesUnknownTo(version), deny: plugins, plugins };
}

const NOTE_LABEL = {
  default: "New default skill",
  stack: "New skill for your stack",
};

function noteMissingSkills(session) {
  try {
    const kit = effectiveKit(session.ws, session.payloadRoot);
    for (const entry of pendingOffers({
      payloadRoot: session.payloadRoot,
      kit,
      manifest: session.manifest,
      trusted: isSealed(session.ws, session.manifest.inputs),
      stacks: detectStacks(session.ws, findChildRepos(session.ws)),
    })) {
      session.report.notice(
        `${NOTE_LABEL[entry.kind]} ${entry.name}; run mca update there`,
      );
    }
  } catch (error) {
    if (!(error instanceof InstallerError)) throw error;
  }
}

function release(session, retired, undos) {
  if (retired.plugins) undos.push(releasePlugins(session));
  undos.push(retireRules(session, retired));
}

function retireAhead({ paths, retired, ...options }) {
  const done = new Map();
  for (const path of paths) {
    const ours =
      isValidWorkspace(path, options.engineDir) || unreadableKit(path) !== null;
    if (!ours) continue;
    let session;
    try {
      session = openSession({ workspace: path, ...options });
    } catch {
      continue;
    }
    const undos = [];
    done.set(path, { undos, notices: session.report.notices });
    try {
      release(session, retired, undos);
    } catch (error) {
      const reason = `could not release ${path} (${error.message}); the engine was not switched`;
      throw new InstallerError(
        "RELEASE_FAILED",
        [reason, ...putBack(done)].join("; "),
      );
    }
  }
  return done;
}

function checkByHand({ rules, names }) {
  if (rules === undefined) {
    return `check the plugins ${names.join(", ")} there with mca doctor`;
  }
  return `check these rules in its .claude/settings.json: ${rules.join(", ")}`;
}

function putBack(done) {
  const problems = [];
  for (const [path, { undos }] of done) {
    for (const step of undos.filter(Boolean).reverse()) {
      try {
        const note = step.undo();
        if (note) problems.push(note);
      } catch (error) {
        problems.push(
          `could not put back ${path} (${error.message}); ${checkByHand(step)}`,
        );
      }
    }
  }
  return problems;
}

function unreadableKit(path) {
  try {
    readKitConfig(path);
    return null;
  } catch (error) {
    return error.code === "ENOTDIR" ? null : error;
  }
}

function scriptsLeft(path, engineDir) {
  const payloadRoot = join(engineDir, "current", "payload");
  return GATED_SKILLS.flatMap((name) =>
    remainingScripts({ workspace: path, payloadRoot, name, engineDir }),
  );
}

function syncWorkspace({
  path,
  engineDir,
  homedir,
  now,
  vouched,
  noteDefaults,
  releaseItems = false,
  releaseMirrors = false,
  retired = null,
  carried = [],
  claudeVersion = null,
  force = false,
  env,
}) {
  if (!isValidWorkspace(path, engineDir)) {
    const broken = retired === null ? null : unreadableKit(path);
    if (broken !== null) {
      return {
        path,
        status: "error",
        reason: broken.message,
        notices: carried,
      };
    }
    return {
      path,
      status: "invalid",
      reason: "no .agents/kit.json pointing at this engine",
    };
  }
  let session = null;
  try {
    session = openSession({
      workspace: path,
      engineDir,
      homedir,
      now,
      vouched,
      options: {
        releaseItems,
        releaseMirrors,
        releasePlugins: retired?.plugins,
        claudeVersion,
        force,
        env,
      },
    });
    session.report.notices.push(...carried);
    const recordedVersion = session.manifest.engineVersion;
    if (retired !== null) release(session, retired, []);
    if (!releaseItems) session.options.allowRules = syncAllowRules(session);
    convergeBase(session);
    for (const line of whatsNewLines(recordedVersion, session.engineVersion)) {
      session.report.notice(line);
    }
    if (noteDefaults(path)) noteMissingSkills(session);
    writeLock(session);
    return { path, status: "synced", report: session.report };
  } catch (error) {
    const coded = error.code
      ? `${error.message} [${error.code}]`
      : error.message;
    const remaining =
      error.code === "LINK_IN_PATH" ? scriptsLeft(path, engineDir) : [];
    return {
      path,
      status: "error",
      reason: [coded, ...remaining].join("; "),
      notices: session?.report.notices ?? carried,
    };
  }
}

async function syncStep(steps, args) {
  const { path } = args;
  try {
    return await steps.step(`Syncing ${path}`, () => {
      const synced = syncWorkspace(args);
      if (synced.status === "error")
        throw Object.assign(new Error(synced.reason), { synced });
      return synced;
    });
  } catch (error) {
    if (error.synced === undefined) throw error;
    return error.synced;
  }
}

function registeredCount(engineHome, homedir) {
  try {
    return listWorkspaces({ engineHome, homedir }).length;
  } catch {
    return 0;
  }
}

export async function runUpgrade({
  engineHome,
  packageRoot,
  homedir = osHomedir(),
  now = Date.now,
  rollback = false,
  expect,
  steps = plainSteps,
  noteDefaults = () => true,
  claudeVersion = null,
  force = false,
  env = {},
}) {
  let result;
  let early = new Map();
  const vouched = vouchedHashes(packageRoot);
  const expected = registeredCount(engineHome, homedir);
  steps.add(expected);
  if (rollback) {
    const target = previewRollback({ engineHome, homedir, packageRoot });
    if (expect !== undefined && target.to !== expect) {
      throw new InstallerError(
        "VERSION_CONFLICT",
        "The engine changed while waiting for confirmation; run the rollback again",
      );
    }
    early = retireAhead({
      paths: listWorkspaces({ engineHome: target.engine, homedir }),
      retired: retiredBy(target.to),
      engineDir: target.engine,
      homedir,
      now,
      vouched,
    });
    let moved;
    try {
      moved = await steps.step(`Switching the engine to ${target.to}`, () =>
        rollbackEngine({
          engineHome,
          homedir,
          expect: target.to,
          packageRoot,
        }),
      );
    } catch (error) {
      error.message = [error.message, ...putBack(early)].join("; ");
      throw error;
    }
    result = {
      engine: moved.engine,
      from: moved.from,
      to: moved.to,
      upToDate: false,
      fromEngineCopy: false,
      rotated: null,
    };
  } else {
    const target = versionId(snapshotPackage(packageRoot), {
      local: isLocalCheckout(packageRoot),
    });
    const installed = await steps.step(
      `Switching the engine to ${target}`,
      () =>
        installVersion({
          engineHome,
          packageRoot,
          homedir,
          now,
        }),
    );
    result = {
      engine: installed.engine,
      from: installed.previous,
      to: installed.id,
      upToDate: installed.reused && installed.previous === installed.id,
      fromEngineCopy: isInside(canonicalPath(packageRoot), installed.engine),
      rotated: installed.rotated,
    };
  }
  const engineDir = requireEngine({ engineHome: result.engine, homedir });
  if (currentVersion(engineDir) !== result.to) {
    throw new InstallerError(
      "VERSION_MISSING",
      "The engine did not switch to the expected version",
    );
  }
  const paths = listWorkspaces({ engineHome: engineDir, homedir });
  steps.add(paths.length - expected);
  result.workspaces = [];
  for (const path of paths) {
    result.workspaces.push(
      await syncStep(steps, {
        path,
        engineDir,
        homedir,
        now,
        vouched,
        noteDefaults,
        claudeVersion,
        force,
        env,
        releaseItems: rollback && releasesKitItems(result.to),
        releaseMirrors:
          rollback && isBefore(result.to, SKILL_COPIES_FIRST_VERSION),
        retired: rollback ? retiredBy(result.to) : null,
        carried: early.get(path)?.notices,
      }),
    );
  }
  return result;
}
