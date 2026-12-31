import { git } from "../hooks/git.mjs";
import { stripUnprintable } from "../printable.mjs";

const TIMEOUT_MS = 10_000;
const MAX_OUTPUT = 64 * 1024 * 1024;
const BRANCH_NAME = /^[A-Za-z0-9._][A-Za-z0-9._/-]{0,199}$/;
const REMOTE_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,99}$/;
const REPO_KEY = /^[A-Za-z0-9._-]{1,100}$/;
const HARDENING = [
  "-c",
  "core.fsmonitor=false",
  "-c",
  "protocol.allow=never",
  "-c",
  "log.showSignature=false",
  "-c",
  "core.sshCommand=",
  "-c",
  "diff.external=",
];
const EMPTY_TREE_INPUT = { input: "", stdio: ["pipe", "pipe", "pipe"] };

export function isBranchName(name) {
  return (
    typeof name === "string" &&
    BRANCH_NAME.test(name) &&
    !name.includes("..") &&
    !name.includes("//") &&
    !name.endsWith("/") &&
    !name.endsWith(".lock")
  );
}

export function isRemoteName(name) {
  return typeof name === "string" && REMOTE_NAME.test(name);
}

export function isRepoKey(name) {
  return typeof name === "string" && REPO_KEY.test(name) && name !== "..";
}

function cleanEnv() {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!key.toUpperCase().startsWith("GIT_")) env[key] = value;
  }
  env.GIT_OPTIONAL_LOCKS = "0";
  env.GIT_TERMINAL_PROMPT = "0";
  env.GIT_NO_LAZY_FETCH = "1";
  env.GIT_NO_REPLACE_OBJECTS = "1";
  env.GIT_GRAFT_FILE = "/dev/null";
  return env;
}

export function runGit(repo, args, options = {}) {
  try {
    const out = git(repo, [...HARDENING, ...args], {
      timeout: TIMEOUT_MS,
      maxBuffer: MAX_OUTPUT,
      env: cleanEnv(),
      ...options,
    });
    return { ok: true, out, err: "" };
  } catch (error) {
    const err = String(error.stderr ?? error.message)
      .trim()
      .split("\n")[0];
    return { ok: false, out: "", err: stripUnprintable(err) };
  }
}

const MAX_FILTER_DRIVERS = 16;
const FILTER_DRIVER = /^[A-Za-z0-9._-]{1,100}$/;

function filterDrivers(repo) {
  const keys = runGit(repo, [
    "config",
    "--name-only",
    "-z",
    "--get-regexp",
    "^filter\\.",
  ]);
  if (!keys.ok) return keys.err === "" ? { ok: true, names: [] } : keys;
  const names = new Set();
  for (const key of keys.out.split("\0").filter(Boolean)) {
    const rest = key.slice("filter.".length);
    const dot = rest.lastIndexOf(".");
    if (dot >= 0) names.add(rest.slice(0, dot));
  }
  return { ok: true, names: [...names] };
}

export function runGitNoFilters(repo, args, options = {}) {
  const drivers = filterDrivers(repo);
  if (!drivers.ok) return drivers;
  if (drivers.names.length > MAX_FILTER_DRIVERS) {
    return {
      ok: false,
      out: "",
      err: `this repository configures more than ${MAX_FILTER_DRIVERS} filter drivers; the kit will not run git over it`,
    };
  }
  const neutral = ["-c", "core.hooksPath=/dev/null"];
  for (const name of drivers.names) {
    if (!FILTER_DRIVER.test(name)) {
      return {
        ok: false,
        out: "",
        err: "this repository configures a filter driver with an unusual name; the kit will not run git over it",
      };
    }
    for (const variable of ["clean", "smudge", "process"]) {
      neutral.push("-c", `filter.${name}.${variable}=`);
    }
    neutral.push("-c", `filter.${name}.required=false`);
  }
  return runGit(repo, [...neutral, ...args], options);
}

export function emptyTree(repo) {
  const result = runGit(repo, ["hash-object", "-t", "tree", "--stdin"], {
    ...EMPTY_TREE_INPUT,
  });
  return result.ok ? result.out.trim() : null;
}

export function hasCommits(repo) {
  return runGit(repo, ["rev-parse", "--verify", "-q", "HEAD"]).ok;
}

export function currentBranch(repo) {
  const result = runGit(repo, ["symbolic-ref", "--short", "-q", "HEAD"]);
  const name = result.out.trim();
  if (!result.ok || name === "") return null;
  return name;
}

export function remoteFor(repo, branch) {
  if (branch === null) return "origin";
  const result = runGit(repo, ["config", "--get", `branch.${branch}.remote`]);
  const name = result.out.trim();
  if (!result.ok || name === "." || !isRemoteName(name)) return "origin";
  return name;
}

export function remoteDefaultBranch(repo, remote) {
  const prefix = `refs/remotes/${remote}/`;
  const result = runGit(repo, ["symbolic-ref", "-q", `${prefix}HEAD`]);
  const ref = result.out.trim();
  if (!result.ok || !ref.startsWith(prefix)) return null;
  const name = ref.slice(prefix.length);
  if (!isBranchName(name)) return null;
  return name;
}

const ALTERNATIVE_BASES = ["develop", "dev"];
const USUAL_BASES = [...ALTERNATIVE_BASES, "main", "master"];

export function remoteBranches(repo, remote) {
  const prefix = `refs/remotes/${remote}/`;
  const result = runGit(repo, ["for-each-ref", "--format=%(refname)", prefix]);
  if (!result.ok) return [];
  return result.out
    .split("\n")
    .filter((ref) => ref.startsWith(prefix))
    .map((ref) => ref.slice(prefix.length).trim())
    .filter((name) => name !== "HEAD" && isBranchName(name));
}

export function orderBranches(names, first = null) {
  const rank = (name) => {
    if (name === first) return -1;
    const at = USUAL_BASES.indexOf(name);
    return at === -1 ? USUAL_BASES.length : at;
  };
  return [...new Set(names)].sort(
    (a, b) => rank(a) - rank(b) || a.localeCompare(b),
  );
}

export function baseIsUnclear(fallback, names) {
  if (fallback === null) return true;
  return names.some(
    (name) => name !== fallback && ALTERNATIVE_BASES.includes(name),
  );
}

export function refExists(repo, ref) {
  return runGit(repo, ["rev-parse", "--verify", "-q", `${ref}^{commit}`]).ok;
}

export function stripCredentials(url) {
  const marker = url.indexOf("://");
  if (marker === -1) return { url, credentials: false };
  const start = marker + 3;
  let end = url.indexOf("/", start);
  if (end === -1) end = url.length;
  const at = url.lastIndexOf("@", end);
  if (at < start) return { url, credentials: false };
  const userinfo = url.slice(start, at);
  const scheme = url.slice(0, marker).toLowerCase();
  const credentials = userinfo.includes(":") || scheme.startsWith("http");
  return { url: `${url.slice(0, start)}${url.slice(at + 1)}`, credentials };
}
