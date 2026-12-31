import {
  lstatSync,
  mkdirSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";
import { readRegularFile } from "../hooks/regular-file.mjs";
import { resolveInWorkspace } from "../safe-path.mjs";
import {
  baseIsUnclear,
  isBranchName,
  remoteBranches,
  remoteDefaultBranch,
} from "./repo.mjs";

const MAX_BYTES = 256;

function fileOf(workspace, key) {
  const root = realpathSync.native(workspace);
  const rel = `.agents/state/ship/${key}/BASE`;
  return resolveInWorkspace(root, rel, { leaf: "self" });
}

function quietly(work, otherwise) {
  try {
    return work();
  } catch {
    return otherwise;
  }
}

export function recallBase(workspace, key, names) {
  return quietly(() => {
    const file = fileOf(workspace, key);
    if (!lstatSync(file).isFile()) return null;
    const name = readRegularFile(file, MAX_BYTES)?.trim();
    return isBranchName(name) && names.includes(name) ? name : null;
  }, null);
}

export function rememberBase({ workspace, key, repo, remote, base }) {
  const names = remoteBranches(repo, remote);
  const fallback = remoteDefaultBranch(repo, remote);
  if (!names.includes(base) || !baseIsUnclear(fallback, names)) return;
  quietly(() => {
    const file = fileOf(workspace, key);
    const temp = `${file}.${process.pid}.tmp`;
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(temp, `${base}\n`, { flag: "wx" });
    renameSync(temp, file);
  });
}
