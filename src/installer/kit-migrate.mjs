import { isDeepStrictEqual } from "node:util";

const READ_ONLY_PATHS = [
  ".agents/core/**",
  ".agents/skills/agency-*/**",
  ".agents/kit.json",
  ".agents/kit.lock.json",
  ".agents/hooks.json",
  ".agents/.backup/**",
  ".mcp.json",
  ".claude/settings.json",
  ".claude/settings.local.json",
];

const MCA_PATHS = READ_ONLY_PATHS.map((path) =>
  path.replace("/agency-*/", "/mca-*/"),
);
const GUARDED_PATHS = MCA_PATHS.flatMap((path) =>
  path === ".mcp.json" ? [path, ".agents/mcp_config.json"] : [path],
);

export const KIT_MIGRATIONS = [
  {
    path: ["tiers", "antigravity"],
    from: { deep: "pro", standard: "flash", fast: "flash_lite" },
    to: { deep: "inherit", standard: "inherit", fast: "flash" },
    note: "the 0.2.0 default is deep inherit, standard inherit, fast flash",
  },
  {
    path: ["efforts", "antigravity"],
    from: { low: "low", medium: "medium", high: "high", xhigh: "high" },
    to: undefined,
    note: "0.2.0 no longer reads it",
  },
  {
    path: ["gates", "guard", "readOnlyPaths"],
    from: READ_ONLY_PATHS,
    also: [MCA_PATHS],
    to: GUARDED_PATHS,
    note: "the guard also covers the mca-* skill folders and .agents/mcp_config.json",
  },
];

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function valueAt(config, path) {
  return path.reduce(
    (node, key) => (isPlainObject(node) ? node[key] : undefined),
    config,
  );
}

function hasPath(config, path) {
  const parent = valueAt(config, path.slice(0, -1));
  return isPlainObject(parent) && path.at(-1) in parent;
}

function pruneEmpty(config, path) {
  if (path.length !== 1) return;
  const node = valueAt(config, path);
  if (isPlainObject(node) && Object.keys(node).length === 0) {
    delete config[path[0]];
  }
}

function applyRow(config, row) {
  const parent = valueAt(config, row.path.slice(0, -1));
  const key = row.path.at(-1);
  if (row.to === undefined) {
    delete parent[key];
    pruneEmpty(config, row.path.slice(0, -1));
    return;
  }
  parent[key] = clone(row.to);
}

export function migrateKitConfig(config) {
  const next = clone(config);
  const changed = [];
  const kept = [];
  for (const row of KIT_MIGRATIONS) {
    if (!hasPath(next, row.path)) continue;
    const dotted = row.path.join(".");
    const current = valueAt(next, row.path);
    const older = [row.from, ...(row.also ?? [])];
    if (older.some((value) => isDeepStrictEqual(current, value))) {
      applyRow(next, row);
      changed.push(dotted);
    } else if (!isDeepStrictEqual(current, row.to)) {
      kept.push({ path: dotted, note: row.note });
    }
  }
  return { config: next, changed, kept };
}
