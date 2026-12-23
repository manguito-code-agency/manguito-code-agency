import { lstatSync, readdirSync, readFileSync, readlinkSync } from "node:fs";
import {
  dirname,
  isAbsolute,
  join,
  posix,
  relative,
  resolve,
  sep,
} from "node:path";

const MAX_LEAF_HOPS = 8;

export const INPUT_KIT = ".agents/kit.json";
export const OVERLAY_DIRS = [
  ".agents/overlay/rules",
  ".agents/overlay/roles",
  ".agents/overlay/path-rules",
];
export const REQUESTS = ".agents/state/requests";
export const KIT_OWNED_FILES = [
  INPUT_KIT,
  ".agents/kit.lock.json",
  ".agents/hooks.json",
  ".mcp.json",
  ".agents/mcp_config.json",
  ".claude/settings.json",
  ".claude/settings.local.json",
];
export const KIT_OWNED_FOLDERS = [
  ".agents/memory",
  ".agents/state",
  REQUESTS,
  ".agents/overlay",
  ...OVERLAY_DIRS,
];

export class SafePathError extends Error {
  constructor(code, message, target = null) {
    super(message);
    this.name = "SafePathError";
    this.code = code;
    this.target = target;
  }
}

function isInside(child, root) {
  const rel = relative(root, child);
  if (rel === "") return true;
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function inspect(path) {
  try {
    return lstatSync(path);
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
    throw error;
  }
}

function dangling(link) {
  return new SafePathError(
    "DANGLING_LINK",
    `Refusing to resolve through a dangling symlink: ${link}`,
  );
}

function linkInPath(root, link) {
  const rel = relative(root, link).split(sep).join(posix.sep);
  return new SafePathError(
    "LINK_IN_PATH",
    `${rel} is a symbolic link; the kit never reads or writes through links. Replace it with a real folder (copy what it points to) and run again`,
  );
}

export function resolveInWorkspace(
  root,
  rel,
  { leaf = "follow", hops = 0 } = {},
) {
  const parts = rel
    .split(/[\\/]/)
    .filter((part) => part !== "" && part !== ".");
  let current = root;
  for (const [index, part] of parts.entries()) {
    current = join(current, part);
    const stat = inspect(current);
    if (stat === null) return join(root, ...parts);
    if (!stat.isSymbolicLink()) continue;
    if (index < parts.length - 1) throw linkInPath(root, current);
    if (leaf === "self") return current;
    return followLeaf(root, current, hops);
  }
  return current;
}

function followLeaf(root, link, hops) {
  if (hops >= MAX_LEAF_HOPS) throw linkInPath(root, link);
  const target = resolve(dirname(link), readlinkSync(link));
  if (inspect(target) === null) throw dangling(link);
  if (!isInside(target, root)) {
    throw new SafePathError(
      "OUTSIDE_ROOTS",
      `${link} points outside the workspace`,
      target,
    );
  }
  const resolved = resolveInWorkspace(root, relative(root, target), {
    hops: hops + 1,
  });
  if (inspect(resolved) === null) throw dangling(link);
  return resolved;
}

function notFile(rel) {
  return new SafePathError(
    "NOT_A_FILE",
    `${rel} is not a regular file; the kit reads and writes it itself. Replace it with a real file and run again`,
  );
}

function fileLink(rel) {
  return new SafePathError(
    "LINK_IN_PATH",
    `${rel} is a symbolic link; the kit reads and writes this file itself and never through a link. Replace it with a real file (copy what it points to) and run again`,
  );
}

export function plainProblem(root, rel, { kind = "file" } = {}) {
  let leaf;
  try {
    leaf = resolveInWorkspace(root, rel, { leaf: "self" });
  } catch (error) {
    if (error instanceof SafePathError) return error;
    throw error;
  }
  const stat = inspect(leaf);
  if (stat === null) return null;
  if (stat.isSymbolicLink()) {
    return kind === "file" ? fileLink(rel) : linkInPath(root, leaf);
  }
  if (kind === "file" && !stat.isFile()) return notFile(rel);
  return null;
}

export function assertPlain(root, rel, options) {
  const problem = plainProblem(root, rel, options);
  if (problem !== null) throw problem;
}

export function isPlainFile(root, rel) {
  try {
    return (
      inspect(resolveInWorkspace(root, rel, { leaf: "self" }))?.isFile() ===
      true
    );
  } catch (error) {
    if (error instanceof SafePathError) return false;
    throw error;
  }
}

export function readPlainFile(root, rel) {
  assertPlain(root, rel);
  return readFileSync(join(root, ...rel.split("/")), "utf8");
}

export function overlayNames(root, dir) {
  assertPlain(root, dir, { kind: "folder" });
  let names;
  try {
    names = readdirSync(join(root, ...dir.split("/")));
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return [];
    throw error;
  }
  const md = names.filter((name) => name.endsWith(".md")).sort();
  for (const name of md) assertPlain(root, `${dir}/${name}`);
  return md;
}

export function isKitOwnedPath(rel) {
  if (KIT_OWNED_FILES.includes(rel)) return true;
  return OVERLAY_DIRS.some(
    (dir) =>
      rel.startsWith(`${dir}/`) &&
      rel.endsWith(".md") &&
      !rel.slice(dir.length + 1).includes("/"),
  );
}

function requestProblems(root) {
  if (plainProblem(root, REQUESTS, { kind: "folder" }) !== null) return [];
  let entries;
  try {
    entries = readdirSync(join(root, ...REQUESTS.split("/")), {
      withFileTypes: true,
    });
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return [];
    throw error;
  }
  return entries
    .filter((entry) => !entry.isDirectory())
    .map((entry) => plainProblem(root, `${REQUESTS}/${entry.name}`));
}

export function kitOwnedProblems(root) {
  const files = KIT_OWNED_FILES.map((rel) => plainProblem(root, rel));
  const folders = KIT_OWNED_FOLDERS.map((rel) =>
    plainProblem(root, rel, { kind: "folder" }),
  );
  const overlay = OVERLAY_DIRS.flatMap((dir) => {
    try {
      overlayNames(root, dir);
      return [];
    } catch (error) {
      if (error instanceof SafePathError) return [error];
      throw error;
    }
  });
  const seen = new Set();
  const found = [...files, ...folders, ...overlay, ...requestProblems(root)];
  return found.filter((problem) => {
    if (problem === null || seen.has(problem.message)) return false;
    seen.add(problem.message);
    return true;
  });
}
