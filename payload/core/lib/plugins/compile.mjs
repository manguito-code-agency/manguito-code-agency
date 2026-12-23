import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir as osHomedir } from "node:os";
import { join, posix, sep } from "node:path";
import { canonicalPath } from "../canonical-path.mjs";
import {
  readConnectors,
  shippedNames,
} from "../compiler/settings/connectors.mjs";
import { mcpRel } from "../compiler/settings/claude.mjs";
import { antigravityMcpRel } from "../compiler/settings/antigravity.mjs";
import { enabledTargets } from "../compiler/targets/index.mjs";
import { sha256 } from "../digest.mjs";
import { parseJsonObject } from "../json-object.mjs";
import { readVerifiedLock } from "../lock-verify.mjs";
import { overlayNames } from "../safe-path.mjs";
import { trustedEngineDirs } from "../workspace-trust.mjs";
import {
  chosenValues,
  isWanted,
  pluginItems,
  recordedProblem,
} from "./contributions.mjs";
import { isWiredHook } from "./hook-events.mjs";
import { changedFiles, pluginRoot } from "./install.mjs";
import { GRANTED_CORE_ROLE, MANIFEST_FILE, manifestHead } from "./manifest.mjs";
import { systemProblem } from "./requires.mjs";
import { needsNewerKit } from "./registry.mjs";

export { chosenValues };

const NOTHING = { plugins: [], entries: [] };

export function lockedPlugins(workspace, coreDir) {
  const engineDirs = trustedEngineDirs({
    env: process.env,
    homedir: osHomedir(),
    coreDir,
  });
  const { state, lock } = readVerifiedLock(workspace, engineDirs);
  if (state !== "verified") return NOTHING;
  return { plugins: lock.plugins ?? [], entries: lock.entries ?? [] };
}

function jsonAt(path) {
  if (!existsSync(path)) return {};
  const parsed = parseJsonObject(readFileSync(path, "utf8"));
  return parsed.ok ? parsed.value : {};
}

function serverNames(config) {
  return Object.keys(config?.mcpServers ?? {});
}

function userServers(workspace, homedir, env) {
  const claude = jsonAt(claudeUserConfig(homedir, env));
  return {
    user: serverNames(claude),
    local: [workspace, canonicalPath(workspace)].flatMap((folder) =>
      serverNames(claude.projects?.[folder]),
    ),
    global: serverNames(jsonAt(antigravityUserConfig(homedir))),
  };
}

function projectServers(
  workspace,
  entries,
  files = [mcpRel, antigravityMcpRel],
) {
  return files.flatMap((rel) => {
    const owned = entries.find((entry) => entry.path === rel)?.keys ?? [];
    return serverNames(jsonAt(join(workspace, rel))).filter(
      (name) => !owned.includes(`mcpServers.${name}`),
    );
  });
}

export function configuredServers({ workspace, homedir, env }) {
  const own = userServers(workspace, homedir, env);
  return [
    ...own.user,
    ...own.local,
    ...own.global,
    ...projectServers(workspace, []),
  ];
}

function coreRoleNames(coreDir) {
  return readdirSync(join(coreDir, "roles")).filter((file) =>
    file.endsWith(".md"),
  );
}

function shownPath(path, homedir) {
  return path.startsWith(`${homedir}${sep}`)
    ? `~${path.slice(homedir.length)}`
    : path;
}

const antigravityUserConfig = (homedir) =>
  join(homedir, ".gemini", "config", "mcp_config.json");

const claudeUserConfig = (homedir, env) =>
  join(env.CLAUDE_CONFIG_DIR || homedir, ".claude.json");

function takenNames({ workspace, coreDir, kit, homedir, env, entries }) {
  const own = userServers(workspace, homedir, env);
  const antigravity = shownPath(antigravityUserConfig(homedir), homedir);
  const claude = shownPath(claudeUserConfig(homedir, env), homedir);
  return {
    global: new Map(
      own.global.map((name) => [
        name,
        `a server of your own Antigravity settings (${antigravity})`,
      ]),
    ),
    roles: new Map(
      [
        ...coreRoleNames(coreDir),
        ...overlayNames(workspace, ".agents/overlay/roles"),
      ].map((file) => [posix.basename(file, ".md"), "a core or overlay role"]),
    ),
    skills: new Map(),
    pathRules: new Map(),
    connectors: new Map([
      ...own.local.map((name) => [
        name,
        `a local-scope server of your own settings, which wins over the workspace's (${claude})`,
      ]),
      ...[mcpRel, antigravityMcpRel].flatMap((rel) =>
        projectServers(workspace, entries, [rel]).map((name) => [
          name,
          `a server already in this workspace's connector files (${rel})`,
        ]),
      ),
      ...readConnectors(kit).map((item) => [
        item.name,
        "a kit.json connector (.agents/kit.json)",
      ]),
      ...shippedNames().map((name) => [name, "a connector the kit ships"]),
    ]),
  };
}

const runsOn = (record, targets, id) =>
  targets.some((target) => target.id === id) &&
  record.contributions.harnesses?.includes(id) === true;

function takenFor(taken, record, targets) {
  return runsOn(record, targets, "antigravity")
    ? { ...taken, connectors: new Map([...taken.global, ...taken.connectors]) }
    : taken;
}

const explorerKept = (name) =>
  `the kit's read-only explorer is not given tools on connector ${name}: you have a server of your own with that name`;

function rolesUsing({ roleUses = {} }, name) {
  return Object.entries(roleUses)
    .filter(([, { connectors = {} }]) => Object.hasOwn(connectors, name))
    .map(([role]) => role);
}

function shadowNotes(contributions, name) {
  const used = rolesUsing(contributions, name);
  const roles = used.filter((role) => role !== GRANTED_CORE_ROLE);
  const reach =
    roles.length === 0
      ? ""
      : ` Until you approve it, these roles of the plugin reach your own server: ${roles.join(", ")}.`;
  const shadow = `your user settings also have a server named ${name}. In this workspace the plugin's entry wins once you approve it; yours stays as it is everywhere else.${reach}`;
  return used.includes(GRANTED_CORE_ROLE)
    ? [shadow, explorerKept(name)]
    : [shadow];
}

export function ownServerNotes({
  workspace,
  kit,
  record,
  values,
  homedir = osHomedir(),
  env = process.env,
}) {
  if (!runsOn(record, enabledTargets(kit), "claude")) return [];
  const { user } = userServers(workspace, homedir, env);
  return (record.contributions.connectors ?? [])
    .filter((item) => user.includes(item.name) && isWanted(item, values))
    .flatMap(({ name }) => shadowNotes(record.contributions, name));
}

function claim(taken, record) {
  const { roles = [], skills = [], pathRules = [] } = record.contributions;
  const owner = `plugin ${record.name}`;
  for (const path of roles) {
    taken.roles.set(posix.basename(path, ".md"), owner);
  }
  for (const path of skills) {
    taken.skills.set(`${record.name}-${posix.basename(path)}`, owner);
  }
  for (const path of pathRules) {
    taken.pathRules.set(
      `mca-${record.name}-${posix.basename(path, ".md")}.md`,
      owner,
    );
  }
  for (const { name } of record.contributions.connectors ?? []) {
    taken.connectors.set(name, owner);
  }
}

function withoutTaken(items, taken) {
  const clashes = [];
  const free = (kind, label, list, key) =>
    list.filter((item) => {
      const owner = taken[kind].get(item[key]);
      if (owner === undefined) return true;
      clashes.push(`${label} ${item.name} is also ${owner}`);
      return false;
    });
  return {
    clashes,
    items: {
      ...items,
      roles: free("roles", "role", items.roles, "name"),
      skills: free("skills", "skill", items.skills, "name"),
      pathRules: free("pathRules", "path rule", items.pathRules, "file"),
      connectors: free("connectors", "connector", items.connectors, "name"),
    },
  };
}

function diskReader(workspace, record) {
  const root = `${pluginRoot(record.name)}/`;
  return {
    paths: record.files.map((file) => file.slice(root.length)),
    read(path) {
      const rel = `${root}${path}`;
      if (!record.files.includes(rel)) {
        throw new Error(`${path} is not a recorded file`);
      }
      const content = readFileSync(join(workspace, rel));
      if (sha256(content) !== record.hashes[rel]) {
        throw new Error(`${path} changed while it was read`);
      }
      return content;
    },
  };
}

function kitVersionAt(coreDir) {
  const found = jsonAt(
    join(canonicalPath(coreDir), "..", "..", "package.json"),
  );
  return found.name === "manguito-code-agency" ? String(found.version) : null;
}

function newerKitNeeded(workspace, record, kitVersion) {
  if (kitVersion === null) return null;
  let head;
  try {
    const source = diskReader(workspace, record).read(MANIFEST_FILE);
    head = manifestHead(source.toString("utf8"));
  } catch {
    return null;
  }
  return head !== null && needsNewerKit(head.minKit, kitVersion)
    ? head.minKit
    : null;
}

function loadItems(workspace, record, kit) {
  const changed = changedFiles(workspace, record);
  if (changed.length > 0) {
    throw new Error(
      `files changed, missing or added here: ${changed.slice(0, 3).join(", ")}`,
    );
  }
  const problem = recordedProblem(record);
  if (problem !== null) throw new Error(problem);
  return pluginItems(record.name, record.contributions, {
    ...diskReader(workspace, record),
    kit,
  });
}

const mcpTool = (connector, tool) => `mcp__${connector}__${tool}`;

function compiledRole(role, { roleUses = {} }, connectors) {
  const uses = Object.hasOwn(roleUses, role.name) ? roleUses[role.name] : {};
  const mcpTools = connectors
    .filter((item) => Object.hasOwn(uses.connectors ?? {}, item.name))
    .flatMap((item) =>
      uses.connectors[item.name].map((tool) => mcpTool(item.name, tool)),
    );
  return { ...role, wants: uses.helpers ?? [], mcpTools };
}

function skillFiles(items, targets) {
  return targets
    .filter((target) => items.harnesses.includes(target.id))
    .flatMap((target) =>
      items.skills.flatMap((skill) =>
        skill.files.map((file) => ({
          path: `${target.skillsDir}/${skill.name}/${file.rel}`,
          content: file.content,
          plugin: items.plugin,
        })),
      ),
    );
}

function addSettings(result, record, connectors, targets, own) {
  const { hooks = [], roleUses = {} } = record.contributions;
  result.hooks.push(
    ...hooks
      .filter(
        (hook) => isWiredHook(hook) && runsOn(record, targets, hook.harness),
      )
      .map((hook) => ({ ...hook, plugin: record.name })),
  );
  if (!runsOn(record, targets, "claude")) return;
  const granted = roleUses[GRANTED_CORE_ROLE]?.connectors ?? {};
  for (const { name, deny = [] } of connectors) {
    result.deny.push(...deny.map((tool) => mcpTool(name, tool)));
    if (own.includes(name)) continue;
    result.grants.push(
      ...(granted[name] ?? []).map((tool) => mcpTool(name, tool)),
    );
  }
}

function emptyResult() {
  return {
    roles: [],
    rules: [],
    pathRules: [],
    files: [],
    connectors: [],
    hooks: [],
    deny: [],
    grants: [],
    skipped: [],
    held: [],
  };
}

function holdSettings(result, record, taken, targets, mine) {
  if (recordedProblem(record) !== null) return;
  const { connectors = [] } = record.contributions;
  const kept = connectors.filter(
    (item) =>
      isWanted(item, record.choices) && !taken.connectors.has(item.name),
  );
  addSettings(result, record, kept, targets, mine);
}

function hold(result, record, error) {
  const list = (value) => (Array.isArray(value) ? value : []);
  const { roles, rules, connectors } = record.contributions;
  result.held.push({
    name: record.name,
    hasRules: list(rules).length > 0,
    roles: list(roles).map((path) => posix.basename(String(path), ".md")),
    connectors: list(connectors).map((item) => String(item?.name)),
  });
  result.skipped.push({
    path: pluginRoot(record.name),
    reason: `${error.message}; nothing of this plugin was compiled, what was there stays`,
  });
}

function add(result, record, items, targets, mine) {
  const connectors = items.connectors
    .filter((item) => isWanted(item, record.choices))
    .map((item) => ({ ...item, harnesses: items.harnesses }));
  result.connectors.push(...connectors);
  result.roles.push(
    ...items.roles.map((role) =>
      compiledRole(role, record.contributions, connectors),
    ),
  );
  addSettings(result, record, connectors, targets, mine);
  if (runsOn(record, targets, "claude")) {
    const granted = record.contributions.roleUses?.[GRANTED_CORE_ROLE];
    result.skipped.push(
      ...connectors
        .filter(({ name }) => mine.includes(name))
        .filter(({ name }) => Object.hasOwn(granted?.connectors ?? {}, name))
        .map(({ name }) => ({
          path: pluginRoot(record.name),
          reason: explorerKept(name),
        })),
    );
  }
  result.rules.push(...items.rules);
  result.pathRules.push(...items.pathRules);
  result.files.push(...skillFiles(items, targets));
}

export function compilePlugins({
  workspace,
  coreDir,
  kit,
  locked,
  homedir = osHomedir(),
  env = process.env,
  platform = process.platform,
}) {
  const result = emptyResult();
  if (locked.plugins.length === 0) return result;
  const targets = enabledTargets(kit);
  const taken = takenNames({
    workspace,
    coreDir,
    kit,
    homedir,
    env,
    entries: locked.entries,
  });
  const active = locked.plugins.filter((record) =>
    targets.some((target) =>
      record.contributions.harnesses?.includes(target.id),
    ),
  );
  const kitVersion = kitVersionAt(coreDir);
  const mine = userServers(workspace, homedir, env).user;
  for (const record of active) {
    const elsewhere = systemProblem(record.contributions.systems, platform);
    if (elsewhere !== null) {
      result.skipped.push({
        path: pluginRoot(record.name),
        reason: `${elsewhere}, so it is left out`,
      });
      continue;
    }
    const minKit = newerKitNeeded(workspace, record, kitVersion);
    if (minKit !== null) {
      result.skipped.push({
        path: pluginRoot(record.name),
        reason: `needs kit ${minKit} or newer and this is ${kitVersion}, so it is left out; mca upgrade brings it back`,
      });
      continue;
    }
    const own = takenFor(taken, record, targets);
    let found;
    try {
      found = withoutTaken(
        chosenOnly(loadItems(workspace, record, kit), record.choices),
        own,
      );
    } catch (error) {
      holdSettings(result, record, own, targets, mine);
      hold(result, record, error);
      continue;
    }
    for (const clash of found.clashes) {
      result.skipped.push({
        path: pluginRoot(record.name),
        reason: `${clash}; not compiled`,
      });
    }
    add(result, record, found.items, targets, mine);
    claim(taken, record);
  }
  return result;
}

const chosenOnly = (items, values) => ({
  ...items,
  connectors: items.connectors.filter((item) => isWanted(item, values)),
});

function otherAdapters(record, item, taken) {
  const { connectors = [], requires = [] } = record.contributions;
  const setting = requires.find(
    (one) => one.kind === "config" && one.key === item.when?.config,
  );
  return (setting?.choices ?? []).filter(
    (choice) =>
      choice !== item.when.is &&
      connectors
        .filter((other) => other.when?.config === setting.key)
        .filter((other) => isWanted(other, { [setting.key]: choice }))
        .every((other) => !taken.connectors.has(other.name)),
  );
}

function clashFix(record, item, taken) {
  const choices = [];
  const others = otherAdapters(record, item, taken);
  if (others.length > 0) {
    choices.push(
      `add --plugin-config ${record.name}.${item.when.config}=${others.length === 1 ? others[0] : `<${others.join("|")}>`}`,
    );
  }
  const owner = taken.connectors.get(item.name);
  if (owner.startsWith("plugin ")) {
    choices.push(`remove that plugin (mca ${owner.replace(" ", " remove ")})`);
  } else if (owner.includes("your own")) {
    choices.push(
      `remove your own "${item.name}" entry from that file (the kit never edits it)`,
    );
  } else if (owner !== "a connector the kit ships") {
    choices.push(`remove the "${item.name}" entry from that file`);
  }
  return choices.length === 0 ? "" : `; fix: ${choices.join(", or ")}`;
}

function takenForRecord({ record, locked, kit, ...place }) {
  const taken = takenNames({ ...place, kit, entries: locked.entries });
  for (const other of locked.plugins) {
    if (other.name !== record.name) claim(taken, other);
  }
  return takenFor(taken, record, enabledTargets(kit));
}

export function settingsProblem({
  workspace,
  coreDir,
  kit,
  homedir = osHomedir(),
  env = process.env,
  locked,
  record,
  values,
}) {
  const place = { workspace, coreDir, kit, homedir, env, locked, record };
  const taken = takenForRecord(place);
  const server = (record.contributions.connectors ?? []).find(
    (item) =>
      isWanted(item, values) &&
      !isWanted(item, record.choices) &&
      taken.connectors.has(item.name),
  );
  if (server === undefined) return null;
  const owner = taken.connectors.get(server.name);
  return `connector ${server.name} is also ${owner}${clashFix(record, server, taken)}`;
}

export function installProblem({
  workspace,
  coreDir,
  kit,
  homedir = osHomedir(),
  env = process.env,
  locked,
  record,
  values = {},
  files,
}) {
  const place = { workspace, coreDir, kit, homedir, env, locked, record };
  const own = takenForRecord(place);
  const content = new Map(files.map((file) => [file.path, file.content]));
  const items = pluginItems(record.name, record.contributions, {
    paths: [...content.keys()],
    read: (path) => content.get(path),
    kit,
  });
  const chosen = chosenOnly(items, values);
  const [clash] = withoutTaken(chosen, own).clashes;
  if (clash !== undefined) {
    const server = chosen.connectors.find((item) =>
      clash.startsWith(`connector ${item.name} `),
    );
    return server === undefined ? clash : clash + clashFix(record, server, own);
  }
  const foreign = items.skills
    .flatMap((skill) =>
      enabledTargets(kit).map((target) => `${target.skillsDir}/${skill.name}`),
    )
    .find(
      (folder) =>
        existsSync(join(workspace, folder)) &&
        !locked.entries.some((entry) => entry.path.startsWith(`${folder}/`)),
    );
  return foreign === undefined ? null : `${foreign} already exists`;
}
