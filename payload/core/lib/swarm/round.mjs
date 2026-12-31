import { mkdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { currentBranch, hasCommits, runGit } from "../git/repo.mjs";
import { isInside, realNearest } from "../hooks/paths.mjs";
import { parseJsonObject } from "../json-object.mjs";
import { fingerprint } from "../lanes/view.mjs";
import { assertPlain, readPlainFile } from "../safe-path.mjs";
import { covers, fold, inRepo, readList, SwarmError } from "./lists.mjs";
import { readTree } from "./tree.mjs";

const VERSION = 1;

const listFile = (topic) => `.agents/state/swarm/${topic}.json`;
const startFile = (topic) => `.agents/state/swarm/${topic}.snapshot.json`;

function lookAt({ repo, dir }) {
  if (!hasCommits(dir)) {
    throw new SwarmError(`${repo} has no commits yet; commit once first`);
  }
  const tree = readTree(dir);
  if (tree.error !== null) {
    throw new SwarmError(`cannot read ${repo}: ${tree.error}`);
  }
  return {
    repo,
    dir,
    branch: currentBranch(dir),
    head: runGit(dir, ["rev-parse", "HEAD"]).out.trim(),
    nested: tree.nested,
    paths: tree.entries.flatMap(({ path, from }) =>
      from === undefined ? [path] : [path, from],
    ),
  };
}

function unchecked(looks) {
  const watched = new Set(looks.map(({ dir }) => fold(dir)));
  return looks
    .flatMap(({ repo, dir, nested }) =>
      nested
        .filter((path) => !watched.has(inRepo(dir, path)))
        .map((path) => `${repo}/${path}`),
    )
    .sort();
}

const printOf = (dir, path) => fingerprint(join(dir, path));

function remember({ repo, dir, branch, head, paths }) {
  const files = paths.map((path) => [path, printOf(dir, path)]);
  return { repo, dir, branch, head, files: Object.fromEntries(files) };
}

function replaceFile(path, text) {
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, text, { flag: "wx" });
  try {
    renameSync(temp, path);
  } catch (error) {
    unlinkSync(temp);
    throw error;
  }
}

export function startRound(workspace, topic) {
  const { max, parts } = readList(workspace, listFile(topic));
  const byDir = new Map(parts.map((part) => [part.dir, part]));
  const looks = [...byDir.values()].map(lookAt);
  const repos = looks.map(remember);
  const rel = startFile(topic);
  assertPlain(workspace, rel);
  mkdirSync(dirname(join(workspace, rel)), { recursive: true });
  const record = { v: VERSION, parts, repos };
  replaceFile(join(workspace, rel), `${JSON.stringify(record, null, 2)}\n`);
  return { max, parts, unchecked: unchecked(looks) };
}

function readStart(workspace, topic) {
  const rel = startFile(topic);
  let parsed;
  try {
    parsed = parseJsonObject(readPlainFile(workspace, rel));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  if (parsed?.ok !== true || parsed.value.v !== VERSION) {
    throw new SwarmError(
      `no start recorded for ${topic}; run swarm start first`,
    );
  }
  return parsed.value;
}

function changedSince(before, now) {
  const paths = new Set([...Object.keys(before.files), ...now.paths]);
  return [...paths]
    .filter(
      (path) =>
        !Object.hasOwn(before.files, path) ||
        printOf(before.dir, path) !== before.files[path],
    )
    .sort();
}

function movedSince(before, now) {
  const named = (branch) => branch ?? "no branch";
  const moved = [];
  if (now.branch !== before.branch) {
    moved.push(
      `${before.repo}: the branch was ${named(before.branch)} and is now ${named(now.branch)}`,
    );
  }
  if (now.head !== before.head) {
    moved.push(
      `${before.repo}: the last commit moved from ${before.head.slice(0, 8)} to ${now.head.slice(0, 8)}`,
    );
  }
  return moved;
}

function insideWorkspace(workspace, dir) {
  return (
    typeof dir === "string" &&
    isInside(realNearest(dir), realNearest(workspace))
  );
}

export function checkRound(workspace, topic) {
  const { parts, repos } = readStart(workspace, topic);
  const byPart = new Map(parts.map((part) => [part, []]));
  const outside = [];
  const moved = [];
  const looks = [];
  for (const before of repos) {
    if (!insideWorkspace(workspace, before.dir)) {
      throw new SwarmError(
        `the start recorded for ${topic} names a folder outside the workspace; run swarm start again`,
      );
    }
    const now = lookAt(before);
    looks.push(now);
    moved.push(...movedSince(before, now));
    for (const path of changedSince(before, now)) {
      const key = inRepo(before.dir, path);
      const owner = parts.find((part) =>
        part.touches.some((touch) => covers(touch, key)),
      );
      if (owner === undefined) outside.push({ repo: before.repo, path });
      else byPart.get(owner).push(path);
    }
  }
  return { byPart, outside, moved, unchecked: unchecked(looks) };
}
