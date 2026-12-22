import { lstatSync, readlinkSync, realpathSync } from "node:fs";
import { join, posix } from "node:path";
import { entryDigest, listTree, sha256, treeHash } from "../digest.mjs";

export const KIT_SKILL_NAMES = /\bmca-[a-z0-9]+(?:-[a-z0-9]+)*/g;

function realOrNull(path) {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}

function statOrNull(path) {
  try {
    return lstatSync(path);
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
    throw error;
  }
}

function sameFolder(a, b) {
  const real = realOrNull(a);
  return real !== null && real === realOrNull(b);
}

function engineSkill({ coreDir, workspace }, name) {
  if (sameFolder(join(coreDir, ".."), join(workspace, ".agents"))) return null;
  return join(coreDir, "..", "skills", name);
}

function hashWithoutFinderFiles(root) {
  const lines = listTree(root)
    .filter(
      (file) =>
        file.link !== undefined || posix.basename(file.rel) !== ".DS_Store",
    )
    .map((file) => `${file.rel}\0${entryDigest(file)}\n`);
  return sha256(lines.join(""));
}

function matchesRecord(abs, recorded) {
  return treeHash(abs) === recorded || hashWithoutFinderFiles(abs) === recorded;
}

export function ownsSkillEntry(context, rel, name) {
  const { workspace, entries } = context;
  const abs = join(workspace, rel);
  const stat = statOrNull(abs);
  if (stat === null) return false;
  const entry = entries.find((item) => item.path === rel);
  if (stat.isSymbolicLink()) {
    if (entry?.mode === "linked" && readlinkSync(abs) === entry.target) {
      return true;
    }
    const engine = engineSkill(context, name);
    return engine !== null && sameFolder(abs, engine);
  }
  return (
    entry?.mode === "copied" &&
    stat.isDirectory() &&
    matchesRecord(abs, entry.sha256)
  );
}

export function foreignSkillPaths(context, name) {
  const own = `.agents/skills/${name}`;
  const mirror = `.claude/skills/${name}`;
  const owned = ownsSkillEntry(context, own, name);
  const present = (rel) => statOrNull(join(context.workspace, rel)) !== null;
  const found = present(own) && !owned ? [own] : [];
  const mirrored =
    owned &&
    sameFolder(join(context.workspace, mirror), join(context.workspace, own));
  if (present(mirror) && !mirrored && !ownsSkillEntry(context, mirror, name)) {
    found.push(mirror);
  }
  return found;
}

function engineSkills(context, name) {
  return [context.coreDir, ...(context.otherCores ?? [])]
    .map((coreDir) => engineSkill({ ...context, coreDir }, name))
    .filter((folder) => folder !== null && realOrNull(folder) !== null);
}

export function linksElsewhere(context, rel, name) {
  const abs = join(context.workspace, rel);
  if (statOrNull(abs)?.isSymbolicLink() !== true) return false;
  const engines = engineSkills(context, name);
  const mirrorsOwn =
    rel.startsWith(".claude/") &&
    sameFolder(abs, join(context.workspace, ".agents", "skills", name));
  return (
    engines.length > 0 &&
    !mirrorsOwn &&
    !engines.some((folder) => sameFolder(abs, folder))
  );
}

export function skillDoubt(context, name) {
  const paths = foreignSkillPaths(context, name);
  if (paths.length === 0) return null;
  const known =
    context.verified !== false ||
    paths.some((rel) => linksElsewhere(context, rel, name));
  return { name, paths, kind: known ? "foreign" : "unverified" };
}
