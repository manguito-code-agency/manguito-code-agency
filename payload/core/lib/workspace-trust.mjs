import { existsSync, readFileSync } from "node:fs";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import { canonicalPath } from "./canonical-path.mjs";

export const ENGINE_KIT = "manguito-code-agency";
export const DEFAULT_ENGINE_SEGMENTS = [
  "Documents",
  "Projects",
  ".manguito-code-agency",
];

function realOrNull(path) {
  try {
    return canonicalPath(path);
  } catch {
    return null;
  }
}

function readObject(path) {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8"));
    return parsed !== null &&
      typeof parsed === "object" &&
      !Array.isArray(parsed)
      ? parsed
      : null;
  } catch {
    return null;
  }
}

function registeredPaths(engineDir) {
  const registry = readObject(join(engineDir, "workspaces.json"));
  if (!registry || !Array.isArray(registry.workspaces)) return [];
  if (!Number.isInteger(registry.schema) || registry.schema > 1) return [];
  return registry.workspaces
    .map((entry) => entry?.path)
    .filter((path) => typeof path === "string" && isAbsolute(path));
}

export function registryMissing(engineDir) {
  return !existsSync(join(engineDir, "workspaces.json"));
}

export function registryUnreadable(engineDir) {
  if (registryMissing(engineDir)) return false;
  const registry = readObject(join(engineDir, "workspaces.json"));
  if (!Array.isArray(registry?.workspaces)) return true;
  if (!Number.isInteger(registry.schema) || registry.schema > 1) return true;
  return (
    registry.workspaces.length > 0 && registeredPaths(engineDir).length < 1
  );
}

export function listedIn(workspace, engineDir) {
  const real = realOrNull(workspace);
  if (real === null) return false;
  return registeredPaths(engineDir).some((path) => realOrNull(path) === real);
}

export function namedEngine(workspace) {
  const home = readObject(join(workspace, ".agents", "kit.json"))?.engine?.home;
  if (typeof home !== "string" || home === "") return null;
  return resolve(workspace, home);
}

function nested(child, root) {
  const rel = relative(root, child);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`));
}

export function defaultEngineDir(homedir) {
  return join(homedir, ...DEFAULT_ENGINE_SEGMENTS);
}

export function engineOfCore(coreDir) {
  const core = realOrNull(coreDir);
  if (core === null || basename(core) !== "core") return null;
  const payload = dirname(core);
  const version = dirname(payload);
  const versions = dirname(version);
  if (basename(payload) !== "payload" || basename(versions) !== "versions") {
    return null;
  }
  const engine = dirname(versions);
  return readObject(join(engine, "engine.json"))?.kit === ENGINE_KIT
    ? engine
    : null;
}

export function trustedEngineDirs({ env, homedir, coreDir }) {
  const dirs = [];
  if (env.MCA_ENGINE_HOME) dirs.push(resolve(env.MCA_ENGINE_HOME));
  const ofCore = coreDir === undefined ? null : engineOfCore(coreDir);
  if (ofCore) dirs.push(ofCore);
  if (!env.MCA_ENGINE_HOME && homedir) dirs.push(defaultEngineDir(homedir));
  return [...new Set(dirs)];
}

export function isRegisteredWorkspace(workspace, engineDir) {
  const home = namedEngine(workspace);
  if (home === null) return false;
  const engine = realOrNull(engineDir);
  const real = realOrNull(workspace);
  if (engine === null || real === null) return false;
  if (nested(engine, real) || nested(real, engine)) return false;
  if (realOrNull(home) !== engine) return false;
  return listedIn(workspace, engine);
}
