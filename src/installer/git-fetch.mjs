import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import { InstallerError } from "./confine.mjs";
import { byName } from "../../payload/core/lib/digest.mjs";

const REPO_PART_RE = /^[A-Za-z0-9_.-]+$/;
export const PATH_PART_RE = /^[A-Za-z0-9_.-]+$/;
const COMMIT_RE = /^[0-9a-f]{40}$/;
const HARD_MAX_FILES = 8000;
const HARD_MAX_BYTES = 256 * 1024 * 1024;
const RELEASE_REF_RE =
  /^([0-9a-f]{40})\trefs\/tags\/(v\d+\.\d+\.\d+)(\^\{\})?$/;
const LISTING_BYTES = 8 * 1024 * 1024;

export function invalid(message) {
  return new InstallerError("SKILL_INVALID", message);
}

export function validateRepo(repo) {
  const parts = typeof repo === "string" ? repo.split("/") : [];
  const ok =
    parts.length === 2 &&
    parts.every(
      (part) => REPO_PART_RE.test(part) && part !== "." && part !== "..",
    );
  if (!ok) throw invalid(`Invalid repo (expected owner/repo): ${String(repo)}`);
  return repo;
}

export function validatePath(path, { allowEmpty = false } = {}) {
  if (typeof path !== "string") throw invalid("Invalid skill path");
  if (path === "") {
    if (allowEmpty) return path;
    throw invalid("Skill path must not be empty");
  }
  const parts = path.split("/");
  const ok = parts.every(
    (part) => PATH_PART_RE.test(part) && part !== "." && part !== "..",
  );
  if (!ok) throw invalid(`Invalid skill path: ${path}`);
  return path;
}

export function validateCommit(commit) {
  if (typeof commit !== "string" || !COMMIT_RE.test(commit)) {
    throw invalid(`Invalid commit (expected 40 hex): ${String(commit)}`);
  }
  return commit;
}

export function validateLimits(limits, name = "skill") {
  if (limits === undefined || limits === null) return null;
  const ok =
    typeof limits === "object" &&
    Number.isInteger(limits.maxFiles) &&
    Number.isInteger(limits.maxBytes) &&
    limits.maxFiles > 0 &&
    limits.maxBytes > 0 &&
    limits.maxFiles <= HARD_MAX_FILES &&
    limits.maxBytes <= HARD_MAX_BYTES;
  if (!ok) throw invalid(`Invalid size limits for ${name}`);
  return { maxFiles: limits.maxFiles, maxBytes: limits.maxBytes };
}

function fetchFailed(repo, commit, detail) {
  return new InstallerError(
    "FETCH_FAILED",
    `Could not fetch ${repo}${commit ? `@${commit.slice(0, 8)}` : ""}: ${detail}`,
  );
}

const execFileAsync = promisify(execFile);

async function runGit(
  git,
  args,
  { cwd, env, timeoutMs, input, encoding = "utf8", maxBuffer },
) {
  try {
    const pending = execFileAsync(git, args, {
      cwd,
      env,
      encoding,
      timeout: timeoutMs,
      ...(maxBuffer === undefined ? {} : { maxBuffer }),
    });
    pending.child.stdin?.end(input);
    const { stdout } = await pending;
    return stdout;
  } catch (error) {
    if (error.code === "ENOENT") {
      throw new InstallerError("GIT_MISSING", "git is not installed");
    }
    const detail = String(error.stderr ?? error.message)
      .trim()
      .split("\n")[0];
    throw new InstallerError("GIT_FAILED", detail);
  }
}

function collectFetched(root, path, limits) {
  const base = path === "" ? root : join(root, ...path.split("/"));
  if (!existsSync(base) || !lstatSync(base).isDirectory()) {
    throw new InstallerError(
      "SKILL_PATH_MISSING",
      `Path ${path || "(root)"} is not a folder in the fetched commit`,
    );
  }
  const files = [];
  let total = 0;
  const visit = (relativeDir) => {
    for (const entry of readdirSync(join(base, relativeDir), {
      withFileTypes: true,
    })) {
      if (entry.name === ".git" && relativeDir === "") continue;
      const rel = posix.join(relativeDir, entry.name);
      const abs = join(base, rel);
      const stat = lstatSync(abs);
      if (stat.isSymbolicLink()) continue;
      if (stat.isDirectory()) visit(rel);
      else if (stat.isFile()) {
        total += stat.size;
        if (files.length >= limits.maxFiles || total > limits.maxBytes) {
          throw new InstallerError(
            "SKILL_TOO_LARGE",
            "Skill exceeds the file count or size limit",
          );
        }
        files.push({
          path: rel,
          content: readFileSync(abs),
          executable: (stat.mode & 0o111) !== 0,
        });
      }
    }
  };
  visit("");
  return files.sort((a, b) => byName(a.path, b.path));
}

function parseTags(listing) {
  const found = new Map();
  for (const line of listing.split("\n")) {
    const match = RELEASE_REF_RE.exec(line);
    if (match === null) continue;
    const [, commit, tag, peeled] = match;
    if (peeled !== undefined || !found.has(tag)) found.set(tag, commit);
  }
  return [...found].map(([tag, commit]) => ({ tag, commit }));
}

function parseTree(listing) {
  return listing
    .split("\0")
    .filter((record) => record !== "")
    .map((record) => {
      const tab = record.indexOf("\t");
      const [mode, type, object, size] = record.slice(0, tab).split(/ +/);
      return {
        path: record.slice(tab + 1),
        mode,
        type,
        object,
        size: type === "blob" ? Number(size) : 0,
      };
    });
}

function splitBatch(output, entries) {
  let at = 0;
  return entries.map((entry) => {
    const headerEnd = output.indexOf(10, at);
    const header = output.subarray(at, headerEnd).toString("utf8");
    if (header !== `${entry.object} blob ${entry.size}`) {
      throw new InstallerError("GIT_FAILED", "unexpected object listing");
    }
    const start = headerEnd + 1;
    at = start + entry.size + 1;
    return { ...entry, content: output.subarray(start, start + entry.size) };
  });
}

export function createGitFetcher({
  git = "git",
  remoteBase = "https://github.com/",
  protocols = "https",
  tmpRoot = tmpdir(),
  timeoutMs = 120_000,
  limits = { maxFiles: 500, maxBytes: 8 * 1024 * 1024 },
} = {}) {
  const env = {
    ...process.env,
    GIT_TERMINAL_PROMPT: "0",
    GIT_ALLOW_PROTOCOL: protocols,
  };
  const localEnv = { ...env, GIT_ALLOW_PROTOCOL: "file" };
  const remote = (repo) => `${remoteBase}${repo}.git`;

  function source({ repo, dir }) {
    if (dir !== undefined) return { label: dir, url: dir, env: localEnv };
    validateRepo(repo);
    return { label: repo, url: remote(repo), env };
  }

  async function reporting(label, commit, work) {
    try {
      return await work();
    } catch (error) {
      if (error.code === "GIT_FAILED") {
        throw fetchFailed(label, commit, error.message);
      }
      throw error;
    }
  }

  async function inTemp(work) {
    const dir = mkdtempSync(join(tmpRoot, "mca-fetch-"));
    try {
      return await work(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  function listRemote(from, args) {
    return reporting(from.label, null, () =>
      runGit(git, ["ls-remote", ...args], {
        cwd: tmpRoot,
        env: from.env,
        timeoutMs,
        maxBuffer: LISTING_BYTES,
      }),
    );
  }

  return {
    async fetch({ repo, path, commit, limits: override = null }) {
      validateRepo(repo);
      validatePath(path, { allowEmpty: true });
      validateCommit(commit);
      return inTemp((dir) =>
        reporting(repo, commit, async () => {
          const run = (args) => runGit(git, args, { cwd: dir, env, timeoutMs });
          await run(["init", "-q", "--template="]);
          await run(["remote", "add", "origin", remote(repo)]);
          if (path !== "")
            await run(["sparse-checkout", "set", "--no-cone", `/${path}`]);
          await run([
            "fetch",
            "-q",
            "--depth",
            "1",
            "--filter=blob:none",
            "origin",
            commit,
          ]);
          await run([
            "-c",
            "core.symlinks=false",
            "checkout",
            "-q",
            "--detach",
            "FETCH_HEAD",
          ]);
          return collectFetched(
            dir,
            path,
            validateLimits(override, repo) ?? limits,
          );
        }),
      );
    },
    async head(target) {
      const from = source(target);
      const out = await listRemote(from, [from.url, "HEAD"]);
      return validateCommit(out.split(/\s/)[0]);
    },
    async tags(target) {
      const from = source(target);
      return parseTags(await listRemote(from, ["--tags", from.url]));
    },
    async snapshot({ commit, ...target }) {
      const from = source(target);
      validateCommit(commit);
      return inTemp((dir) =>
        reporting(from.label, commit, async () => {
          const run = (args, options) =>
            runGit(git, args, {
              cwd: dir,
              env: from.env,
              timeoutMs,
              ...options,
            });
          await run(["init", "-q", "--bare", "--template="]);
          await run([
            "fetch",
            "-q",
            "--depth",
            "1",
            "--no-tags",
            from.url,
            commit,
          ]);
          const [found, tree] = (
            await run(["rev-parse", `${commit}^{commit}`, `${commit}^{tree}`])
          ).split("\n");
          if (found !== commit) {
            throw new InstallerError(
              "GIT_FAILED",
              "that object is not a commit",
            );
          }
          const entries = parseTree(
            await run(["ls-tree", "-r", "-z", "-l", "--full-tree", commit], {
              maxBuffer: LISTING_BYTES,
            }),
          );
          const total = entries.reduce((sum, entry) => sum + entry.size, 0);
          if (entries.length > limits.maxFiles || total > limits.maxBytes) {
            throw new InstallerError(
              "PLUGIN_TOO_LARGE",
              "Plugin exceeds the file count or size limit",
            );
          }
          const blobs = entries.filter((entry) => entry.type === "blob");
          const output = await run(["cat-file", "--batch"], {
            input: blobs.map((entry) => `${entry.object}\n`).join(""),
            encoding: "buffer",
            maxBuffer: total + blobs.length * 100 + 1024,
          });
          const filled = new Map(
            splitBatch(output, blobs).map((entry) => [entry.path, entry]),
          );
          return {
            commit,
            tree,
            entries: entries.map((entry) => filled.get(entry.path) ?? entry),
          };
        }),
      );
    },
  };
}
