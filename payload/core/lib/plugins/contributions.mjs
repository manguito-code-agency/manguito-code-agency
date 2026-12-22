import { posix } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { parsePathRule, OVERLAY_SOURCE } from "../compiler/path-rules.mjs";
import { HOOKS_FILE_KEYS, assertPluginRole } from "../compiler/roles.mjs";
import { RESERVED_NAMES } from "../compiler/targets/antigravity.mjs";
import { parseFrontmatter } from "../frontmatter.mjs";
import { strictHeaderProblem } from "../header.mjs";
import { isUnprintable } from "../printable.mjs";
import { assertOwnImports, declaredScripts } from "./imports.mjs";
import { parseManifest } from "./manifest.mjs";
import { hasImport, leftOpen, runsOnLoad } from "./markdown.mjs";

const ROLE_KEYS = [
  "name",
  "description",
  "tier",
  "effort",
  "access",
  "alwaysOn",
  "tools",
];
const REQUIRED_ROLE_KEYS = ["name", "description", "tier", "effort", "tools"];
const ACCESS = [
  "read-only",
  "plans-only",
  "docs-only",
  "reports-only",
  "write",
];
const SHORT_NAME = /^(?=.{1,64}$)[a-z0-9]+(-[a-z0-9]+)*$/;
const BLOCK_MARKER = /<!--\s*(mca|agency):/;
const HARNESS_AGENTS = new Set([
  "claude",
  "claude-code-guide",
  "explore",
  "fork",
  "general-purpose",
  "output-style-setup",
  "plan",
  "statusline-setup",
]);
const SKILL_HEADER = {
  keys: [
    "name",
    "description",
    "license",
    "compatibility",
    "metadata",
    "version",
    "when_to_use",
    "argument-hint",
    "disable-model-invocation",
    "user-invocable",
  ],
  blocks: { metadata: "map" },
};
const RULE_HEADER = { keys: ["description"] };

export function explorerGrantText(connector, tools) {
  return `the kit's read-only explorer, which planner starts, may also use connector ${connector}: ${tools}`;
}

function stem(path) {
  return posix.basename(path, ".md");
}

function isOneLine(value) {
  return (
    typeof value === "string" &&
    value.trim() !== "" &&
    ![...value].some((char) => isUnprintable(char))
  );
}

function roleRules(kit) {
  const tools = Object.keys(kit.tools.claude).filter(
    (name) => name !== "agents",
  );
  return [
    ["description", isOneLine, "must be one line of text"],
    [
      "tier",
      (value) => Object.hasOwn(kit.tiers.claude, value),
      "is not a tier",
    ],
    [
      "effort",
      (value) => Object.hasOwn(kit.efforts.claude, value),
      "is not an effort",
    ],
    ["access", (value) => ACCESS.includes(value), "is not an access level"],
    [
      "alwaysOn",
      (value) => typeof value === "boolean",
      "must be true or false",
    ],
    [
      "tools",
      (value) =>
        Array.isArray(value) &&
        value.length > 0 &&
        value.every((tool) => tools.includes(tool)),
      `may only list ${tools.join(", ")}`,
    ],
  ];
}

function decoded(plugin, path, bytes) {
  let text = null;
  try {
    text = new globalThis.TextDecoder("utf-8", {
      fatal: true,
      ignoreBOM: true,
    }).decode(bytes);
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
  }
  if (text === null || text.includes("\0")) {
    throw new Error(`${plugin}: ${path} is not plain UTF-8 text`);
  }
  return text;
}

function assertHeader(plugin, what, text, header) {
  const problem = strictHeaderProblem(text, header);
  if (problem !== null) throw new Error(`${plugin}: ${what} ${problem}`);
}

function assertNoCommand(plugin, what, text) {
  if (runsOnLoad(text)) {
    throw new Error(
      `${plugin}: ${what} may not run commands when it loads (!\`...\`)`,
    );
  }
}

function assertNoImport(plugin, path, text) {
  if (hasImport(text)) {
    throw new Error(
      `${plugin}: ${path} holds an @path import; put the @ in backticks on a line without a link, or drop it`,
    );
  }
}

function parsedRole(plugin, path, text, { kit, harnesses }) {
  const name = stem(path);
  const fail = (why) => {
    throw new Error(`${plugin}: role ${name} ${why}`);
  };
  if (!SHORT_NAME.test(name)) fail("needs a lower-case hyphenated file name");
  if (HOOKS_FILE_KEYS.has(name) || HARNESS_AGENTS.has(name)) {
    fail("has a name the harness reserves");
  }
  assertNoCommand(plugin, `role ${name}`, text);
  if (harnesses.includes("antigravity") && RESERVED_NAMES.includes(name)) {
    fail("has a name Antigravity reserves");
  }
  const { data, body, hasFrontmatter } = parseFrontmatter(text);
  if (!hasFrontmatter) fail("has no frontmatter");
  assertPluginRole(plugin, name, data);
  const unknown = Object.keys(data).find((key) => !ROLE_KEYS.includes(key));
  if (unknown !== undefined) fail(`may not declare ${unknown}`);
  const missing = REQUIRED_ROLE_KEYS.find((key) => !(key in data));
  if (missing !== undefined) fail(`has no ${missing}`);
  if (data.name !== name) fail("has a name that differs from its file");
  const full = { access: "write", alwaysOn: true, ...data };
  const broken = roleRules(kit).find(([key, test]) => !test(full[key]));
  if (broken !== undefined) fail(`${broken[0]} ${broken[2]}`);
  assertNoImport(plugin, path, body);
  return {
    name,
    source: "plugin",
    plugin,
    harnesses,
    data: full,
    body: body.replace(/^\n+/, "").trimEnd(),
  };
}

function ruleText(plugin, path, text) {
  assertHeader(plugin, path, text, RULE_HEADER);
  assertNoCommand(plugin, path, text);
  const { body } = parseFrontmatter(text.replaceAll("\r\n", "\n"));
  if (BLOCK_MARKER.test(body)) {
    throw new Error(`${plugin}: ${path} holds a managed-block marker`);
  }
  assertNoImport(plugin, path, body);
  if (leftOpen(body)) {
    throw new Error(
      `${plugin}: ${path} leaves a code block, comment or HTML tag open`,
    );
  }
  return body.trim();
}

function pathRule(plugin, path, text, harnesses) {
  assertNoCommand(plugin, path, text);
  assertNoImport(plugin, path, text);
  const rule = {
    source: plugin,
    name: stem(path),
    label: `${plugin}: ${path}`,
    text,
  };
  if (plugin.startsWith(OVERLAY_SOURCE)) {
    throw new Error(`${rule.label}: the source "overlay" is reserved`);
  }
  const { file } = parsePathRule(rule);
  return { ...rule, file, harnesses };
}

function checkedSkill(plugin, installed, path, bytes) {
  const what = `skill ${installed}`;
  const text = decoded(plugin, path, bytes);
  assertNoCommand(plugin, what, text);
  assertHeader(plugin, `${what} (${path})`, text, SKILL_HEADER);
  assertNoImport(plugin, path, text);
  return text;
}

function renamed(text, installed) {
  const head = /^\uFEFF?---\r?\n[\s\S]*?\r?\n---/.exec(text)?.[0];
  if (head === undefined) return text;
  const named = head.replace(/^name:[^\r\n]*/m, `name: ${installed}`);
  return `${named}${text.slice(head.length)}`;
}

function skillOf(plugin, folder, { paths, read }) {
  const name = `${plugin}-${posix.basename(folder)}`;
  if (!SHORT_NAME.test(name)) {
    throw new Error(`${plugin}: skill ${name} is not a skill name`);
  }
  const files = paths
    .filter((path) => path.startsWith(`${folder}/`))
    .map((path) => {
      const rel = path.slice(folder.length + 1);
      const bytes = read(path);
      if (posix.basename(rel).toLowerCase() !== "skill.md") {
        return { rel, content: bytes };
      }
      const text = checkedSkill(plugin, name, path, bytes);
      if (rel !== "SKILL.md") return { rel, content: bytes };
      return { rel, content: Buffer.from(renamed(text, name)) };
    });
  return { name, files };
}

function assertWhenChoices(plugin, { connectors, requires }) {
  const choices = new Set(
    requires
      .filter((item) => item.kind === "config" && item.type === "choice")
      .map((item) => item.key),
  );
  const loose = connectors.find(
    (item) => item.when !== undefined && !choices.has(item.when.config),
  );
  if (loose !== undefined) {
    throw new Error(
      `${plugin}: connector ${loose.name} may only depend on a choice setting`,
    );
  }
}

function assertDistinct(plugin, what, names) {
  const twice = names.find((name, index) => names.indexOf(name) !== index);
  if (twice !== undefined) {
    throw new Error(`${plugin}: two ${what} are named ${twice}`);
  }
}

export function recordedProblem({ name, version, contributions }) {
  const {
    harnesses,
    requires = [],
    connectors = [],
    roleUses = {},
    hooks = [],
  } = contributions;
  const lists = ["roles", "rules", "pathRules", "skills"];
  const listed = lists.every(
    (key) =>
      Array.isArray(contributions[key]) &&
      contributions[key].every((path) => typeof path === "string"),
  );
  if (!listed) return "the recorded contributions are not lists of files";
  const contributes = { connectors, hooks };
  if (!isDeepStrictEqual(roleUses, {})) contributes.roleUses = roleUses;
  const parsed = parseManifest(
    JSON.stringify({
      schema: 1,
      name,
      version,
      minKit: "0.0.0",
      harnesses,
      requires,
      contributes,
    }),
  );
  return parsed.ok ? null : parsed.reason;
}

export function pluginItems(plugin, contributions, { paths, read, kit }) {
  const { harnesses } = contributions;
  const text = (path) => decoded(plugin, path, read(path));
  assertOwnImports(plugin, declaredScripts(contributions), { paths, read });
  const connectors = contributions.connectors ?? [];
  assertWhenChoices(plugin, {
    connectors,
    requires: contributions.requires ?? [],
  });
  const roles = contributions.roles.map((path) =>
    parsedRole(plugin, path, text(path), { kit, harnesses }),
  );
  const rules = contributions.rules
    .map((path) => ({ plugin, path, text: ruleText(plugin, path, text(path)) }))
    .filter((rule) => rule.text !== "");
  const pathRules = contributions.pathRules.map((path) =>
    pathRule(plugin, path, text(path), harnesses),
  );
  const skills = contributions.skills.map((folder) =>
    skillOf(plugin, folder, { paths, read }),
  );
  assertDistinct(
    plugin,
    "roles",
    roles.map((role) => role.name),
  );
  assertDistinct(
    plugin,
    "path rules",
    pathRules.map((rule) => rule.name),
  );
  assertDistinct(
    plugin,
    "skills",
    skills.map((skill) => skill.name),
  );
  return { plugin, harnesses, roles, rules, pathRules, skills, connectors };
}

export function chosenValues({ connectors = [] }, values) {
  return Object.fromEntries(
    connectors
      .map((item) => item.when?.config)
      .filter((key) => key !== undefined && Object.hasOwn(values, key))
      .map((key) => [key, values[key]]),
  );
}

export function isWanted({ when }, choices = {}) {
  return when === undefined || choices[when.config] === when.is;
}
