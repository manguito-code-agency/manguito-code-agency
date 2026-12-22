import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseFrontmatter } from "../frontmatter.mjs";
import { splitHeader } from "../header.mjs";
import {
  overlayNames,
  readPlainFile,
  resolveInWorkspace,
  SafePathError,
} from "../safe-path.mjs";
import { HIDDEN } from "../printable.mjs";
import { KIT_SKILL_NAMES, ownsSkillEntry, skillDoubt } from "./kit-skills.mjs";

const OVERLAY_ROLES = ".agents/overlay/roles";
const requiredKeys = ["name", "description", "tier", "effort", "tools"];
const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_NAME = 64;
const MAX_SKILLS = 4;
const MAX_HELPERS = 4;
const MAX_HELPER_DESCRIPTION = 300;
const WRITE_TOOLS = ["write", "edit"];
const CONNECTOR_TOOL = /^[a-z0-9][a-z0-9-]*\/[A-Za-z0-9_-]{1,64}$/;
const OVERLAY_PARENTS = [
  "ui-design-specialist",
  "feature-engineer",
  "doc-writer",
  "report-writer",
];
export const HOOKS_FILE_KEYS = new Set([
  "enabled",
  "sessionstart",
  "pretooluse",
  "posttooluse",
  "preinvocation",
  "postinvocation",
  "stop",
]);

function coreSource(dir) {
  const names = existsSync(dir)
    ? readdirSync(dir)
        .filter((file) => file.endsWith(".md"))
        .sort()
    : [];
  return {
    source: "core",
    names,
    read: (file) => readFileSync(join(dir, file), "utf8"),
  };
}

function overlaySource(workspace) {
  return {
    source: "overlay",
    names: overlayNames(workspace, OVERLAY_ROLES),
    read: (file) => readPlainFile(workspace, `${OVERLAY_ROLES}/${file}`),
  };
}

function assertConnectorKey(label, source, { connectors }) {
  if (connectors === undefined) return;
  if (source !== "core") {
    throw new Error(`${label}: connectors belongs to core roles only`);
  }
  const exact =
    Array.isArray(connectors) &&
    connectors.every((entry) => CONNECTOR_TOOL.test(entry));
  if (!exact) {
    throw new Error(
      `${label}: connectors must list exact <connector>/<tool> names`,
    );
  }
}

function readRoleDir({ source, names, read }) {
  return names.map((file) => {
    const label = `${source} role ${file}`;
    const { data, body, hasFrontmatter } = parseFrontmatter(read(file));
    if (!hasFrontmatter) throw new Error(`${label}: missing frontmatter`);
    const missing = requiredKeys.filter((key) => !(key in data));
    if (missing.length > 0) {
      throw new Error(`${label}: missing ${missing.join(", ")}`);
    }
    if (`${data.name}.md` !== file) {
      throw new Error(
        `${label}: name ${String(data.name)} does not match file`,
      );
    }
    if (!Array.isArray(data.tools)) {
      throw new Error(`${label}: tools must be a list`);
    }
    assertConnectorKey(label, source, data);
    return {
      name: data.name,
      source,
      data: { access: "write", alwaysOn: true, ...data },
      body: body.replace(/^\n+/, "").trimEnd(),
    };
  });
}

function isName(value) {
  return (
    typeof value === "string" && value.length <= MAX_NAME && NAME.test(value)
  );
}

function isOneLine(value) {
  return (
    typeof value === "string" &&
    value.trim() !== "" &&
    value.length <= MAX_HELPER_DESCRIPTION &&
    !HIDDEN.test(value.replaceAll("\t", " "))
  );
}

const SKILLS_DIR = ".agents/skills";
const TOP_LINE = /^(?:(["']?)[A-Za-z0-9_.-]+\1[ \t]*:(?:[ \t]|$)|-(?:[ \t]|$))/;
const INVOCATION = /^(["']?)disable-model-invocation\1[ \t]*:(.*)$/;

function skillText(context, name) {
  const folder = `${SKILLS_DIR}/${name}`;
  const { coreDir, workspace } = context;
  try {
    const abs = resolveInWorkspace(workspace, folder, { leaf: "self" });
    if (!lstatSync(abs).isSymbolicLink()) {
      return readPlainFile(workspace, `${folder}/SKILL.md`);
    }
    if (!ownsSkillEntry(context, folder, name)) return null;
    return readFileSync(
      join(coreDir, "..", "skills", name, "SKILL.md"),
      "utf8",
    );
  } catch (error) {
    const absent = error.code === "ENOENT" || error.code === "ENOTDIR";
    if (absent || error instanceof SafePathError) return null;
    throw error;
  }
}

function invocationValues(head) {
  const lines = head
    .split("\n")
    .filter((line) => line.trim() !== "" && !line.trimStart().startsWith("#"));
  const indented = (line) => /^[ \t]/.test(line);
  if (lines.length > 0 && indented(lines[0])) return null;
  const unsure = lines.some((line) =>
    indented(line)
      ? line.includes("disable-model-invocation")
      : !TOP_LINE.test(line),
  );
  if (unsure) return null;
  return lines.flatMap((line) => {
    const found = INVOCATION.exec(line);
    return found === null ? [] : [found[2]];
  });
}

function allowsModel(text) {
  const head = splitHeader(text);
  if (head.state !== "found") return head.state === "none";
  const values = invocationValues(head.inner);
  if (values === null || values.length > 1) return false;
  return values.every((value) => /^[ \t]*false[ \t]*(?:#.*)?$/i.test(value));
}

function preloadableSkills(context, names) {
  return names.filter((name) => {
    const text = skillText(context, name);
    return text !== null && allowsModel(text);
  });
}

function doubtedSkills(context, role, skills) {
  const named = [
    ...skills.filter((name) => name.startsWith("mca-")),
    ...(role.body.match(KIT_SKILL_NAMES) ?? []),
  ];
  return [...new Set(named)].flatMap((name) => skillDoubt(context, name) ?? []);
}

function withSkills(context, role) {
  const declared = skillNames(role);
  const doubts = doubtedSkills(context, role, declared);
  const marked = doubts.length > 0 ? { ...role, doubtedSkills: doubts } : role;
  const skills = declared.filter(
    (name) => !doubts.some((doubt) => doubt.name === name),
  );
  if (skills.length === 0) return marked;
  return { ...marked, skills, preload: preloadableSkills(context, skills) };
}

function nameList(role, key, what) {
  const value = role.data[key];
  if (value === undefined) return [];
  const fail = (why) => {
    throw new Error(`${role.source} role ${role.name}.md: ${key} ${why}`);
  };
  if (!Array.isArray(value)) fail(`must be a list of ${what} names`);
  const bad = value.find((item) => !isName(item));
  if (bad !== undefined) {
    fail(
      `entry ${JSON.stringify(bad)} is not a ${what} name (lower-case letters, digits and single hyphens, at most ${MAX_NAME} characters)`,
    );
  }
  const twice = value.find((item, index) => value.indexOf(item) !== index);
  if (twice !== undefined) fail(`lists ${twice} twice`);
  return value;
}

function skillNames(role) {
  const names = nameList(role, "skills", "skill");
  if (names.length > MAX_SKILLS) {
    throw new Error(
      `${role.source} role ${role.name}.md: skills may list at most ${MAX_SKILLS}, got ${names.length}`,
    );
  }
  return names;
}

const HELPER_RULES = [
  [(role) => !isName(role.name), "needs a lower-case hyphenated name"],
  [
    (role) => !isOneLine(role.data.description),
    "needs a description of one line of text",
  ],
  [(role) => role.data.access !== "read-only", "must be access: read-only"],
  [
    (role) => role.data.tools.includes("agents"),
    "may not list the agents tool",
  ],
  [
    (role) => role.data.tools.some((tool) => WRITE_TOOLS.includes(tool)),
    "may not list the write or edit tool",
  ],
];

function parentProblem(role, name, byName) {
  if (role.source === "overlay" && !OVERLAY_PARENTS.includes(name)) {
    return `an overlay role may be a helper of ${OVERLAY_PARENTS.join(", ")} only, not ${name}`;
  }
  if (HOOKS_FILE_KEYS.has(name)) {
    return `helperOf may not name ${name}: Antigravity reads that key in .agents/hooks.json as its own`;
  }
  if ((byName.get(name)?.data.helperOf?.length ?? 0) > 0) {
    return `helperOf names ${name}, which is a helper itself; a helper may not have helpers`;
  }
  return null;
}

function parentsOf(role, byName) {
  const names = nameList(role, "helperOf", "role");
  if (names.length === 0) return [];
  const fail = (why) => {
    throw new Error(`${role.source} role ${role.name}.md: ${why}`);
  };
  const broken = HELPER_RULES.find(([test]) => test(role));
  if (broken !== undefined) fail(`a helper (helperOf) ${broken[1]}`);
  for (const name of names) {
    const problem = parentProblem(role, name, byName);
    if (problem !== null) fail(problem);
  }
  return names.filter((name) => byName.has(name));
}

function link(helpers, parent, helper) {
  const list = helpers.get(parent) ?? [];
  if (!list.includes(helper)) helpers.set(parent, [...list, helper]);
}

function canHelp(role) {
  return role !== undefined && !HELPER_RULES.some(([test]) => test(role));
}

function helpersByParent(roles, byName) {
  const helpers = new Map();
  for (const role of roles) {
    for (const parent of parentsOf(role, byName)) link(helpers, parent, role);
  }
  for (const role of roles) {
    for (const name of role.wants ?? []) {
      const helper = byName.get(name);
      if (canHelp(helper)) link(helpers, role.name, helper);
    }
  }
  for (const [parent, list] of helpers) {
    if (list.length > MAX_HELPERS) {
      throw new Error(
        `role ${parent}: at most ${MAX_HELPERS} helpers, got ${list.length} (${list.map((role) => role.name).join(", ")})`,
      );
    }
  }
  return helpers;
}

function withHelpers(role, helpers) {
  if (helpers === undefined) return role;
  const { tools } = role.data;
  return {
    ...role,
    data: {
      ...role.data,
      tools: tools.includes("agents") ? tools : [...tools, "agents"],
    },
    helpers: helpers.map(({ name, data }) => ({
      name,
      description: data.description,
    })),
  };
}

export function helpersMap(roles) {
  return Object.fromEntries(
    roles
      .filter((role) => role.helpers !== undefined)
      .map((role) => [role.name, role.helpers.map(({ name }) => name)]),
  );
}

export function assertPluginRole(plugin, name, data) {
  if (Object.hasOwn(data, "helperOf")) {
    throw new Error(`${plugin}: role ${name} may not declare helperOf`);
  }
}

export function droppedHelpers(roles) {
  return roles.flatMap((role) =>
    (role.wants ?? [])
      .filter((name) => !role.helpers?.some((helper) => helper.name === name))
      .map((helper) => ({ role: role.name, plugin: role.plugin, helper })),
  );
}

export function loadRoles(
  coreDir,
  workspace,
  pluginRoles = [],
  entries = [],
  verified = true,
) {
  const byName = new Map();
  const sources = [
    coreSource(join(coreDir, "roles")),
    overlaySource(workspace),
  ];
  for (const entry of sources) {
    for (const role of readRoleDir(entry)) byName.set(role.name, role);
  }
  for (const role of pluginRoles) byName.set(role.name, role);
  const roles = [...byName.values()].sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
  );
  const helpers = helpersByParent(roles, byName);
  const context = { coreDir, workspace, entries, verified };
  return roles.map((role) =>
    withSkills(context, withHelpers(role, helpers.get(role.name))),
  );
}
