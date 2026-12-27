import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join, relative, resolve, sep } from "node:path";
import { InstallerError, isInside } from "./confine.mjs";
import { kitOwnedProblems } from "../../payload/core/lib/safe-path.mjs";
import { canonicalPath } from "../../payload/core/lib/canonical-path.mjs";

const KIT_ROOTS = [".agents", ".claude"];
const DEEP_KIT_FOLDERS = [
  ".claude/agents",
  ".claude/skills",
  ".claude/commands",
  ".agents/core",
  ".agents/agents",
  ".agents/skills",
  ".agents/overlay",
];
const SKIPPED_IN_KIT = new Set([".agents/state", ".agents/memory"]);
const SKIPPED_IN_WORKSPACE = new Set(["node_modules", ".git", ...KIT_ROOTS]);
const MAX_KIT_ENTRIES = 100000;
const MAX_KIT_DEPTH = 8;
const MAX_WORKSPACE_DIRS = 20000;
const MAX_WORKSPACE_DEPTH = 8;
const MAX_REPO_DEPTH = 3;
const WORKTREE_MENTION = /worktree|^\s*\[\s*include/im;
const SECTION_HEAD = /^\s*\[\s*([^\s\]"]+)[^\]]*\]\s*(.*)$/;
const WORKTREE_KEY = /^\s*worktree\s*=\s*(.*?)\s*$/i;

function posix(path) {
  return path.split(sep).join("/");
}

function children(dir) {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

function hasGit(ws, rel) {
  return (
    lstatSync(join(ws, rel, ".git"), { throwIfNoEntry: false }) !== undefined
  );
}

function scanDeepKitFolders(ws, maxEntries) {
  let seen = 0;
  const queue = DEEP_KIT_FOLDERS.map((rel) => ({ rel, depth: 0 }));
  while (queue.length > 0) {
    const { rel, depth } = queue.shift();
    for (const entry of children(join(ws, rel))) {
      seen += 1;
      if (entry.name === ".git") return { rel };
      if (entry.isDirectory() && depth < MAX_KIT_DEPTH) {
        queue.push({ rel: `${rel}/${entry.name}`, depth: depth + 1 });
      }
    }
    if (seen > maxEntries) return { tooBig: rel };
  }
  return null;
}

function findShallowKitGit(ws) {
  for (const root of KIT_ROOTS) {
    if (hasGit(ws, root)) return { rel: root };
    for (const entry of children(join(ws, root))) {
      const rel = `${root}/${entry.name}`;
      const owned = SKIPPED_IN_KIT.has(rel) || DEEP_KIT_FOLDERS.includes(rel);
      if (entry.isDirectory() && !owned && hasGit(ws, rel)) return { rel };
    }
  }
  return null;
}

function findGitInKit(ws, maxEntries) {
  return scanDeepKitFolders(ws, maxEntries) ?? findShallowKitGit(ws);
}

function isBareLayout(names) {
  return names.has("HEAD") && names.has("config") && names.has("objects");
}

function repoDepthBelow(isRepo, repoDepth) {
  if (isRepo) return 0;
  return repoDepth === null ? null : repoDepth + 1;
}

function scanWorkspace(ws) {
  const found = [];
  let seen = 0;
  let truncated = false;
  const queue = [{ dir: ws, depth: 0, repoDepth: null }];
  while (queue.length > 0) {
    if (seen >= MAX_WORKSPACE_DIRS) {
      truncated = true;
      break;
    }
    const { dir, depth, repoDepth } = queue.shift();
    seen += 1;
    const listing = children(dir);
    const names = new Set(listing.map((entry) => entry.name));
    const bare = isBareLayout(names);
    if (names.has(".git")) found.push({ dotGit: join(dir, ".git"), repo: dir });
    if (bare) found.push({ gitDir: dir, repo: dir });
    if (bare) continue;
    const nextRepoDepth = repoDepthBelow(names.has(".git"), repoDepth);
    if (nextRepoDepth !== null && nextRepoDepth >= MAX_REPO_DEPTH) continue;
    const folders = listing.filter(
      (entry) => entry.isDirectory() && !SKIPPED_IN_WORKSPACE.has(entry.name),
    );
    if (depth >= MAX_WORKSPACE_DEPTH) {
      truncated = truncated || (nextRepoDepth === null && folders.length > 0);
      continue;
    }
    for (const entry of folders) {
      queue.push({
        dir: join(dir, entry.name),
        depth: depth + 1,
        repoDepth: nextRepoDepth,
      });
    }
  }
  return { found, truncated };
}

function gitDirOf(dotGit) {
  const stat = lstatSync(dotGit, { throwIfNoEntry: false });
  if (stat === undefined) return null;
  if (stat.isDirectory()) return dotGit;
  if (!stat.isFile()) return null;
  try {
    const match = /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(dotGit, "utf8"));
    return match === null ? null : resolve(dirname(dotGit), match[1]);
  } catch {
    return null;
  }
}

function readText(path) {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
}

function unquote(value) {
  return value.replace(/\s[;#].*$/, "").replace(/^"(.*)"$/, "$1");
}

function parsedByHand(text) {
  let section = "";
  const values = [];
  for (const raw of text.replace(/\\\r?\n/g, "").split(/\r?\n/)) {
    let line = raw;
    const head = SECTION_HEAD.exec(line);
    if (head !== null) {
      section = head[1].toLowerCase();
      line = head[2];
    }
    const match = WORKTREE_KEY.exec(line);
    if (section === "core" && match !== null) values.push(unquote(match[1]));
  }
  return values;
}

function configValues(file) {
  const text = readText(file);
  if (!WORKTREE_MENTION.test(text)) return { values: [], unreadable: false };
  const run = spawnSync(
    "git",
    [
      "config",
      "--file",
      file,
      "--includes",
      "--path",
      "--get-all",
      "core.worktree",
    ],
    { encoding: "utf8" },
  );
  if (run.error === undefined && run.status === 0) {
    return {
      values: run.stdout.split(/\r?\n/).filter(Boolean),
      unreadable: false,
    };
  }
  if (run.error === undefined && run.status === 1) {
    return { values: [], unreadable: false };
  }
  const values = parsedByHand(text);
  const included = /^\s*\[\s*include/im.test(text);
  return {
    values,
    unreadable:
      included || (values.length === 0 && /\bworktree\s*=/i.test(text)),
  };
}

function configuredWorktrees(gitDir) {
  const common = readText(join(gitDir, "commondir")).trim();
  const dirs = common === "" ? [gitDir] : [gitDir, resolve(gitDir, common)];
  const reads = dirs
    .flatMap((dir) => [join(dir, "config"), join(dir, "config.worktree")])
    .map(configValues);
  return {
    values: reads.flatMap((read) => read.values),
    unreadable: reads.some((read) => read.unreadable),
  };
}

function realOr(path) {
  try {
    return canonicalPath(path);
  } catch {
    return path;
  }
}

function worktreeProblem(ws, { dotGit, gitDir: bareDir, repo }) {
  const gitDir = bareDir ?? gitDirOf(dotGit);
  if (gitDir === null) return null;
  const where = posix(relative(ws, repo)) || ".";
  const { values, unreadable } = configuredWorktrees(gitDir);
  if (unreadable) {
    return {
      id: "kit-git",
      code: "KIT_DIR_IN_GIT",
      message: `${where} has a git setting this check cannot read, so a pull there might change code the kit runs; remove its worktree or include settings, or move that repository, and run again`,
    };
  }
  const kitDirs = KIT_ROOTS.map((rel) => join(ws, rel));
  for (const value of values) {
    const target = realOr(resolve(gitDir, value));
    const hit = kitDirs.find(
      (kit) => isInside(target, kit) || isInside(kit, target),
    );
    if (hit !== undefined) {
      return {
        id: "kit-git",
        code: "KIT_DIR_IN_GIT",
        message: `${where} sets core.worktree into ${posix(relative(ws, hit))}, so a pull there could change code the kit runs; remove that setting or move that repository, and run again`,
      };
    }
  }
  return null;
}

export function kitSafetyProblems(ws, { maxEntries = MAX_KIT_ENTRIES } = {}) {
  const problems = [];
  const git = findGitInKit(ws, maxEntries);
  if (git?.rel !== undefined) {
    problems.push({
      id: "kit-git",
      code: "KIT_DIR_IN_GIT",
      message: `${git.rel} is its own git repository, so a pull there could change code the kit runs; move that repository out of the kit folders and run again`,
    });
  }
  if (git?.tooBig !== undefined) {
    problems.push({
      id: "kit-git",
      code: "KIT_DIR_SCAN_LIMIT",
      message: `${git.tooBig} holds too many entries to check for git repositories; move extra files out of .agents and .claude and run again`,
    });
  }
  const { found, truncated } = scanWorkspace(ws);
  for (const entry of found) {
    const problem = worktreeProblem(ws, entry);
    if (problem !== null) problems.push(problem);
  }
  if (truncated) {
    problems.push({
      id: "kit-git",
      code: "KIT_SCAN_PARTIAL",
      warn: true,
      message: `the search for repositories that point into the kit folders stopped at ${MAX_WORKSPACE_DIRS} folders or ${MAX_WORKSPACE_DEPTH} levels, so it is only an early warning; hooks still check at run time that the kit's files match your last mca init`,
    });
  }
  for (const error of kitOwnedProblems(ws)) {
    problems.push({
      id: "kit-links",
      code: error.code,
      message: error.message,
    });
  }
  return problems;
}

export function assertKitSafe(ws) {
  const [first] = kitSafetyProblems(ws).filter((problem) => !problem.warn);
  if (first !== undefined) throw new InstallerError(first.code, first.message);
}
