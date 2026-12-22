import { git } from "../hooks/git.mjs";
import { stripUnprintable } from "../printable.mjs";
import { LaneError } from "./paths.mjs";

const APPLY_ARGS = ["--binary", "--whitespace=nowarn"];
const MAX_ERROR_LINES = 20;
const SETTINGS = [
  "core.hooksPath=/dev/null",
  "core.fsmonitor=false",
  "core.protectHFS=true",
  "core.protectNTFS=true",
  "log.showSignature=false",
  "submodule.recurse=false",
  "diff.ignoreSubmodules=all",
  "commit.gpgsign=false",
  "tag.gpgsign=false",
  "apply.ignoreWhitespace=no",
  "user.name=lane",
  "user.email=lane@localhost",
].flatMap((setting) => ["-c", setting]);

const BASE_TAG = "lane-base";
export const READ_LIMIT_MS = 60_000;
export const WRITE_LIMIT_MS = 600_000;

export function gitEnv(env) {
  const clean = Object.fromEntries(
    Object.entries(env).filter(
      ([key]) => !key.toUpperCase().startsWith("GIT_"),
    ),
  );
  return {
    ...clean,
    GIT_OPTIONAL_LOCKS: "0",
    GIT_TERMINAL_PROMPT: "0",
    GIT_NO_LAZY_FETCH: "1",
    GIT_DEFAULT_REF_FORMAT: "files",
  };
}

function failure(args, error, limit) {
  const slow =
    error.code === "ETIMEDOUT" &&
    `it did not finish within ${limit / 1000} s; a named pipe or a very large file can cause this`;
  const detail = String(slow || error.stderr || error.message)
    .trim()
    .split("\n")
    .slice(0, MAX_ERROR_LINES)
    .map((line) => stripUnprintable(line))
    .join("\n");
  return new LaneError(`git ${args[0]} failed: ${detail}`);
}

export function nulList(text) {
  return text.split("\0").filter(Boolean);
}

export function createGit({ env, timeoutMs = READ_LIMIT_MS }) {
  const childEnv = gitEnv(env);
  return function at(dir, prefix = [], extraEnv = {}) {
    const call = (args, options) => {
      try {
        return git(dir, [...SETTINGS, ...prefix, ...args], {
          env: { ...childEnv, ...extraEnv },
          timeout: timeoutMs,
          killSignal: "SIGKILL",
          ...options,
        });
      } catch (error) {
        throw failure(args, error, timeoutMs);
      }
    };
    const run = (...args) => call(args);
    const feed = (input, ...args) =>
      call(args, { input, stdio: ["pipe", "pipe", "pipe"] });
    const attempt = (...args) => {
      try {
        return run(...args).trim();
      } catch {
        return null;
      }
    };
    return { run, feed, attempt };
  };
}

export function applyPatch(repo, file, ...extra) {
  return repo.run("apply", ...APPLY_ARGS, ...extra, "--", file);
}

export function commitAll(repo, message) {
  repo.run("add", "-A");
  repo.run("commit", "-q", "--no-verify", "--allow-empty", "-m", message);
  repo.run("tag", "-f", BASE_TAG, "HEAD");
}
