import { lstatSync, readlinkSync } from "node:fs";
import { join } from "node:path";
import {
  emptyTree,
  isBranchName,
  orderBranches,
  refExists,
  remoteBranches,
  remoteDefaultBranch,
  remoteFor,
  runGit,
  runGitNoFilters,
} from "../git/repo.mjs";

const HASH_BATCH = 200;
const USUAL_BASES = ["develop", "dev", "main", "master"];
const GONE = "-";

export class ContentError extends Error {}

function read(repo, args, options) {
  const out = runGitNoFilters(repo, ["--literal-pathspecs", ...args], options);
  if (!out.ok) throw new ContentError(out.err);
  return out.out;
}

const names = (text) => text.split("\0").filter(Boolean);

function configuredBase(kit, key) {
  const pr = kit?.rules?.git?.pr;
  const byRepo = pr?.baseByRepo;
  const own =
    byRepo && Object.hasOwn(byRepo, key) ? byRepo[key] : (pr?.base ?? "");
  return isBranchName(own) ? own : null;
}

function localBase(repo, last) {
  for (const commit of [last, "HEAD"]) {
    if (!commit || !refExists(repo, commit)) continue;
    const merged = runGit(repo, ["merge-base", "HEAD", commit]);
    if (merged.ok) return merged.out.trim();
  }
  return null;
}

function baseCommit(repo, { kit, key, branch, override, last }) {
  const remote = remoteFor(repo, branch);
  const usual = orderBranches(remoteBranches(repo, remote)).filter((name) =>
    USUAL_BASES.includes(name),
  );
  const wanted = [
    override,
    configuredBase(kit, key),
    remoteDefaultBranch(repo, remote),
    ...usual,
  ];
  for (const name of wanted) {
    const ref = `refs/remotes/${remote}/${name}`;
    if (!name || !refExists(repo, ref)) continue;
    const merged = runGit(repo, ["merge-base", "HEAD", ref]);
    if (merged.ok) return merged.out.trim();
  }
  const listed = runGit(repo, ["remote"]);
  const local =
    listed.ok && listed.out.trim() === "" ? localBase(repo, last) : null;
  if (local !== null) return local;
  const empty = emptyTree(repo);
  if (empty === null) throw new ContentError("cannot read the repository");
  return empty;
}

function treeIds(repo, commit) {
  const ids = new Map();
  for (const line of names(
    read(repo, ["ls-tree", "-r", "-z", "--full-tree", commit]),
  )) {
    const tab = line.indexOf("\t");
    const [mode, , sha] = line.slice(0, tab).split(" ");
    ids.set(line.slice(tab + 1), `${mode} ${sha}`);
  }
  return ids;
}

function indexIds(repo) {
  const ids = new Map();
  for (const line of names(read(repo, ["ls-files", "-s", "-z"]))) {
    const tab = line.indexOf("\t");
    const [mode, sha] = line.slice(0, tab).split(" ");
    ids.set(line.slice(tab + 1), `${mode} ${sha}`);
  }
  return ids;
}

function changedNames(repo, base, hasHead) {
  const diff = [
    "diff",
    "--name-only",
    "-z",
    "--no-renames",
    "--no-ext-diff",
    "--ignore-submodules=dirty",
  ];
  const committed = hasHead ? names(read(repo, [...diff, base, "HEAD"])) : [];
  return new Set([
    ...committed,
    ...names(read(repo, [...diff, base])),
    ...names(read(repo, ["ls-files", "-z", "--others", "--exclude-standard"])),
  ]);
}

function modeOf(stat, indexed, trustMode) {
  if (!trustMode && indexed) return indexed.split(" ")[0];
  return stat.mode & 0o100 ? "100755" : "100644";
}

function hashFiles(repo, files) {
  const ids = new Map();
  for (let at = 0; at < files.length; at += HASH_BATCH) {
    const batch = files.slice(at, at + HASH_BATCH);
    const shas = read(repo, [
      "hash-object",
      "--",
      ...batch.map(({ path }) => path),
    ]).split("\n");
    batch.forEach(({ path, mode }, index) =>
      ids.set(path, `${mode} ${shas[index]}`),
    );
  }
  return ids;
}

function workIds(repo, paths, indexed) {
  const trustMode =
    runGit(repo, ["config", "--bool", "core.filemode"]).out.trim() !== "false";
  const ids = new Map();
  const files = [];
  for (const path of paths) {
    const abs = join(repo, path);
    let stat;
    try {
      stat = lstatSync(abs);
    } catch {
      ids.set(path, GONE);
      continue;
    }
    if (stat.isSymbolicLink()) {
      const sha = read(repo, ["hash-object", "--stdin", "--no-filters"], {
        input: readlinkSync(abs),
        stdio: ["pipe", "pipe", "pipe"],
      });
      ids.set(path, `120000 ${sha.trim()}`);
    } else if (stat.isFile()) {
      files.push({ path, mode: modeOf(stat, indexed.get(path), trustMode) });
    } else {
      const entry = indexed.get(path);
      ids.set(path, entry?.startsWith("160000 ") ? entry : "dir");
    }
  }
  return new Map([...ids, ...hashFiles(repo, files)]);
}

function contentFilters(repo) {
  const pattern = "^filter\\..*\\.(clean|process)$";
  const args = ["config", "--name-only", "-z", "--get-regexp", pattern];
  return new Set(
    names(runGit(repo, args).out).map((name) =>
      name.slice("filter.".length, name.lastIndexOf(".")),
    ),
  );
}

function filteredPaths(repo, paths) {
  if (paths.length === 0) return new Set();
  const drivers = contentFilters(repo);
  const out = names(
    read(repo, ["check-attr", "-z", "--stdin", "filter"], {
      input: paths.map((path) => `${path}\0`).join(""),
      stdio: ["pipe", "pipe", "pipe"],
    }),
  );
  const found = new Set();
  for (let at = 0; at + 2 < out.length; at += 3) {
    if (drivers.has(out[at + 2])) found.add(out[at]);
  }
  return found;
}

export function repoContent(repo, { kit, key, branch, override, last, known }) {
  const hasHead = refExists(repo, "HEAD");
  const head = hasHead ? runGit(repo, ["rev-parse", "HEAD"]).out.trim() : null;
  const base = baseCommit(repo, { kit, key, branch, override, last });
  const changed = changedNames(repo, base, hasHead);
  const paths = [...new Set([...changed, ...known])].sort();
  const inBase = treeIds(repo, base);
  const inHead = hasHead ? treeIds(repo, "HEAD") : new Map();
  const work = workIds(repo, paths, indexIds(repo));
  const filtered = filteredPaths(repo, paths);
  const files = paths.map((path) => ({
    path,
    base: inBase.get(path) ?? GONE,
    head: inHead.get(path) ?? GONE,
    work: work.get(path),
    filtered: filtered.has(path),
  }));
  return { base, head, files };
}
