import { existsSync, lstatSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { isPlainFile, INPUT_KIT } from "./safe-path.mjs";
import { readVerifiedLock } from "./lock-verify.mjs";
import {
  isRegisteredWorkspace,
  listedIn,
  namedEngine,
  registryMissing,
  registryUnreadable,
} from "./workspace-trust.mjs";
import { CORE_REL, integrityProblem } from "./workspace-integrity.mjs";
import { canonicalPath } from "./canonical-path.mjs";

export function findGitRoot(dir) {
  let current = dir;
  for (;;) {
    if (existsSync(join(current, ".git"))) return current;
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

function isPlainDirectory(path) {
  return lstatSync(path, { throwIfNoEntry: false })?.isDirectory() === true;
}

const LISTED_KIT_FOLDERS = [
  ".agents/skills",
  ".claude/skills",
  ".agents/agents",
  ".claude/agents",
];
const FIXED_KIT_FOLDERS = [
  ".agents",
  ".claude",
  ".agents/core",
  ".agents/overlay",
  ".agents/overlay/rules",
  ".agents/overlay/roles",
  ".claude/commands",
  ...LISTED_KIT_FOLDERS,
];

function childFolders(dir, parent) {
  try {
    return readdirSync(join(dir, parent)).map((name) => `${parent}/${name}`);
  } catch {
    return [];
  }
}

export function findKitGit(dir) {
  const folders = [
    ...FIXED_KIT_FOLDERS,
    ...LISTED_KIT_FOLDERS.flatMap((parent) => childFolders(dir, parent)),
  ];
  return (
    folders.find(
      (rel) =>
        isPlainDirectory(join(dir, rel)) &&
        lstatSync(join(dir, rel, ".git"), { throwIfNoEntry: false }) !==
          undefined,
    ) ?? null
  );
}

function realOrNull(path) {
  try {
    return canonicalPath(path);
  } catch {
    return null;
  }
}

function coreMatches(dir, coreDir) {
  const link = join(dir, ".agents", "core");
  let stat;
  try {
    stat = lstatSync(link);
  } catch {
    return false;
  }
  if (!stat.isSymbolicLink()) return stat.isDirectory();
  return coreDir !== undefined && realOrNull(link) === realOrNull(coreDir);
}

const SILENT = { trusted: false, reason: null };

function lapse(reason) {
  return { trusted: false, reason };
}

function insideGit(gitRoot) {
  return `${join(gitRoot, ".git")} puts this workspace inside a git repository; move that .git away, or move the workspace out of the repository`;
}

function engineNamedBy(dir, engineDir) {
  const named = namedEngine(dir);
  return named !== null && realOrNull(named) === realOrNull(engineDir);
}

function sealedBy(dir, engineDir) {
  return readVerifiedLock(dir, [engineDir]).state === "verified";
}

function cannotCheck(dir, engineDir) {
  if (registryMissing(engineDir)) return sealedBy(dir, engineDir);
  return (
    registryUnreadable(engineDir) &&
    (engineNamedBy(dir, engineDir) || sealedBy(dir, engineDir))
  );
}

function lostRecord(dir, engineDirs) {
  if (!existsSync(join(dir, ".agents"))) return null;
  if (engineDirs.some((engine) => listedIn(dir, engine))) {
    return "the engine lists this workspace, but .agents/kit.json is missing, unreadable or names no engine it can use; restore it, or run mca init";
  }
  return engineDirs.some((engine) => cannotCheck(dir, engine))
    ? "the engine's workspaces.json cannot be read, so this workspace cannot be checked; repair it, or run mca init"
    : null;
}

export function trustVerdict(dir, { coreDir, engineDirs } = {}) {
  const hasKit = isPlainFile(dir, INPUT_KIT);
  if (engineDirs === undefined) {
    return hasKit && findGitRoot(dir) === null ? { trusted: true } : SILENT;
  }
  if (
    !hasKit ||
    !engineDirs.some((engine) => isRegisteredWorkspace(dir, engine))
  ) {
    const problem = lostRecord(dir, engineDirs);
    return problem === null ? SILENT : lapse(problem);
  }
  const gitRoot = findGitRoot(dir);
  if (gitRoot !== null) return lapse(insideGit(gitRoot));
  const nested = findKitGit(dir);
  if (nested !== null) return lapse(`${nested} is its own git repository`);
  if (!coreMatches(dir, coreDir)) {
    return lapse(`${CORE_REL} is not this engine's core`);
  }
  const problem = integrityProblem(dir, { engineDirs });
  return problem === null ? { trusted: true } : lapse(problem);
}

export function inspectWorkspaceFrom(starts, options = {}) {
  let reason = null;
  for (const start of starts) {
    if (!start) continue;
    let dir = resolve(start);
    for (;;) {
      const verdict = trustVerdict(dir, options);
      if (verdict.trusted) return { workspace: dir, reason: null };
      reason = reason ?? verdict.reason;
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  return { workspace: null, reason };
}

export function findWorkspaceFrom(starts, options = {}) {
  return inspectWorkspaceFrom(starts, options).workspace;
}
