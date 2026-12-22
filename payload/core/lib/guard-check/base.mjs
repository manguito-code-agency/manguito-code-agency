import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { currentId } from "../engine-current.mjs";
import { engineOfCore } from "../workspace-trust.mjs";
import { currentCore, currentRoot } from "./world.mjs";

const RELEASE_TAG = /^v\d+\.\d+\.\d+$/;

export class GuardCheckError extends Error {
  constructor(message) {
    super(message);
    this.name = "GuardCheckError";
  }
}

export function tagAvailable(tag, repo = currentRoot) {
  try {
    execFileSync(
      "git",
      ["-C", repo, "rev-parse", "--verify", "--quiet", `${tag}^{commit}`],
      { stdio: "ignore" },
    );
    return true;
  } catch {
    return false;
  }
}

export function latestReleaseTag(repo = currentRoot) {
  try {
    const tags = execFileSync(
      "git",
      ["-C", repo, "tag", "--list", "v*", "--sort=-v:refname"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    );
    return tags.split("\n").find((tag) => RELEASE_TAG.test(tag)) ?? null;
  } catch {
    return null;
  }
}

export function extractBase(tag, repo = currentRoot) {
  const temp = mkdtempSync(join(tmpdir(), "mca-guard-base-"));
  const archive = join(temp, "base.tar");
  const tree = join(temp, "tree");
  try {
    execFileSync("git", [
      "-C",
      repo,
      "archive",
      "--format=tar",
      "-o",
      archive,
      tag,
      "payload",
      "package.json",
    ]);
    mkdirSync(tree);
    execFileSync("tar", ["-xf", archive, "-C", tree]);
  } catch (error) {
    rmSync(temp, { recursive: true, force: true });
    throw error;
  }
  return {
    root: tree,
    cleanup: () => rmSync(temp, { recursive: true, force: true }),
  };
}

function installedVersions(engine) {
  const versions = join(engine, "versions");
  if (!existsSync(versions)) return [];
  return readdirSync(versions, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
    .map((entry) => ({
      id: entry.name,
      mtimeMs: statSync(join(versions, entry.name)).mtimeMs,
    }))
    .sort((a, b) => a.mtimeMs - b.mtimeMs || (a.id < b.id ? -1 : 1))
    .map((entry) => entry.id);
}

function fromEngine(engine, spec) {
  const ids = installedVersions(engine);
  if (spec === undefined) {
    const at = ids.indexOf(currentId(engine));
    if (at <= 0) {
      throw new GuardCheckError(
        "no older engine version is on disk to compare against; one appears after `mca upgrade` moves this engine to a newer release, or pass --base <version> for a version listed in the engine's versions folder",
      );
    }
    return {
      id: ids[at - 1],
      label: `${ids[at - 1]} (the copy mca upgrade --rollback keeps)`,
    };
  }
  const id = [spec, spec.replace(/^v/, "")].find((name) => ids.includes(name));
  if (id === undefined) {
    throw new GuardCheckError(
      `engine version ${spec} is not on disk (installed: ${ids.join(", ") || "none"})`,
    );
  }
  return { id, label: `${id} (engine copy)` };
}

function fromRepo(spec) {
  const tag = spec === undefined ? latestReleaseTag() : spec;
  if (tag === null) {
    throw new GuardCheckError(
      "no release tag found in this repository; fetch the tags (git fetch --tags) or pass --base <tag>",
    );
  }
  const named = [tag, `v${tag}`].find((name) => tagAvailable(name));
  if (named === undefined) {
    throw new GuardCheckError(`base tag ${tag} is not available`);
  }
  return { named, label: `${named} (git tag)` };
}

export function resolveBase({ spec, core = currentCore } = {}) {
  const engine = engineOfCore(core);
  if (engine !== null) {
    const { id, label } = fromEngine(engine, spec);
    return { root: join(engine, "versions", id), cleanup() {}, label };
  }
  if (!existsSync(join(currentRoot, ".git"))) {
    throw new GuardCheckError(
      "mca guard runs from an installed engine or from the kit repository checkout",
    );
  }
  const { named, label } = fromRepo(spec);
  return { ...extractBase(named), label };
}
