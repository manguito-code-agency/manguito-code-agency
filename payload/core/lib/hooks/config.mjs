import { existsSync, readFileSync, readdirSync } from "node:fs";
import { homedir as osHomedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { currentId } from "../engine-current.mjs";
import { defaultKitPath, loadKit } from "../compiler/kit.mjs";
import { inspectWorkspaceFrom, trustVerdict } from "../workspace-root.mjs";
import { trustedEngineDirs } from "../workspace-trust.mjs";

const hereCore = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const DEFAULT_BRANCHES = ["main", "master"];

function trustOptions({ env = process.env, homedir = osHomedir() } = {}) {
  return {
    coreDir: hereCore,
    engineDirs: trustedEngineDirs({ env, homedir, coreDir: hereCore }),
  };
}

export function inspectWorkspace(starts, options) {
  return inspectWorkspaceFrom(starts, trustOptions(options));
}

function* upward(start) {
  let dir = resolve(start);
  for (;;) {
    yield dir;
    if (dirname(dir) === dir) return;
    dir = dirname(dir);
  }
}

export function lapsedWorkspace(starts, options) {
  const trust = trustOptions(options);
  for (const start of starts.filter(Boolean)) {
    for (const dir of upward(start)) {
      if (trustVerdict(dir, trust).reason !== null) return dir;
    }
  }
  return null;
}

export function findWorkspace(starts, options) {
  return inspectWorkspace(starts, options).workspace;
}

export function fallbackKit() {
  let defaults;
  try {
    defaults = JSON.parse(readFileSync(defaultKitPath, "utf8"));
  } catch {
    defaults = {};
  }
  const guard = defaults.gates?.guard ?? {};
  return { ...defaults, gates: { guard: { ...guard, enabled: true } } };
}

export function loadKitSafe(workspace) {
  try {
    return loadKit(workspace);
  } catch {
    try {
      return JSON.parse(readFileSync(defaultKitPath, "utf8"));
    } catch {
      return null;
    }
  }
}

function strings(value) {
  if (!Array.isArray(value)) return [];
  return value.filter((entry) => typeof entry === "string");
}

export function lapsedKit(workspace) {
  const base = fallbackKit();
  const { guard } = base.gates;
  const own = loadKitSafe(workspace)?.gates?.guard;
  const tightened = (key, builtIn) => [
    ...new Set([...strings(guard[key] ?? builtIn), ...strings(own?.[key])]),
  ];
  const protectedBranches = tightened("protectedBranches", DEFAULT_BRANCHES);
  const readOnlyPaths = tightened("readOnlyPaths", []);
  return {
    ...base,
    gates: {
      guard: { ...guard, protectedBranches, readOnlyPaths },
      helpers: { enabled: true },
    },
  };
}

export function skipVariable(key) {
  return `MCA_SKIP_${key.replace(/([A-Z])/g, "_$1").toUpperCase()}`;
}

export function currentEngineVersion(home) {
  try {
    return currentId(home);
  } catch {
    return null;
  }
}

function childRepos(workspace, kit) {
  const named = Array.isArray(kit?.workspace?.repos) ? kit.workspace.repos : [];
  const found = [];
  try {
    for (const entry of readdirSync(workspace, { withFileTypes: true })) {
      if (
        entry.isDirectory() &&
        existsSync(join(workspace, entry.name, ".git"))
      ) {
        found.push(entry.name);
      }
    }
  } catch {
    return named.map((name) => resolve(workspace, name));
  }
  return [...new Set([...named, ...found])].map((name) =>
    resolve(workspace, name),
  );
}

export function buildContext({
  workspace,
  kit,
  env,
  homedir = osHomedir(),
  unreviewed = null,
}) {
  const coreDir = hereCore;
  const roots = unreviewed === null ? [workspace] : [workspace, unreviewed];
  return {
    workspace,
    kit,
    env,
    homedir,
    coreDir,
    engineDirs: trustedEngineDirs({ env, homedir, coreDir }),
    roots,
    repoDirs: () => [
      ...childRepos(workspace, kit),
      ...roots.slice(1).flatMap((root) => [root, ...childRepos(root, kit)]),
    ],
  };
}
