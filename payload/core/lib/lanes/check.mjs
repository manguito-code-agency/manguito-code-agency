import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { readRegularFile } from "../hooks/regular-file.mjs";
import { stripUnprintable } from "../printable.mjs";
import { LaneError } from "./paths.mjs";

const MAX_CONFIG_BYTES = 64 * 1024;
const WALKED = ["refs", "info", "logs", "objects/info", "objects/pack"];
const REDIRECTS = [
  "config.worktree",
  "commondir",
  "gitdir",
  "objects/info/alternates",
  "objects/info/http-alternates",
];
const SECTION = /^\[([A-Za-z0-9-]+)(?: "((?:[^"\\]|\\["\\])*)")?\]$/;
const ENTRY = /^([A-Za-z][A-Za-z0-9-]*)(?:\s*=.*)?$/;
const CORE_KEYS = new Set([
  "repositoryformatversion",
  "filemode",
  "bare",
  "logallrefupdates",
  "ignorecase",
  "precomposeunicode",
  "symlinks",
  "hookspath",
  "autocrlf",
  "eol",
]);
const SECTION_KEYS = {
  core: (sub, key) => sub === undefined && CORE_KEYS.has(key),
  extensions: (sub, key) => sub === undefined && key === "objectformat",
  remote: (sub, key) =>
    sub === "origin" &&
    ["url", "pushurl", "fetch", "gh-resolved"].includes(key),
  blame: (sub, key) => sub === undefined && key === "ignorerevsfile",
  branch: (sub) => sub !== undefined,
  lfs: (sub, key) =>
    sub === undefined ? key === "repositoryformatversion" : key === "access",
};

const statOf = (path) => lstatSync(path, { throwIfNoEntry: false });

function refuse(dir, problem) {
  throw new LaneError(
    `refusing the lane ${dir}: ${stripUnprintable(problem)}; lane open does not create that, so check it by hand (lane drop --force discards the lane)`,
  );
}

function parsedKeys(dir, text) {
  const keys = [];
  let section = null;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#") || line.startsWith(";")) continue;
    const trailing = line.length - line.replace(/\\+$/, "").length;
    if (trailing % 2 === 1) refuse(dir, ".git/config continues a line");
    const header = SECTION.exec(line);
    if (header !== null) {
      section = { name: header[1].toLowerCase(), sub: header[2] };
      continue;
    }
    const entry = ENTRY.exec(line);
    if (entry === null || section === null) {
      refuse(dir, `.git/config has an unreadable line: ${line}`);
    }
    keys.push({ ...section, key: entry[1].toLowerCase() });
  }
  return keys;
}

function checkConfig(dir) {
  const text = readRegularFile(join(dir, ".git", "config"), MAX_CONFIG_BYTES);
  if (text === null || text.includes("\0")) {
    refuse(dir, ".git/config is missing, too large or not a plain file");
  }
  for (const { name, sub, key } of parsedKeys(dir, text)) {
    const allowed = Object.hasOwn(SECTION_KEYS, name)
      ? SECTION_KEYS[name](sub, key)
      : false;
    if (!allowed) {
      const shown = [name, sub, key].filter((part) => part !== undefined);
      refuse(dir, `.git/config sets ${shown.join(".")}`);
    }
  }
}

function refuseLinks(dir, rel, { deep }) {
  const path = join(dir, ".git", rel);
  const stat = statOf(path);
  if (stat === undefined) return;
  if (stat.isSymbolicLink()) refuse(dir, `.git/${rel} is a link`);
  if (!stat.isDirectory()) return;
  for (const name of readdirSync(path)) {
    const child = `${rel}/${name}`;
    if (deep) refuseLinks(dir, child, { deep });
    else if (statOf(join(dir, ".git", child))?.isSymbolicLink()) {
      refuse(dir, `.git/${child} is a link`);
    }
  }
}

export function checkLane(dir) {
  const own = join(dir, ".git");
  if (statOf(own)?.isDirectory() !== true) {
    throw new LaneError(`${dir} is not a lane checkout: .git is not a folder`);
  }
  for (const name of readdirSync(own)) {
    if (name !== "hooks" && statOf(join(own, name))?.isSymbolicLink()) {
      refuse(dir, `.git/${name} is a link`);
    }
  }
  refuseLinks(dir, "objects", { deep: false });
  for (const rel of WALKED) refuseLinks(dir, rel, { deep: true });
  for (const rel of REDIRECTS) {
    if (statOf(join(own, rel)) !== undefined) {
      refuse(dir, `.git/${rel} exists`);
    }
  }
  checkConfig(dir);
}
