import { homedir as osHomedir } from "node:os";
import { readVerifiedLock } from "../lock-verify.mjs";
import { trustedEngineDirs } from "../workspace-trust.mjs";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { canonicalPath } from "../canonical-path.mjs";
import { sha256 } from "../digest.mjs";
import { parseFrontmatter } from "../frontmatter.mjs";
import { parseJsonObject } from "../json-object.mjs";
import {
  plainProblem,
  resolveInWorkspace,
  SafePathError,
} from "../safe-path.mjs";
import { compileAgentsBlock } from "./agents-md.mjs";
import { defaultCoreDir, loadKit } from "./kit.mjs";
import { applyBlock, renderBlock } from "./managed-block.mjs";
import { planPathRules } from "./path-rules.mjs";
import { helpersMap, loadRoles } from "./roles.mjs";
import { assertHelperTools } from "./helper-tools.mjs";
import { doubtNotices } from "./doubt-notices.mjs";
import { enabledNames, readConnectors } from "./settings/connectors.mjs";
import { compilePlugins, lockedPlugins } from "../plugins/compile.mjs";
import { GRANTED_CORE_ROLE } from "../plugins/manifest.mjs";
import { generatedBy } from "./targets/shared.mjs";
import { enabledTargets } from "./targets/index.mjs";

function readIfExists(path) {
  return existsSync(path) ? readFileSync(path, "utf8") : null;
}

function isGenerated(text) {
  try {
    return parseFrontmatter(text).data["generated-by"] === generatedBy;
  } catch {
    return false;
  }
}

function confined(root, target) {
  try {
    resolveInWorkspace(canonicalPath(root), relative(root, target));
    return true;
  } catch (error) {
    if (error instanceof SafePathError) return false;
    throw error;
  }
}

function planFiles({ workspace, kit, roles, targets, agents }) {
  const plan = [];
  plan.push({ path: "AGENTS.md", kind: "block", content: agents.block });
  for (const target of targets) {
    for (const role of roles) {
      if (role.harnesses?.includes(target.id) === false) continue;
      const { path, content } = target.renderRole(role, kit);
      const owned = role.plugin === undefined ? {} : { plugin: role.plugin };
      plan.push({ path, kind: "agent", content, ...owned });
    }
    for (const file of target.entrypoints(kit).files) {
      plan.push({
        path: file.path,
        kind: "block",
        content: renderBlock(file.block),
      });
    }
  }
  return plan.map((entry) => ({ ...entry, abs: join(workspace, entry.path) }));
}

function withCoreConnectors(roles, kit) {
  const enabled = enabledNames(readConnectors(kit));
  return roles.map((role) => {
    if (role.data.connectors === undefined) return role;
    const mcpTools = role.data.connectors
      .map((entry) => entry.split("/"))
      .filter(([name]) => enabled.includes(name))
      .map(([name, tool]) => `mcp__${name}__${tool}`);
    return { ...role, mcpTools };
  });
}

function withGrants(roles, grants) {
  if (grants.length === 0) return roles;
  return roles.map((role) =>
    role.name === GRANTED_CORE_ROLE
      ? { ...role, mcpTools: [...(role.mcpTools ?? []), ...grants] }
      : role,
  );
}

function skillFolder(path) {
  return path.split("/").slice(0, 3).join("/");
}

function fileEntry(root, file, entries) {
  const entry = { ...file, kind: "plugin", abs: join(root, file.path) };
  const kept = (skip) => ({ ...entry, skip, refused: false });
  const problem = plainProblem(root, file.path);
  if (problem !== null) return { ...kept(problem.message), refused: true };
  const folder = `${skillFolder(file.path)}/`;
  const ours = entries.some((item) => item.path.startsWith(folder));
  if (!ours && existsSync(join(root, folder))) {
    return kept("a skill folder of that name is already there; kept");
  }
  if (!existsSync(entry.abs)) return { ...entry, existing: null };
  const current = readFileSync(entry.abs);
  if (current.equals(file.content)) {
    return { ...entry, existing: file.content };
  }
  const recorded = entries.find((item) => item.path === file.path)?.sha256;
  return sha256(current) === recorded
    ? { ...entry, existing: current }
    : kept("edited here since the kit wrote it; kept");
}

function nextContent(entry) {
  const existing = readIfExists(entry.abs);
  if (entry.kind === "agent") {
    if (existing !== null && !isGenerated(existing)) {
      return {
        skip: "exists without generated-by; not overwritten",
        refused: false,
      };
    }
    return { content: entry.content, existing };
  }
  try {
    return { content: applyBlock(existing, entry.content), existing };
  } catch (error) {
    return { skip: error.message, refused: true };
  }
}

const HOOKS_FILE = ".agents/hooks.json";

export function isHelpersMap(value) {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.values(value).every(
      (list) =>
        Array.isArray(list) && list.every((item) => typeof item === "string"),
    )
  );
}

function heldHelpers(current, names) {
  return Object.fromEntries(
    names
      .filter((name) => Object.hasOwn(current, name))
      .map((name) => [
        name,
        current[name].filter((helper) => helper === "researcher"),
      ])
      .filter(([, list]) => list.length > 0),
  );
}

function planHelpers(root, compiled, heldRoles) {
  let wanted = Object.keys(compiled).length > 0 || heldRoles.length > 0;
  const entry = {
    path: HOOKS_FILE,
    kind: "helpers",
    abs: join(root, HOOKS_FILE),
  };
  const refuse = (skip) => (wanted ? [{ ...entry, skip, refused: true }] : []);
  const problem = plainProblem(root, HOOKS_FILE);
  if (problem !== null) return refuse(problem.message);
  const existing = readIfExists(entry.abs);
  const parsed = parseJsonObject(existing ?? "");
  if (!parsed.ok) return refuse("not plain JSON; helpers not written");
  const { helpers: current, ...rest } = parsed.value;
  if (current !== undefined && !isHelpersMap(current)) {
    return refuse('has a "helpers" hook of its own; rename it');
  }
  const helpers = { ...heldHelpers(current ?? {}, heldRoles), ...compiled };
  wanted = Object.keys(helpers).length > 0;
  if (!wanted && current === undefined) return [];
  const next = wanted ? { ...parsed.value, helpers } : rest;
  const same = JSON.stringify(next) === JSON.stringify(parsed.value);
  const content =
    existing !== null && same ? existing : `${JSON.stringify(next, null, 2)}\n`;
  return [{ ...entry, content, existing }];
}

function frozenBlock(entry, held) {
  const freeze =
    entry.path === "AGENTS.md" && held.some((plugin) => plugin.hasRules);
  if (!freeze || !existsSync(entry.abs)) return null;
  return {
    ...entry,
    skip: "a plugin with rules could not be compiled; left as it is",
    refused: true,
  };
}

function lockVerifies(root, coreDir) {
  const engineDirs = trustedEngineDirs({
    env: process.env,
    homedir: osHomedir(),
    coreDir,
  });
  return readVerifiedLock(root, engineDirs).state === "verified";
}

export function planSync({
  workspace,
  coreDir = defaultCoreDir,
  kit,
  pluginRules,
  locked,
  homedir,
}) {
  const root = resolve(workspace);
  const effective = kit ?? loadKit(root);
  const lock = locked ?? lockedPlugins(root, coreDir);
  const verified = locked !== undefined || lockVerifies(root, coreDir);
  const plugins = compilePlugins({
    workspace: root,
    coreDir,
    kit: effective,
    locked: lock,
    homedir,
  });
  const roles = withGrants(
    withCoreConnectors(
      loadRoles(coreDir, root, plugins.roles, lock.entries, verified),
      effective,
    ),
    plugins.grants,
  );
  const targets = enabledTargets(effective);
  assertHelperTools(effective, targets, roles);
  const agents = compileAgentsBlock(coreDir, root, effective, plugins.rules);
  const files = planFiles({
    workspace: root,
    kit: effective,
    roles,
    targets,
    agents,
  });
  const entries = files.map((entry) => {
    if (!confined(root, entry.abs)) {
      return {
        ...entry,
        skip: "resolves outside the workspace",
        refused: true,
      };
    }
    const frozen = frozenBlock(entry, plugins.held);
    if (frozen !== null) return frozen;
    const next = nextContent(entry);
    return { ...entry, ...next };
  });
  const heldNames = new Set(plugins.held.map((plugin) => plugin.name));
  const keep = new Set(
    lock.entries
      .filter((entry) => heldNames.has(entry.plugin))
      .map((entry) => entry.path),
  );
  const rules = planPathRules({
    root,
    targets,
    provided: lock.plugins.length > 0 ? plugins.pathRules : pluginRules,
    keep,
  });
  const heldRoles = plugins.held.flatMap((plugin) => plugin.roles);
  return {
    root,
    blockBytes: agents.bytes,
    entries: [
      ...entries,
      ...rules.entries,
      ...plugins.files.map((file) => fileEntry(root, file, lock.entries)),
      ...(targets.length > 0
        ? planHelpers(root, helpersMap(roles), heldRoles)
        : []),
    ],
    removals: rules.removals,
    keep,
    agentsRules: plugins.rules,
    skipped: plugins.skipped,
    notices: doubtNotices(roles),
  };
}

export function sync({ workspace, coreDir = defaultCoreDir, pluginRules }) {
  const { entries, removals, blockBytes, skipped, notices } = planSync({
    workspace,
    coreDir,
    pluginRules,
  });
  const result = {
    written: [],
    unchanged: [],
    skipped: skipped.map((item) => ({ ...item, refused: true })),
    removed: [],
    notices,
    blockBytes,
  };
  for (const entry of entries) {
    if (entry.skip) {
      result.skipped.push({
        path: entry.path,
        reason: entry.skip,
        refused: entry.refused,
      });
    } else if (entry.existing === entry.content) {
      result.unchanged.push(entry.path);
    } else {
      mkdirSync(dirname(entry.abs), { recursive: true });
      writeFileSync(entry.abs, entry.content);
      result.written.push(entry.path);
    }
  }
  for (const stale of removals) {
    rmSync(stale.abs);
    result.removed.push(stale.path);
  }
  return result;
}
