import { lstatSync } from "node:fs";
import { basename, join } from "node:path";
import { diffComments, targetFile } from "../hooks/diff.mjs";
import { readRegularFile } from "../hooks/regular-file.mjs";
import { findSecret } from "../hooks/secrets.mjs";
import { stripUnprintable } from "../printable.mjs";
import { emptyTree, hasCommits, runGitNoFilters } from "./repo.mjs";

const MIB = 1024 * 1024;
const REFUSE_BYTES = 50 * MIB;
const WARN_BYTES = 10 * MIB;
const UNTRACKED_READ_BYTES = MIB;
const MAX_LISTED = 8;
const MAX_FILES_READ = 500;
const SECRET_SUFFIXES = [".pem", ".key", ".p12", ".pfx"];
const SECRET_PREFIXES = ["id_rsa", "id_ed25519"];
const ENV_TEMPLATES = [".example", ".sample", ".template"];

function result(verdict, check, detail, more = []) {
  return { verdict, check, detail, more };
}

function named(paths) {
  return paths.map((path) => stripUnprintable(path)).join(", ");
}

export function isSecretName(path) {
  const name = basename(path).toLowerCase();
  if (name === ".env" || name.startsWith(".env.")) {
    return !ENV_TEMPLATES.some((suffix) => name.endsWith(suffix));
  }
  if (SECRET_SUFFIXES.some((suffix) => name.endsWith(suffix))) return true;
  return SECRET_PREFIXES.some((prefix) => name.startsWith(prefix));
}

export function parseStatus(text) {
  const parts = text.split("\0");
  const entries = [];
  for (let at = 0; at < parts.length; at += 1) {
    const raw = parts[at];
    if (raw.length < 4) continue;
    const x = raw[0];
    const y = raw[1];
    const entry = { x, y, path: raw.slice(3) };
    entries.push(entry);
    if (x === "R" || x === "C" || y === "R" || y === "C") at += 1;
    if (x === "R" || y === "R") entry.from = parts[at];
  }
  return entries;
}

function isDeleted(entry) {
  if (entry.x === "A" || entry.y === "A") return false;
  return entry.x === "D" || entry.y === "D";
}

export function changedFiles(repo) {
  const status = runGitNoFilters(repo, [
    "status",
    "--porcelain=v1",
    "--ignore-submodules=all",
    "-z",
    "--untracked-files=all",
  ]);
  if (!status.ok) return { error: status.err, entries: [] };
  return { error: null, entries: parseStatus(status.out) };
}

export function filesCheck(entries) {
  const secret = entries.filter(
    (entry) => !isDeleted(entry) && isSecretName(entry.path),
  );
  if (secret.length > 0) {
    const paths = secret.slice(0, MAX_LISTED).map((entry) => entry.path);
    return result(
      "refuse",
      "files",
      `secret-named file changed: ${named(paths)}`,
    );
  }
  if (entries.length === 0) return result("warn", "files", "nothing to commit");
  const shown = entries.slice(0, MAX_LISTED).map((entry) => entry.path);
  const rest = entries.length > MAX_LISTED ? ", ..." : "";
  return result(
    "ok",
    "files",
    `${entries.length} changed or untracked: ${named(shown)}${rest}`,
  );
}

export function sizeCheck(repo, entries) {
  const refuse = [];
  const warn = [];
  for (const entry of entries.slice(0, MAX_FILES_READ)) {
    let stat;
    try {
      stat = lstatSync(join(repo, entry.path));
    } catch {
      continue;
    }
    if (!stat.isFile()) continue;
    if (stat.size > REFUSE_BYTES) refuse.push(entry.path);
    else if (stat.size > WARN_BYTES) warn.push(entry.path);
  }
  if (refuse.length > 0) {
    return result("refuse", "size", `over 50 MB: ${named(refuse)}`);
  }
  if (warn.length > 0) {
    return result("warn", "size", `over 10 MB: ${named(warn)}`);
  }
  return result("ok", "size", "no file over 10 MB");
}

function addedContent(diffText) {
  const byFile = new Map();
  let file = null;
  let inHunk = false;
  for (const raw of diffText.split("\n")) {
    if (raw.startsWith("diff --git ")) {
      file = null;
      inHunk = false;
    } else if (raw.startsWith("@@")) {
      inHunk = true;
    } else if (!inHunk && raw.startsWith("+++ ")) {
      file = targetFile(raw);
    } else if (inHunk && file !== null && raw.startsWith("+")) {
      const lines = byFile.get(file) ?? [];
      lines.push(raw.slice(1));
      byFile.set(file, lines);
    }
  }
  return byFile;
}

function trackedSecrets(repo) {
  const base = hasCommits(repo) ? "HEAD" : emptyTree(repo);
  if (base === null) return { error: "cannot read the repository" };
  const diff = runGitNoFilters(repo, [
    "diff",
    base,
    "--ignore-submodules=all",
    "-U0",
    "--no-color",
    "--no-ext-diff",
    "--no-textconv",
    "--no-renames",
  ]);
  if (!diff.ok) return { error: diff.err };
  const found = [];
  for (const [file, lines] of addedContent(diff.out)) {
    const label = findSecret(lines.join("\n"), file);
    if (label !== null) found.push({ file, label });
  }
  return { error: null, found };
}

function untrackedSecrets(repo, entries) {
  const found = [];
  const untracked = entries.filter((entry) => entry.x === "?");
  for (const entry of untracked.slice(0, MAX_FILES_READ)) {
    const abs = join(repo, entry.path);
    let stat;
    try {
      stat = lstatSync(abs);
    } catch {
      continue;
    }
    if (!stat.isFile() || stat.size > UNTRACKED_READ_BYTES) continue;
    const text = readRegularFile(abs, UNTRACKED_READ_BYTES);
    if (text === null) continue;
    const label = findSecret(text, entry.path);
    if (label !== null) found.push({ file: entry.path, label });
  }
  return found;
}

export function secretsCheck(repo, entries) {
  const tracked = trackedSecrets(repo);
  if (tracked.error !== null) {
    return result(
      "refuse",
      "secrets",
      `cannot scan the diff: ${tracked.error}`,
    );
  }
  const found = [...tracked.found, ...untrackedSecrets(repo, entries)];
  if (found.length === 0) return result("ok", "secrets", "none found");
  const list = found
    .slice(0, MAX_LISTED)
    .map(
      (item) =>
        `${stripUnprintable(item.file)} (${stripUnprintable(item.label)})`,
    );
  return result(
    "refuse",
    "secrets",
    `looks like a secret in ${list.join(", ")}`,
  );
}

export function commentsCheck(repo, workspace, base, severity) {
  const outcome = diffComments({ repo, base, cwd: workspace });
  const [first, ...rest] = outcome.out.trimEnd().split("\n");
  const detail = stripUnprintable(first);
  if (outcome.code === 0) return result("ok", "comments", detail);
  if (outcome.code === 2) return result("warn", "comments", detail);
  return result(
    severity,
    "comments",
    detail,
    rest.map((line) => stripUnprintable(line)),
  );
}
