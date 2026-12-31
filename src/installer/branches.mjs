import { spawn } from "node:child_process";
import { isAbsolute, parse, resolve } from "node:path";
import { clearTimeout, setTimeout } from "node:timers";
import {
  baseIsUnclear,
  currentBranch,
  isBranchName,
  orderBranches,
  remoteBranches,
  remoteDefaultBranch,
  remoteFor,
  runGit,
} from "../../payload/core/lib/git/repo.mjs";

const TIMEOUT_MS = 10_000;
const MAX_ANSWER = 16 * 1024 * 1024;
const PROTOCOLS = ["https", "http", "ssh", "git", "file"];
const PROTOCOL_FLAGS = [
  "-c",
  "protocol.allow=never",
  "-c",
  "protocol.ext.allow=never",
  ...PROTOCOLS.flatMap((name) => ["-c", `protocol.${name}.allow=always`]),
];
const KEPT_GIT_VARIABLES = new Set([
  "GIT_SSH",
  "GIT_SSH_COMMAND",
  "GIT_ASKPASS",
]);
const SCHEME_OR_HOST = /^(?:[a-z][a-z0-9+.-]*:\/\/|[^/\\]{2,}:)/i;
const HEAD_LINE = /^ref: refs\/heads\/(\S+)\tHEAD$/;
const BRANCH_LINE = /^[0-9a-f]+\trefs\/heads\/(\S+)$/;

function networkEnv() {
  const kept = Object.entries(process.env).filter(
    ([name]) =>
      !name.toUpperCase().startsWith("GIT_") || KEPT_GIT_VARIABLES.has(name),
  );
  return { ...Object.fromEntries(kept), GIT_TERMINAL_PROMPT: "0" };
}

function absoluteUrl(repo, url) {
  if (isAbsolute(url) || SCHEME_OR_HOST.test(url)) return url;
  return resolve(repo, url);
}

function matches(lines, pattern) {
  return lines
    .map((line) => pattern.exec(line)?.[1])
    .filter((name) => name !== undefined && isBranchName(name));
}

function remoteAnswer(out) {
  const lines = out.split(/\r?\n/);
  return {
    fallback: matches(lines, HEAD_LINE)[0] ?? null,
    names: matches(lines, BRANCH_LINE),
  };
}

function stop(child) {
  try {
    if (process.platform === "win32") child.kill("SIGKILL");
    else process.kill(-child.pid, "SIGKILL");
  } catch {
    child.kill("SIGKILL");
  }
  child.stdout.destroy();
}

function askRemote(repo, url, timeoutMs) {
  return new Promise((resolve) => {
    const child = spawn(
      "git",
      [...PROTOCOL_FLAGS, "ls-remote", "--symref", "--", url],
      {
        cwd: parse(repo).root,
        env: networkEnv(),
        stdio: ["ignore", "pipe", "ignore"],
        detached: process.platform !== "win32",
        windowsHide: true,
      },
    );
    let out = "";
    const finish = (value) => {
      clearTimeout(timer);
      resolve(value);
    };
    const giveUp = () => {
      stop(child);
      finish(null);
    };
    const timer = setTimeout(giveUp, timeoutMs);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      out += chunk;
      if (out.length > MAX_ANSWER) giveUp();
    });
    child.on("error", () => finish(null));
    child.on("close", (code) => finish(code === 0 ? remoteAnswer(out) : null));
  });
}

function branchSet(remote, fallback, names) {
  return {
    remote,
    fallback,
    names: orderBranches(names, fallback),
    unclear: baseIsUnclear(fallback, names),
  };
}

export function knownBranches(repo) {
  const remote = remoteFor(repo, currentBranch(repo));
  const fallback = remoteDefaultBranch(repo, remote);
  return branchSet(remote, fallback, remoteBranches(repo, remote));
}

export async function findBaseBranches(repo, { timeoutMs = TIMEOUT_MS } = {}) {
  const known = knownBranches(repo);
  const url = runGit(repo, ["remote", "get-url", known.remote]);
  if (!url.ok) return { ...known, problem: "no-remote" };
  const address = absoluteUrl(repo, url.out.trim());
  const asked = await askRemote(repo, address, timeoutMs);
  if (asked === null) return { ...known, problem: "unreachable" };
  const fallback = asked.fallback ?? known.fallback;
  return {
    ...branchSet(known.remote, fallback, asked.names),
    problem: null,
  };
}
