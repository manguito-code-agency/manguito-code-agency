import { lstatSync } from "node:fs";
import { join } from "node:path";
import { runGit } from "../git/repo.mjs";
import { changedFiles } from "../git/worktree.mjs";

const LINK = "120000";
const SUBMODULE = "160000";

const isLink = (path) =>
  lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() === true;

export function readTree(dir) {
  const status = changedFiles(dir);
  const index = runGit(dir, ["ls-files", "-s", "-z"]);
  const error = status.error ?? (index.ok ? null : index.err);
  const tracked = index.out
    .split("\0")
    .filter(Boolean)
    .map((line) => ({
      mode: line.slice(0, line.indexOf(" ")),
      path: line.slice(line.indexOf("\t") + 1),
    }));
  const untracked = status.entries
    .filter((entry) => entry.x === "?")
    .map((entry) => entry.path);
  const withMode = (wanted) =>
    tracked.filter(({ mode }) => mode === wanted).map(({ path }) => path);
  const nested = [
    ...withMode(SUBMODULE),
    ...untracked
      .filter((path) => path.endsWith("/"))
      .map((path) => path.slice(0, -1)),
  ];
  const changed = status.entries.map((entry) => entry.path);
  const links = [...withMode(LINK), ...changed].filter((path) =>
    isLink(join(dir, path)),
  );
  return {
    error,
    entries: status.entries,
    nested: [...new Set(nested)],
    links: [...new Set(links)],
  };
}
