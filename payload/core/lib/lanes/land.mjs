import {
  chmodSync,
  copyFileSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { removeTree } from "../fs-retry.mjs";
import { compileGlob } from "../hooks/glob.mjs";
import { stripUnprintable } from "../printable.mjs";
import { configScripts } from "./filters.mjs";
import { applyPatch, createGit, WRITE_LIMIT_MS } from "./git.mjs";
import { escapingLinks } from "./links.mjs";
import { readPatch } from "./patch.mjs";
import { LaneError, lanesRoot, requireLane, writeMeta } from "./paths.mjs";
import { readOnlyPaths } from "./readonly.mjs";
import { baseOf } from "./record.mjs";
import { withLane } from "./unlanded.mjs";
import { isAbandoned } from "./view.mjs";

const BACKUP_PREFIX = "mca-lane-backup-";
const BACKUP_NAME = /^mca-lane-backup-(\d+)-[A-Za-z0-9]{6}$/;

export function leftBackups(base = tmpdir(), uid = process.getuid?.()) {
  return readdirSync(base)
    .filter((name) => isAbandoned(join(base, name), name, BACKUP_NAME, uid))
    .map((name) => join(base, name));
}

export const listed = (paths, links = new Map()) =>
  paths
    .map((path) => {
      const target = links.has(path) ? ` -> ${links.get(path)}` : "";
      return `  ${stripUnprintable(`${path}${target}`)}`;
    })
    .join("\n");

function outside(changed, touches) {
  if (touches.length === 0) return [];
  const globs = touches.map((glob) => compileGlob(glob.replace(/^\.\//, "")));
  return changed.filter((path) => !globs.some((glob) => glob.test(path)));
}

function statOf(path) {
  try {
    return lstatSync(path);
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
    throw error;
  }
}

function describe(path) {
  const stat = statOf(path);
  if (stat?.isSymbolicLink()) return { link: readlinkSync(path) };
  if (stat?.isFile()) return { mode: stat.mode, bytes: readFileSync(path) };
  return {};
}

function firstMissing(main, rel) {
  const parts = rel.split("/");
  for (let depth = 1; depth < parts.length; depth += 1) {
    if (statOf(join(main, ...parts.slice(0, depth))) === null) return depth;
  }
  return parts.length;
}

function backUp(main, store, changed) {
  return changed.map((rel, index) => {
    const path = join(main, rel);
    const before = describe(path);
    const copy = join(store, String(index));
    if (before.bytes !== undefined) copyFileSync(path, copy);
    return {
      rel,
      path,
      copy,
      mode: before.mode,
      link: before.link,
      missingFrom: firstMissing(main, rel),
    };
  });
}

function unchanged(entry) {
  const now = describe(entry.path);
  if (entry.link !== undefined) return now.link === entry.link;
  if (entry.mode === undefined) return now.mode === undefined && !now.link;
  return now.mode === entry.mode && now.bytes.equals(readFileSync(entry.copy));
}

function pruneCreated(main, { rel, missingFrom }) {
  const parts = rel.split("/");
  for (let depth = parts.length - 1; depth >= missingFrom; depth -= 1) {
    try {
      rmdirSync(join(main, ...parts.slice(0, depth)));
    } catch (error) {
      if (error.code !== "ENOENT") return;
    }
  }
}

function putBack(entry) {
  if (entry.link === undefined && entry.mode === undefined) return;
  mkdirSync(dirname(entry.path), { recursive: true });
  if (entry.link !== undefined) {
    symlinkSync(entry.link, entry.path);
    return;
  }
  copyFileSync(entry.copy, entry.path);
  chmodSync(entry.path, entry.mode & 0o777);
}

function restore(main, backup) {
  const touched = backup.filter((entry) => !unchanged(entry));
  const failed = [];
  const attempt = (entry, step) => {
    try {
      step();
    } catch {
      failed.push(entry.rel);
    }
  };
  for (const entry of touched) {
    attempt(entry, () => {
      if (statOf(entry.path) !== null) rmSync(entry.path, { force: true });
    });
  }
  for (const entry of backup) pruneCreated(main, entry);
  for (const entry of touched) attempt(entry, () => putBack(entry));
  return [...new Set(failed)];
}

function endingOf(bytes) {
  if (bytes.includes(0)) return null;
  const text = bytes.toString("latin1");
  const lines = text.split("\n").length - 1;
  const windows = text.split("\r\n").length - 1;
  if (lines === 0) return null;
  if (windows === 0) return "\n";
  return windows === lines ? "\r\n" : null;
}

function keepEndings(backup, ownEndings) {
  for (const { rel, path, copy, mode } of backup) {
    if (mode === undefined || ownEndings.has(rel)) continue;
    if (statOf(path)?.isFile() !== true) continue;
    const before = endingOf(readFileSync(copy));
    const bytes = readFileSync(path);
    const after = endingOf(bytes);
    if (before === null || after === null || before === after) continue;
    const text = bytes.toString("latin1").replaceAll(after, before);
    writeFileSync(path, text, "latin1");
  }
}

function applyToMain({ main, mainDir, file, changed, ownEndings }) {
  applyPatch(main, file, "--check");
  const store = mkdtempSync(join(tmpdir(), `${BACKUP_PREFIX}${process.pid}-`));
  let keep = false;
  try {
    const list = JSON.stringify({ repo: mainDir, paths: changed });
    writeFileSync(join(store, "paths.json"), list);
    const backup = backUp(mainDir, store, changed);
    try {
      applyPatch(main, file);
      keepEndings(backup, ownEndings);
    } catch (error) {
      const failed = restore(mainDir, backup);
      if (failed.length === 0) throw error;
      keep = true;
      const partial = new LaneError(
        `${error.message}\ncould not restore these paths, originals are numbered in ${store}:\n${listed(failed)}`,
      );
      throw Object.assign(partial, { partial: true });
    }
  } finally {
    if (!keep) removeTree(store);
  }
}

function refusal(reason, paths, links) {
  return new LaneError(
    `refusing to land, ${reason}, nothing was applied:\n${listed(paths, links)}`,
  );
}

function refuseUnsafe(request) {
  const { changed, nested, touches, links, main, mainDir } = request;
  if (nested) {
    throw new LaneError(
      "the lane holds a nested git repository, which cannot be landed; remove it from the lane",
    );
  }
  const fenced = outside(changed, touches);
  if (fenced.length > 0) {
    throw refusal(
      `${fenced.length} path(s) outside the Touches fence (${touches.join(" ")})`,
      fenced,
      links,
    );
  }
  const readOnly = readOnlyPaths(request);
  if (readOnly.length > 0) {
    throw refusal(
      `${readOnly.length} path(s) the guard marks read-only`,
      readOnly,
      links,
    );
  }
  const programs = configScripts(main, mainDir, changed);
  if (programs.length > 0) {
    throw refusal(
      `${programs.length} path(s) a git setting of ${mainDir} would run (filter, diff, merge, fsmonitor or hooks); read them, copy them over by hand, revert them in the lane and land again`,
      programs,
      links,
    );
  }
  const escaping = escapingLinks(request);
  if (escaping.length > 0) {
    throw refusal(
      `${escaping.length} link(s) pointing outside the repository`,
      escaping,
      links,
    );
  }
}

function applyLane({ view, main, mainDir, refs }, request) {
  const { meta, repo, note, writer } = request;
  const base = baseOf(meta);
  const tree = view.snapshot(base);
  const file = view.patch(base, tree);
  if (file === null) return { main: mainDir, changed: [], links: new Map() };
  const patch = readPatch(main, file);
  const { changed, links } = patch;
  const result = { main: mainDir, changed, links };
  refuseUnsafe({ ...request, ...patch, main, mainDir });
  if (main.attempt("rev-parse", "HEAD") !== meta.mainHead) {
    note(`${repo} HEAD moved since the lane opened; applying by content`);
  }
  try {
    const { ownEndings } = patch;
    applyToMain({
      main: writer(mainDir),
      mainDir,
      file,
      changed,
      ownEndings,
    });
  } catch (error) {
    const state = error.partial
      ? "is only partly restored"
      : "is left as it was";
    throw new LaneError(
      `not landed, ${mainDir} ${state}.\n${error.message}\nfiles in the patch:\n${listed(changed, links)}`,
    );
  }
  try {
    view.keep();
    writeMeta(request.root, { ...meta, landed: { tree, head: refs.head } });
  } catch (error) {
    throw new LaneError(
      `the changes ARE in ${mainDir}, but the lane record could not be updated; drop the lane with --force after checking them. ${error.message}`,
    );
  }
  return result;
}

export function landLane(
  { workspace, repo, lane: name, touches = [] },
  { env, note, timeoutMs },
) {
  const root = lanesRoot(workspace, env);
  const { dir, meta, exists } = requireLane(root, repo, name);
  if (!meta.ready || !exists) {
    throw new LaneError(
      `lane ${name} of ${repo} did not finish opening; drop it and open it again`,
    );
  }
  const at = createGit({ env, timeoutMs });
  const writer = createGit({ env, timeoutMs: WRITE_LIMIT_MS });
  const request = { workspace, env, root, meta, repo, touches, note, writer };
  return withLane({ workspace, at, root, dir, meta }, (lane) =>
    applyLane(lane, request),
  );
}
