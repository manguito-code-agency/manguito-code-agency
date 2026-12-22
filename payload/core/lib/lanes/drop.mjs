import { chmodSync, existsSync, lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { removeTree } from "../fs-retry.mjs";
import { hasStrayCommits } from "./commits.mjs";
import { createGit } from "./git.mjs";
import { listed } from "./land.mjs";
import { LaneError, lanesRoot, removeMeta, requireLane } from "./paths.mjs";
import { readIgnored } from "./record.mjs";
import { unlandedFiles, withLane } from "./unlanded.mjs";
import { fingerprint } from "./view.mjs";

const MAX_IGNORED_LISTED = 20;

function isCopyOfMain(mainDir, rel, print) {
  if (print === null || print.startsWith("size:")) return false;
  return fingerprint(join(mainDir, rel)) === print;
}

function newIgnored({ view, mainDir }, { root, meta }) {
  const known = readIgnored(root, meta);
  return Object.entries(view.ignored())
    .filter(
      ([rel, print]) =>
        (!Object.hasOwn(known, rel) || known[rel] !== print) &&
        !isCopyOfMain(mainDir, rel, print),
    )
    .map(([rel]) => rel);
}

function ignoredReason(ignored) {
  const more = ignored.length - MAX_IGNORED_LISTED;
  return `  new or changed git-ignored files:\n${listed(ignored.slice(0, MAX_IGNORED_LISTED))}${more > 0 ? `\n  and ${more} more` : ""}`;
}

function hasWorktrees(dir) {
  const path = join(dir, ".git", "worktrees");
  return existsSync(path) && readdirSync(path).length > 0;
}

function heldBack(lane, { root, meta, discardIgnored }) {
  const { view, refs } = lane;
  const reasons = [];
  const flagged = view.flagged();
  if (flagged.length > 0) {
    reasons.push(
      `  files marked skip-worktree or assume-unchanged:\n${listed(flagged)}`,
    );
  }
  const changed = unlandedFiles(view, meta);
  if (changed.length > 0) reasons.push(listed(changed));
  const ignored = discardIgnored ? [] : newIgnored(lane, { root, meta });
  if (ignored.length > 0) reasons.push(ignoredReason(ignored));
  const submodules = view.filledSubmodules();
  if (submodules.length > 0) {
    reasons.push(`  files in a submodule folder:\n${listed(submodules)}`);
  }
  if (refs.stash) reasons.push("  a stash");
  if (hasWorktrees(lane.dir)) {
    reasons.push(
      "  linked worktrees (.git/worktrees), whose commits are not checked",
    );
  }
  if (hasStrayCommits(lane, meta)) {
    reasons.push("  commits on another branch, a tag or a detached HEAD");
  }
  const hint =
    ignored.length > 0
      ? "\n--discard-ignored accepts losing the git-ignored files, and only those"
      : "";
  return { reasons, hint };
}

function inspect(options) {
  try {
    return withLane(options, (lane) => heldBack(lane, options));
  } catch (error) {
    throw new LaneError(
      `cannot check ${options.dir} for unlanded changes, pass --force to remove it anyway. ${error.message}`,
    );
  }
}

function unlockFolders(path) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat?.isDirectory() !== true) return;
  chmodSync(path, stat.mode | 0o700);
  for (const name of readdirSync(path)) unlockFolders(join(path, name));
}

function removeLane(dir) {
  try {
    removeTree(dir);
  } catch {
    unlockFolders(dir);
    removeTree(dir);
  }
}

export function dropLane(
  { workspace, repo, lane: name, force = false, discardIgnored = false },
  { env, timeoutMs },
) {
  const root = lanesRoot(workspace, env);
  const { dir, meta, exists } = requireLane(root, repo, name);
  if (!force && meta.ready && exists) {
    const at = createGit({ env, timeoutMs });
    const options = { workspace, at, root, dir, meta, discardIgnored };
    const { reasons, hint } = inspect(options);
    if (reasons.length > 0) {
      throw new LaneError(
        `refusing to drop ${dir}, it holds changes that are not landed:\n${reasons.join("\n")}\nland them first, or pass --force${hint}`,
      );
    }
  }
  removeLane(dir);
  removeMeta(root, repo, name);
  return { dir };
}
