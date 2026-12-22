import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readRegularFile } from "../hooks/regular-file.mjs";
import { parseJsonObject } from "../json-object.mjs";
import { kitDir, LaneError } from "./paths.mjs";
import { isObjectId } from "./refs.mjs";

const MAX_IGNORED_BYTES = 8 * 1024 * 1024;

export const objectStore = (root, meta) =>
  join(kitDir(root, meta.repo, meta.lane), "objects");

const ignoredPath = (root, meta) =>
  join(kitDir(root, meta.repo, meta.lane), "ignored.json");

export function writeIgnored(root, meta, ignored) {
  mkdirSync(kitDir(root, meta.repo, meta.lane), {
    recursive: true,
    mode: 0o700,
  });
  const path = ignoredPath(root, meta);
  rmSync(path, { force: true });
  writeFileSync(path, JSON.stringify(ignored), { flag: "wx", mode: 0o600 });
}

export function readIgnored(root, meta) {
  const text = readRegularFile(ignoredPath(root, meta), MAX_IGNORED_BYTES);
  const parsed = text === null ? null : parseJsonObject(text);
  return parsed?.ok ? parsed.value : {};
}

export function baseOf(meta) {
  const base = meta.landed?.tree ?? meta.tree;
  if (![base, meta.tree, meta.base].every(isObjectId)) {
    throw new LaneError(
      `the record of lane ${meta.lane} holds no base commit; drop it with --force and open it again`,
    );
  }
  return base;
}
