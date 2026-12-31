import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveInWorkspace, SafePathError } from "../safe-path.mjs";
import { stripUnprintable } from "../printable.mjs";
import { loadCommitConfig } from "./commit-config.mjs";
import {
  aiAttributionFindings,
  cleanupMessage,
  evaluateMessage,
  fixedExample,
} from "./commit-rules.mjs";
import { recallBase, rememberBase } from "./last-base.mjs";
import {
  baseIsUnclear,
  currentBranch,
  isBranchName,
  isRepoKey,
  orderBranches,
  refExists,
  remoteBranches,
  remoteDefaultBranch,
  remoteFor,
  runGit,
  stripCredentials,
} from "./repo.mjs";
import {
  changedFiles,
  commentsCheck,
  filesCheck,
  secretsCheck,
  sizeCheck,
} from "./worktree.mjs";

export const MODES = ["checkpoint", "draft", "ship", "push"];
export const COMMIT_MODE = "commit";

const coreDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const COMMITLINT_CLI = join("node_modules", "@commitlint", "cli", "cli.js");
const COMMITLINT_TIMEOUT_MS = 20_000;
const COMMITLINT_LINES = 20;
const COMMITLINT_LINE_CHARS = 200;

const DEFAULT_PROTECTED = ["main", "master"];
const IN_PROGRESS = [
  ["MERGE_HEAD", "a merge"],
  ["rebase-merge", "a rebase"],
  ["rebase-apply", "a rebase"],
  ["CHERRY_PICK_HEAD", "a cherry-pick"],
  ["REVERT_HEAD", "a revert"],
  ["BISECT_LOG", "a bisect"],
];
const MAX_COMMITS = 200;
const MAX_LISTED = 5;
const MAX_BRANCHES = 8;
const LOCAL_ONLY = ["checkpoint"];
const GATED = ["ship"];
const REMEMBERS = ["draft", "ship"];

function result(verdict, check, detail, more = []) {
  return { verdict, check, detail: stripUnprintable(detail), more };
}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export class UsageError extends Error {}

export function resolveRepo(workspace, target, cwd) {
  const root = realpathSync.native(workspace);
  const abs = isAbsolute(target) ? resolve(target) : resolve(cwd, target);
  const rel = relative(root, abs);
  if (
    rel === "" ||
    rel === ".." ||
    rel.startsWith(`..${sep}`) ||
    isAbsolute(rel)
  ) {
    throw new UsageError(
      "the repo must be a folder inside the workspace, not the workspace itself",
    );
  }
  let resolved;
  try {
    resolved = resolveInWorkspace(root, rel, { leaf: "self" });
  } catch (error) {
    if (error instanceof SafePathError) throw new UsageError(error.message);
    throw error;
  }
  const stat = lstatSync(resolved, { throwIfNoEntry: false });
  if (stat === undefined || stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new UsageError(`${rel} is not a plain folder in the workspace`);
  }
  const top = runGit(resolved, ["rev-parse", "--show-toplevel"]);
  if (!top.ok || realpathSync.native(top.out.trim()) !== resolved) {
    throw new UsageError(`${rel} is not the top folder of a git repository`);
  }
  return { dir: resolved, key: rel.split(sep).join("/") };
}

function readSettings(kit, key) {
  const git = isObject(kit?.rules?.git) ? kit.rules.git : {};
  const pr = isObject(git.pr) ? git.pr : {};
  const guard = isObject(kit?.gates?.guard) ? kit.gates.guard : {};
  const problems = [];
  const direct = Array.isArray(git.directBranchRepos)
    ? git.directBranchRepos
    : [];
  if (!direct.every(isRepoKey)) {
    problems.push(
      "rules.git.directBranchRepos holds an entry that is not a folder name",
    );
  }
  const byRepo = isObject(pr.baseByRepo) ? pr.baseByRepo : {};
  const baseByRepo = Object.hasOwn(byRepo, key) ? byRepo[key] : "";
  const wanted = [baseByRepo, pr.base ?? ""];
  if (!wanted.every((name) => name === "" || isBranchName(name))) {
    problems.push("rules.git.pr.base or baseByRepo is not a branch name");
  }
  const protectedNames = Array.isArray(guard.protectedBranches)
    ? guard.protectedBranches
    : DEFAULT_PROTECTED;
  return {
    problems,
    direct: direct.includes(key),
    configuredBase: wanted.find((name) => name !== "") ?? "",
    protectedNames: protectedNames.filter((name) => typeof name === "string"),
    commentsOn: kit?.gates?.comments?.enabled !== false,
  };
}

function endsWithoutPullRequest({ settings, branch, fallback }) {
  if (!settings.direct || branch === null) return false;
  return branch === fallback || settings.protectedNames.includes(branch);
}

function resolveBase(request) {
  const { mode, workspace, key, repo, override, settings, remote, branch } =
    request;
  const known = override ?? (settings.configuredBase || null);
  if (known !== null) return { base: known, guarded: known, choices: [] };
  const fallback = remoteDefaultBranch(repo, remote);
  const open = { base: fallback, guarded: fallback, choices: [] };
  if (
    LOCAL_ONLY.includes(mode) ||
    endsWithoutPullRequest({ settings, branch, fallback })
  ) {
    return open;
  }
  const names = remoteBranches(repo, remote);
  if (!baseIsUnclear(fallback, names)) return open;
  const last = recallBase(workspace, key, names);
  if (last !== null && last !== branch) {
    return { base: last, guarded: last, choices: [], recalled: true };
  }
  const choices = orderBranches(names, fallback).slice(0, MAX_BRANCHES);
  return { base: null, guarded: fallback, choices };
}

function inProgressCheck(repo) {
  const dir = runGit(repo, ["rev-parse", "--absolute-git-dir"]);
  if (!dir.ok) return result("refuse", "in-progress", dir.err);
  const gitDir = dir.out.trim();
  const found = IN_PROGRESS.find(([name]) => existsSync(join(gitDir, name)));
  if (found === undefined) return result("ok", "in-progress", "none");
  return result(
    "refuse",
    "in-progress",
    `${found[1]} is in progress; finish or abort it first (a separate request)`,
  );
}

function branchCheck({ mode, branch, base, settings, agreed }) {
  if (agreed !== null && branch !== null && agreed !== branch) {
    return result(
      "refuse",
      "branch",
      `the owner agreed to ${agreed}, but the repo is on ${branch}; ask which one they mean`,
    );
  }
  if (branch === null) {
    return result(
      "refuse",
      "branch",
      "detached HEAD; switch to a task branch first (a separate request)",
    );
  }
  const onBase = base !== null && branch === base;
  if (!settings.protectedNames.includes(branch) && !onBase) {
    return result("ok", "branch", `${branch} (task branch)`);
  }
  if (settings.direct && mode === "draft") {
    return result(
      "warn",
      "branch",
      `${branch} is protected or the base; direct branch repo, so the draft is a local commit only`,
    );
  }
  if (settings.direct) {
    const why = agreed === null ? "direct branch repo" : "the owner said so";
    return result("ok", "branch", `${branch} (${why})`);
  }
  return result(
    "refuse",
    "branch",
    `${branch} is protected or the base branch; when the owner's words already say to work on ${branch}, rerun with --on ${branch}; else ask them one question: on ${branch}, or a new branch (git switch -c <type>/<topic>)`,
  );
}

function unknownBase(choices) {
  const listed =
    choices.length === 0
      ? "no branches of the remote are known here (run git fetch); ask the owner for the branch"
      : `ask the owner which of these the pull request goes into: ${choices.join(", ")}`;
  return `unknown; ${listed}, then rerun with --base <name>; the owner can save it with mca settings`;
}

function baseCheck({ mode, base, choices, recalled }) {
  if (recalled) return result("ok", "base", `${base} (as last time)`);
  if (base !== null) return result("ok", "base", base);
  if (LOCAL_ONLY.includes(mode)) {
    return result(
      "warn",
      "base",
      "unknown; only the protected branch names were checked",
    );
  }
  return result("refuse", "base", unknownBase(choices));
}

function remoteCheck({ repo, remote }) {
  const url = runGit(repo, ["remote", "get-url", "--push", remote]);
  if (!url.ok) return result("refuse", "remote", `no remote named ${remote}`);
  const raw = url.out.trim();
  if (raw === "" || raw.toLowerCase() === "no_push") {
    return result("refuse", "remote", `${remote} has no push URL`);
  }
  const shown = stripCredentials(raw);
  if (shown.credentials) {
    return result(
      "warn",
      "remote",
      `${remote} ${shown.url} (the URL holds credentials; move them to a credential helper)`,
    );
  }
  return result("ok", "remote", `${remote} ${shown.url}`);
}

function behindCheck({ repo, remote, base }) {
  const ref = `refs/remotes/${remote}/${base}`;
  if (!refExists(repo, ref)) {
    return result(
      "warn",
      "base-behind",
      `no ${remote}/${base} ref; run git fetch`,
    );
  }
  const count = runGit(repo, ["rev-list", "--count", `HEAD..${ref}`]);
  const behind = Number.parseInt(count.out, 10);
  if (!count.ok || !Number.isInteger(behind)) {
    return result("warn", "base-behind", "could not count");
  }
  if (behind === 0)
    return result("ok", "base-behind", `up to date with ${remote}/${base}`);
  return result(
    "warn",
    "base-behind",
    `${behind} commit(s) on ${remote}/${base} are not in this branch`,
  );
}

function configFor(repo, kit) {
  return loadCommitConfig({ repoDir: repo, kit, coreDir });
}

function evaluateWith(config, message) {
  const rules = config.kind === "static" ? config.rules : null;
  return evaluateMessage(message, {
    rules,
    defaultIgnores: config.defaultIgnores,
    noAi: config.noAi,
  });
}

function unpushedRange({ repo, remote, branch, base }) {
  const own = `refs/remotes/${remote}/${branch}`;
  if (refExists(repo, own)) return `${own}..HEAD`;
  const baseRef = `refs/remotes/${remote}/${base}`;
  if (refExists(repo, baseRef)) return `${baseRef}..HEAD`;
  return null;
}

function messagesCheck({ repo, remote, branch, base, kit }) {
  const config = configFor(repo, kit);
  if (config.kind === "unreadable") {
    return result(
      "refuse",
      "messages",
      "the kit's commit template is unreadable",
    );
  }
  if (config.rules === null && !config.noAi && config.kind === "static") {
    return result("ok", "messages", "no message rules apply");
  }
  const range = unpushedRange({ repo, remote, branch, base });
  if (range === null) {
    return result(
      "warn",
      "messages",
      `no ${remote}/${branch} or ${remote}/${base} ref to compare with; run git fetch`,
    );
  }
  const log = runGit(repo, [
    "log",
    "--no-show-signature",
    "-z",
    `--max-count=${MAX_COMMITS}`,
    "--format=%H%x1f%B",
    range,
  ]);
  if (!log.ok)
    return result("refuse", "messages", `cannot read the commits: ${log.err}`);
  const bad = [];
  let count = 0;
  for (const record of log.out.split("\0").filter((item) => item !== "")) {
    const split = record.indexOf("\x1f");
    const sha = record.slice(0, split).trim().slice(0, 8);
    const message = record.slice(split + 1);
    count += 1;
    const problems = evaluateWith(config, message)
      .findings.filter((finding) => finding.level === 2)
      .map((finding) => finding.rule);
    if (problems.length > 0) {
      const subject = message.split("\n")[0].trim().slice(0, 72);
      bad.push(`${sha} ${subject}: ${problems.join(", ")}`);
    }
  }
  if (bad.length === 0) {
    return result("ok", "messages", `${count} commit(s) checked`);
  }
  const shown = bad.slice(0, MAX_LISTED);
  const rest =
    bad.length > MAX_LISTED ? [`  and ${bad.length - MAX_LISTED} more`] : [];
  return result(
    "refuse",
    "messages",
    `${bad.length} commit(s) break the message rules`,
    [...shown.map((line) => `  ${stripUnprintable(line)}`), ...rest],
  );
}

function mergeBaseOf(repo, remote, base) {
  if (base === null) return undefined;
  for (const ref of [`refs/remotes/${remote}/${base}`, `refs/heads/${base}`]) {
    const merge = runGit(repo, ["merge-base", "HEAD", ref]);
    if (merge.ok) return merge.out.trim();
  }
  return undefined;
}

function worktreeChecks({ mode, repo, workspace, base, remote, settings }) {
  const status = changedFiles(repo);
  if (status.error !== null) {
    return [
      result("refuse", "files", `cannot read the status: ${status.error}`),
    ];
  }
  const checks = [
    filesCheck(status.entries),
    secretsCheck(repo, status.entries),
    sizeCheck(repo, status.entries),
  ];
  if (!settings.commentsOn) {
    checks.push(result("ok", "comments", "gates.comments is off"));
    return checks;
  }
  const severity = GATED.includes(mode) ? "refuse" : "warn";
  checks.push(
    commentsCheck(repo, workspace, mergeBaseOf(repo, remote, base), severity),
  );
  return checks;
}

export function runChecks({
  workspace,
  repo,
  mode,
  kit,
  baseOverride = null,
  agreed = null,
}) {
  const settings = readSettings(kit, repo.key);
  if (settings.problems.length > 0) {
    return settings.problems.map((problem) =>
      result("refuse", "config", problem),
    );
  }
  const branch = currentBranch(repo.dir);
  if (agreed !== null && agreed === branch) settings.direct = true;
  const remote = remoteFor(repo.dir, branch);
  const { base, guarded, choices, recalled } = resolveBase({
    mode,
    workspace,
    key: repo.key,
    repo: repo.dir,
    override: baseOverride,
    settings,
    remote,
    branch,
  });
  const context = {
    mode,
    repo: repo.dir,
    workspace,
    branch,
    base,
    choices,
    recalled,
    remote,
    settings,
    agreed,
    kit,
  };
  const checks = [
    branchCheck({ ...context, base: guarded }),
    baseCheck(context),
    inProgressCheck(repo.dir),
  ];
  if (mode !== "checkpoint") checks.push(remoteCheck(context));
  if (mode !== "push") checks.push(...worktreeChecks(context));
  if (mode === "push" && branch !== null && base !== null) {
    checks.push(messagesCheck(context));
  }
  if (mode !== "checkpoint" && base !== null) checks.push(behindCheck(context));
  const answered =
    REMEMBERS.includes(mode) &&
    baseOverride !== null &&
    settings.configuredBase === "";
  if (answered && !hasRefusal(checks)) {
    rememberBase({
      workspace,
      key: repo.key,
      repo: repo.dir,
      remote,
      base: baseOverride,
    });
  }
  return checks;
}

export function formatChecks(checks) {
  const lines = [];
  for (const check of checks) {
    lines.push(`${check.verdict} ${check.check}: ${check.detail}`);
    lines.push(...check.more);
  }
  return lines;
}

export function hasRefusal(checks) {
  return checks.some((check) => check.verdict === "refuse");
}

function firstLines(text) {
  return text
    .split("\n")
    .map((line) => stripUnprintable(line).trimEnd())
    .filter((line) => line !== "")
    .slice(0, COMMITLINT_LINES)
    .map((line) => line.slice(0, COMMITLINT_LINE_CHARS));
}

function installedCommitlint(repo) {
  const candidate = join(repo, COMMITLINT_CLI);
  if (lstatSync(candidate, { throwIfNoEntry: false }) === undefined) {
    return null;
  }
  try {
    const real = realpathSync.native(candidate);
    const root = realpathSync.native(repo);
    const rel = relative(root, real);
    if (rel === "" || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
      return null;
    }
    return lstatSync(real).isFile() ? real : null;
  } catch {
    return null;
  }
}

function commitsOwnModules(repo) {
  const tracked = runGit(repo, [
    "ls-files",
    "--error-unmatch",
    "--",
    COMMITLINT_CLI.split(sep).join("/"),
  ]);
  if (tracked.ok) return true;
  return !runGit(repo, ["check-ignore", "-q", "node_modules"]).ok;
}

function repoCommitlintCheck(repo, messageFile, config, timeoutMs, key) {
  const cli = installedCommitlint(repo);
  if (cli === null) {
    return [
      result(
        "warn",
        "commit",
        `${config.label} is code and commitlint is not installed in the repo; run the repo's install first`,
      ),
    ];
  }
  if (commitsOwnModules(repo)) {
    return [
      result(
        "refuse",
        "commit",
        `${key} commits its own node_modules; commitlint not run — ask the owner`,
      ),
    ];
  }
  const run = spawnSync(
    process.execPath,
    [cli, "--edit", messageFile, "--cwd", repo],
    {
      cwd: repo,
      shell: false,
      timeout: timeoutMs,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    },
  );
  if (run.error !== undefined && run.error.code === "ETIMEDOUT") {
    return [
      result(
        "refuse",
        "commit",
        `the repo's commitlint did not finish in ${Math.round(timeoutMs / 1000)} s`,
      ),
    ];
  }
  if (run.status === 0) {
    return [result("ok", "commit", "checked by the repo's commitlint")];
  }
  const lines = firstLines(`${run.stdout ?? ""}\n${run.stderr ?? ""}`);
  const [head = "the repo's commitlint refused the message", ...rest] = lines;
  return [
    result(
      "refuse",
      "commit",
      head,
      rest.map((line) => `  ${line}`),
    ),
  ];
}

function findingChecks(message, config, evaluated) {
  const rules = config.kind === "static" ? config.rules : null;
  const refused = evaluated.findings.filter((finding) => finding.level === 2);
  const checks = evaluated.findings.map((finding) => {
    const verdict = finding.level === 2 ? "refuse" : "warn";
    return result(verdict, "commit", `${finding.rule} — ${finding.text}`);
  });
  if (refused.length > 0) {
    const index = checks.findIndex((check) => check.verdict === "refuse");
    const example = fixedExample(message, rules);
    checks[index].more.push(
      `  rules from ${config.label}; fixed example: ${stripUnprintable(example)}`,
    );
  }
  return checks;
}

export function commitCheck({
  repo,
  kit,
  text,
  messageFile,
  timeoutMs = COMMITLINT_TIMEOUT_MS,
}) {
  const config = configFor(repo.dir, kit);
  if (config.kind === "unreadable") {
    return [
      result("refuse", "commit", "the kit's commit template is unreadable"),
    ];
  }
  const message = cleanupMessage(text, { mode: "whitespace" });
  const notes = config.notes.map((note) => result("warn", "commit", note));
  if (config.kind === "code") {
    const ai = config.noAi ? aiAttributionFindings(message) : [];
    if (ai.length > 0) {
      const found = {
        findings: ai,
      };
      return [...notes, ...findingChecks(message, config, found)];
    }
    return [
      ...notes,
      ...repoCommitlintCheck(
        repo.dir,
        messageFile,
        config,
        timeoutMs,
        repo.key,
      ),
    ];
  }
  const evaluated = evaluateWith(config, message);
  if (evaluated.findings.length === 0) {
    const source =
      config.rules === null ? "the AI-attribution rule" : config.label;
    return [...notes, result("ok", "commit", `follows ${source}`)];
  }
  return [...notes, ...findingChecks(message, config, evaluated)];
}
