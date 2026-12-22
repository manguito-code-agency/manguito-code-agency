import { existsSync, lstatSync } from "node:fs";
import { join, resolve } from "node:path";
import { commentOptions, counts, inScope } from "./gates/comments.mjs";
import { SCANNED_PATHSPECS, scanText, styleOf } from "./comments-scan.mjs";
import { findWorkspace, loadKitSafe } from "./config.mjs";
import { runGit, runGitNoFilters } from "../git/repo.mjs";
import { laneChanges } from "../lanes/comments.mjs";
import { findLane } from "../lanes/paths.mjs";
import { readRegularFile } from "./regular-file.mjs";

const BASE_CANDIDATES = [
  "origin/HEAD",
  "origin/main",
  "origin/master",
  "main",
  "master",
];

function defaultBase(repo) {
  for (const candidate of BASE_CANDIDATES) {
    const found = runGit(repo, ["merge-base", "HEAD", candidate]);
    if (found.ok) return found.out.trim();
  }
  return "HEAD";
}

const MAX_FILE_BYTES = 8 * 1024 * 1024;

const ESCAPES = { n: "\n", t: "\t", r: "\r", '"': '"', "\\": "\\" };

function unquote(quoted) {
  const bytes = [];
  const body = quoted.slice(1, -1);
  for (let i = 0; i < body.length; i += 1) {
    const char = body[i];
    const octal = /^[0-7]{3}/.exec(body.slice(i + 1, i + 4));
    if (char !== "\\") {
      bytes.push(...Buffer.from(char));
    } else if (octal) {
      bytes.push(Number.parseInt(octal[0], 8));
      i += 3;
    } else {
      bytes.push(...Buffer.from(ESCAPES[body[i + 1]] ?? body[i + 1]));
      i += 1;
    }
  }
  return Buffer.from(bytes).toString("utf8");
}

export function targetFile(raw) {
  const rest = raw.slice(4);
  const path = rest.startsWith('"')
    ? unquote(rest.trimEnd())
    : rest.replace(/\t$/, "");
  return path.startsWith("b/") ? path.slice(2) : null;
}

export function addedLines(diffText) {
  const byFile = new Map();
  let file = null;
  let line = 0;
  let inHunk = false;
  for (const raw of diffText.split("\n")) {
    if (raw.startsWith("diff --git ")) {
      file = null;
      inHunk = false;
    } else if (raw.startsWith("@@")) {
      const match = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(raw);
      line = match ? Number(match[1]) : 0;
      inHunk = true;
    } else if (!inHunk && raw.startsWith("+++ ")) {
      file = targetFile(raw);
      if (file && !byFile.has(file)) byFile.set(file, new Set());
    } else if (inHunk && file && raw.startsWith("+")) {
      byFile.get(file).add(line);
      line += 1;
    } else if (inHunk && raw.startsWith(" ")) {
      line += 1;
    }
  }
  return byFile;
}

function laneSource(lane, base, limits) {
  const label = base ?? "lane-base";
  const { files, patch } = laneChanges(lane, label, limits);
  const changed = addedLines(patch);
  for (const file of files) changed.set(file, null);
  const { workspace } = lane.meta;
  return { top: lane.dir, workspace, changed, label };
}

function repoSource(repoDir, base, cwd) {
  const toplevel = runGit(repoDir, ["rev-parse", "--show-toplevel"]);
  if (!toplevel.ok) {
    return {
      error: `${repoDir} is not a git repository; run \`mca.mjs gate comments --diff <repo>\``,
    };
  }
  const top = toplevel.out.trim();
  const baseRef = base ?? defaultBase(top);
  const diff = runGitNoFilters(top, [
    "diff",
    "--ignore-submodules=all",
    "-U0",
    "--no-color",
    "--no-ext-diff",
    "--no-textconv",
    "--text",
    "--end-of-options",
    baseRef,
    "--",
    ...SCANNED_PATHSPECS,
  ]);
  if (!diff.ok) return { error: diff.err };
  const changed = addedLines(diff.out);
  const untracked = runGit(top, [
    "ls-files",
    "-z",
    "--others",
    "--exclude-standard",
  ]);
  if (!untracked.ok) return { error: untracked.err };
  for (const file of untracked.out.split("\0").filter(Boolean)) {
    changed.set(file, null);
  }
  const workspace = findWorkspace([top, cwd]);
  return { top, workspace, changed, label: baseRef };
}

function changesOf(repoDir, base, { cwd, env, timeoutMs }) {
  try {
    const lane = findLane(repoDir);
    return lane === null
      ? repoSource(repoDir, base, cwd)
      : laneSource(lane, base, { env, timeoutMs });
  } catch (error) {
    if (error.name !== "LaneError") throw error;
    return { error: error.message };
  }
}

export function diffComments({
  repo,
  base,
  cwd = process.cwd(),
  env = process.env,
  timeoutMs,
}) {
  const repoDir = resolve(cwd, repo ?? ".");
  if (!existsSync(repoDir)) {
    return { code: 2, out: `gate comments: no such folder: ${repoDir}\n` };
  }
  if (base !== undefined && base !== null && base.startsWith("-")) {
    return {
      code: 2,
      out: `gate comments: the base ref must not start with a dash: ${base}\n`,
    };
  }
  const source = changesOf(repoDir, base ?? undefined, { cwd, env, timeoutMs });
  if (source.error !== undefined) {
    return { code: 2, out: `gate comments: ${source.error}\n` };
  }
  const { top, workspace, changed } = source;
  const kit = workspace ? loadKitSafe(workspace) : null;
  const options = commentOptions(kit?.gates?.comments);
  const findings = [];
  let checked = 0;
  for (const [file, lines] of changed) {
    const abs = join(top, file);
    if (!inScope(file, options, { checkInclude: false })) continue;
    const stat = lstatSync(abs, { throwIfNoEntry: false });
    if (stat === undefined || !stat.isFile()) continue;
    const text = readRegularFile(abs, MAX_FILE_BYTES);
    if (text === null) continue;
    checked += 1;
    for (const item of scanText(
      text,
      { style: styleOf(file), jsdoc: options.jsdoc },
      lines,
    )) {
      findings.push({ ...item, file });
    }
  }
  const label =
    source.label.length === 40 ? source.label.slice(0, 10) : source.label;
  if (findings.length === 0) {
    return {
      code: 0,
      out: `gate comments: clean, ${checked} changed file(s) checked vs ${label}\n`,
    };
  }
  const total = counts(findings);
  const shown = findings
    .slice(0, 10)
    .map(
      (item) =>
        `  ${item.file}:${item.line}  [${item.kind}] ${item.text.slice(0, 100)}`,
    );
  if (findings.length > 10) shown.push(`  and ${findings.length - 10} more`);
  return {
    code: 1,
    out: `gate comments: ${total.comments} comment(s), ${total.casts} cast(s) vs ${label}. Delete each comment, give each cast a real type, or name a survivor in your report with why it earns its place.\n${shown.join("\n")}\n`,
  };
}
