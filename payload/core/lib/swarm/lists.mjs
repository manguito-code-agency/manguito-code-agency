import { existsSync, lstatSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { isInside, realNearest } from "../hooks/paths.mjs";
import { parseJsonObject } from "../json-object.mjs";
import { checkName, mainRepo } from "../lanes/paths.mjs";
import { stripUnprintable } from "../printable.mjs";
import { assertPlain, readPlainFile } from "../safe-path.mjs";
import { readTree } from "./tree.mjs";

const FOLDER_SUFFIX = "/**";
const NOT_IN_A_PATH = /[*?\\\0]|^[A-Za-z]:/;
const NOT_A_SEGMENT = new Set(["", ".", "..", ".git"]);

export class SwarmError extends Error {}

const quoted = (text) => `"${stripUnprintable(String(text))}"`;

export const fold = (path) => path.normalize("NFC").toLowerCase();

export const inRepo = (dir, path) => fold(join(dir, path));

export const covers = (touch, key) =>
  touch.keys.some(
    (own) => key === own || (touch.folder && key.startsWith(`${own}${sep}`)),
  );

const clash = (a, b) =>
  b.keys.some((key) => covers(a, key)) || a.keys.some((key) => covers(b, key));

function throughBrokenLink(repoDir, segments) {
  let current = repoDir;
  return segments.some((segment) => {
    current = join(current, segment);
    const stat = lstatSync(current, { throwIfNoEntry: false });
    return stat?.isSymbolicLink() === true && !existsSync(current);
  });
}

function gitFolderOn(repoDir, path) {
  const segments = relative(repoDir, path).split(sep);
  const depth = segments.findIndex((_, at) =>
    existsSync(join(repoDir, ...segments.slice(0, at + 1), ".git")),
  );
  return depth === -1 ? null : segments.slice(0, depth + 1).join("/");
}

function refuseNested({ repo, dir, tree, refuse }, touch, paths) {
  const found =
    paths.map((path) => gitFolderOn(dir, path)).find((at) => at !== null) ??
    tree.nested.find((at) =>
      clash(touch, { folder: true, keys: [inRepo(dir, at)] }),
    );
  if (found !== undefined) {
    refuse(
      `reaches ${quoted(`${repo}/${found}`)}, a repo of its own; name that repo itself and keep this list out of it`,
    );
  }
}

function linkTarget({ dir, refuse }, link) {
  const path = join(dir, link);
  if (!existsSync(path)) refuse(`holds a broken link, ${quoted(link)}`);
  const real = realNearest(path);
  if (!isInside(real, dir) || fold(real) === fold(dir)) {
    refuse(`holds a link that leaves the repo, ${quoted(link)}`);
  }
  return real;
}

function followLinks(part, touch) {
  let reached = touch;
  let waiting = touch.folder ? part.tree.links : [];
  for (;;) {
    const found = waiting.filter((link) =>
      covers(reached, inRepo(part.dir, link)),
    );
    if (found.length === 0) return reached;
    const targets = found.map((link) => linkTarget(part, link));
    refuseNested(part, { folder: true, keys: targets.map(fold) }, targets);
    reached = {
      ...reached,
      keys: [...new Set([...reached.keys, ...targets.map(fold)])],
    };
    waiting = waiting.filter((link) => !found.includes(link));
  }
}

function parseTouch(part, text) {
  const refuse = (why) => {
    throw new SwarmError(`part ${quoted(part.name)}: ${quoted(text)} ${why}`);
  };
  const repoDir = part.dir;
  if (typeof text !== "string") refuse("is not a path");
  const folder = text.endsWith(FOLDER_SUFFIX);
  const path = folder ? text.slice(0, -FOLDER_SUFFIX.length) : text;
  const segments = path.split("/");
  if (
    isAbsolute(path) ||
    NOT_IN_A_PATH.test(path) ||
    segments.some((segment) => NOT_A_SEGMENT.has(segment.toLowerCase()))
  ) {
    refuse("must be a file in the repo or <folder>/**, written with /");
  }
  if (throughBrokenLink(repoDir, segments))
    refuse("goes through a broken link");
  const literal = join(repoDir, ...segments);
  const real = realNearest(literal);
  if (!isInside(real, repoDir) || fold(real) === fold(repoDir)) {
    refuse("leaves the repo");
  }
  const stat = statSync(real, { throwIfNoEntry: false });
  if (!folder && stat?.isDirectory()) {
    refuse(`is a folder; write ${quoted(path + FOLDER_SUFFIX)}`);
  }
  if (folder && stat?.isFile()) refuse("is a file, not a folder");
  const touch = {
    text,
    folder,
    keys: [...new Set([fold(literal), fold(real)])],
  };
  const inside = { ...part, refuse };
  refuseNested(inside, touch, [literal, real]);
  return followLinks(inside, touch);
}

const isName = (value) =>
  typeof value === "string" &&
  value.trim() !== "" &&
  stripUnprintable(value) === value;

function repoFolder(workspace, repo) {
  const parents = typeof repo === "string" ? repo.split("/") : [repo];
  const name = parents.pop();
  for (const parent of parents) checkName(parent, "repo");
  const dir = realpathSync.native(mainRepo(join(workspace, ...parents), name));
  if (!isInside(dir, realpathSync.native(workspace))) {
    throw new SwarmError(`${quoted(repo)} leaves the workspace`);
  }
  return dir;
}

function parsePart(workspace, part, index) {
  if (!isName(part?.name)) {
    throw new SwarmError(`part ${index + 1} needs a "name"`);
  }
  const { name, repo, touches } = part;
  if (!Array.isArray(touches) || touches.length === 0) {
    throw new SwarmError(`part ${quoted(name)} needs a "touches" list`);
  }
  const dir = repoFolder(workspace, repo);
  const tree = readTree(dir);
  if (tree.error !== null) {
    throw new SwarmError(`cannot read ${repo}: ${tree.error}`);
  }
  const inside = { name, repo, dir, tree };
  return {
    name,
    repo,
    dir,
    touches: touches.map((text) => parseTouch(inside, text)),
  };
}

function refuseSameName(parts) {
  const names = parts.map((part) => fold(part.name));
  const twice = parts.find((part, at) => names.indexOf(names[at]) !== at);
  if (twice !== undefined) {
    throw new SwarmError(`two parts are named ${quoted(twice.name)}`);
  }
}

function sharedBy(first, second) {
  for (const a of first.touches) {
    const b = second.touches.find((touch) => clash(a, touch));
    if (b !== undefined) return [a, b];
  }
  return null;
}

function refuseOverlap(parts) {
  for (const [at, first] of parts.entries()) {
    for (const second of parts.slice(at + 1)) {
      const shared = sharedBy(first, second);
      if (shared === null) continue;
      const [a, b] = shared;
      throw new SwarmError(
        `refused: parts ${quoted(first.name)} and ${quoted(second.name)} overlap (${quoted(a.text)} and ${quoted(b.text)} in ${first.repo}). Cut them differently or run one after the other`,
      );
    }
  }
}

export function readList(workspace, rel) {
  assertPlain(workspace, rel);
  if (!existsSync(join(workspace, rel))) {
    throw new SwarmError(`no list file ${rel}; write it first`);
  }
  const parsed = parseJsonObject(readPlainFile(workspace, rel));
  const { max, parts } = parsed.ok ? parsed.value : {};
  if (!Array.isArray(parts) || parts.length === 0) {
    throw new SwarmError(`${rel} is not a JSON object with a "parts" list`);
  }
  const read = parts.map((part, at) => parsePart(workspace, part, at));
  refuseSameName(read);
  refuseOverlap(read);
  return { max, parts: read };
}
