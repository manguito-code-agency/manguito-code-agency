import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { sha256 } from "../digest.mjs";
import { parseFrontmatter } from "../frontmatter.mjs";
import { isUnprintable } from "../printable.mjs";
import { overlayNames, plainProblem, readPlainFile } from "../safe-path.mjs";
import { allTargets } from "./targets/index.mjs";
import { generatedBy } from "./targets/shared.mjs";

export const PATH_RULES_DIR = ".agents/overlay/path-rules";
export const OVERLAY_SOURCE = "overlay";

const NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const RULE_FILE_RE = /^mca-[a-z0-9-]+\.md$/;
const HASH_LINE_RE = /^content-hash: ([0-9a-f]{64})\n/m;
const BRACES_RE = /\{([^{}]*)\}/;
const KEYS = new Set(["paths", "description"]);
const MAX_NAME = 64;
const MAX_PATTERN = 256;
const MAX_GLOBS = 64;
const MAX_DESCRIPTION = 300;
const MAX_FILE_BYTES = 24000;

const BAD_PATTERN = [
  [(glob) => glob === "", "is empty"],
  [(glob) => glob !== glob.trim(), "starts or ends with a space"],
  [(glob) => /[\\"]/.test(glob), "holds a backslash or a quote"],
  [(glob) => /^[/~!]|^[A-Za-z]:/.test(glob), "must be a relative pattern"],
  [(glob) => glob.split("/").includes(".."), "leaves the workspace with '..'"],
  [(glob) => glob.includes(","), "holds a comma outside a brace group"],
];

function hasControl(text, { allowNewline = false } = {}) {
  return [...text].some(
    (char) =>
      !(allowNewline && char === "\n") &&
      (isUnprintable(char) || char === "\u2028" || char === "\u2029"),
  );
}

function expandBraces(pattern, fail) {
  let list = [pattern];
  while (list.some((item) => BRACES_RE.test(item))) {
    list = list.flatMap((item) => {
      const group = BRACES_RE.exec(item);
      if (group === null) return [item];
      const options = group[1].split(",");
      if (options.length < 2) fail("has a brace group without a comma");
      const head = item.slice(0, group.index);
      const tail = item.slice(group.index + group[0].length);
      return options.map((option) => `${head}${option}${tail}`);
    });
    if (list.length > MAX_GLOBS) fail(`expands to over ${MAX_GLOBS} globs`);
  }
  if (list.some((item) => /[{}]/.test(item))) fail("has unbalanced braces");
  return list;
}

function checkedGlobs(pattern, label) {
  const fail = (why) => {
    throw new Error(`${label}: path ${JSON.stringify(pattern)} ${why}`);
  };
  if (typeof pattern !== "string") fail("is not a string");
  if (pattern.length > MAX_PATTERN) fail(`is over ${MAX_PATTERN} characters`);
  if (hasControl(pattern)) fail("holds a control character");
  const globs = expandBraces(pattern, fail);
  for (const glob of globs) {
    const broken = BAD_PATTERN.find(([test]) => test(glob));
    if (broken !== undefined) fail(broken[1]);
  }
  return globs;
}

function checkedDescription(value, label) {
  if (value === undefined) return null;
  const valid =
    typeof value === "string" &&
    value.trim() !== "" &&
    value.length <= MAX_DESCRIPTION &&
    !hasControl(value);
  if (!valid) {
    throw new Error(
      `${label}: description must be one line of 1 to ${MAX_DESCRIPTION} characters`,
    );
  }
  return value;
}

function checkName(value, what, label) {
  const valid =
    typeof value === "string" &&
    value.length <= MAX_NAME &&
    NAME_RE.test(value);
  if (!valid) {
    throw new Error(
      `${label}: ${what} must be lower-case letters, digits and single hyphens, at most ${MAX_NAME} characters`,
    );
  }
}

export function parsePathRule({ source, name, text, label }) {
  const where = label ?? `${source} path rule ${name}`;
  checkName(source, "source", where);
  checkName(name, "name", where);
  const normal = text.replace(/^\uFEFF/, "").replaceAll("\r\n", "\n");
  if (hasControl(normal, { allowNewline: true })) {
    throw new Error(`${where}: holds a control character`);
  }
  let parsed;
  try {
    parsed = parseFrontmatter(normal);
  } catch (error) {
    throw new Error(`${where}: ${error.message}`, { cause: error });
  }
  const { data, body, hasFrontmatter } = parsed;
  if (!hasFrontmatter) throw new Error(`${where}: missing frontmatter`);
  const unknown = Object.keys(data).find((key) => !KEYS.has(key));
  if (unknown !== undefined) {
    throw new Error(`${where}: unknown key ${unknown}`);
  }
  const patterns = data.paths === undefined ? [] : [data.paths].flat();
  if (data.paths !== undefined && patterns.length === 0) {
    throw new Error(`${where}: paths is empty`);
  }
  const globs = [
    ...new Set(patterns.flatMap((item) => checkedGlobs(item, where))),
  ];
  if (globs.length > MAX_GLOBS) {
    throw new Error(`${where}: over ${MAX_GLOBS} globs`);
  }
  const description = checkedDescription(data.description, where);
  if (patterns.length === 0 && description === null) {
    throw new Error(`${where}: needs paths or a description`);
  }
  const content = body.replace(/^\n+/, "").trimEnd();
  if (content === "") throw new Error(`${where}: has no rule text`);
  return {
    source,
    name,
    label: where,
    file: `mca-${source}-${name}.md`,
    patterns,
    globs,
    description,
    body: content,
  };
}

function overlayRules(root) {
  return overlayNames(root, PATH_RULES_DIR).map((file) =>
    parsePathRule({
      source: OVERLAY_SOURCE,
      name: file.slice(0, -3),
      text: readPlainFile(root, `${PATH_RULES_DIR}/${file}`),
      label: `${PATH_RULES_DIR}/${file}`,
    }),
  );
}

function providedRules(provided) {
  return provided.map((rule) => {
    const parsed = parsePathRule(rule);
    if (parsed.source.startsWith(OVERLAY_SOURCE)) {
      throw new Error(`${parsed.label}: the source "overlay" is reserved`);
    }
    return { ...parsed, harnesses: rule.harnesses };
  });
}

export function ruleState(text) {
  const normal = text.replaceAll("\r\n", "\n");
  try {
    if (parseFrontmatter(normal).data["generated-by"] !== generatedBy) {
      return "foreign";
    }
  } catch {
    return "foreign";
  }
  const found = HASH_LINE_RE.exec(normal);
  const intact =
    found !== null && sha256(normal.replace(HASH_LINE_RE, "")) === found[1];
  return intact ? "kit" : "edited";
}

export function isPathRulePath(path) {
  return allTargets().some((target) => {
    const head = `${target.rulesDir}/`;
    return path.startsWith(head) && RULE_FILE_RE.test(path.slice(head.length));
  });
}

function ruleNames(root, dir) {
  if (plainProblem(root, dir, { kind: "folder" }) !== null) return [];
  try {
    return readdirSync(join(root, dir))
      .filter((name) => RULE_FILE_RE.test(name))
      .sort();
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return [];
    throw error;
  }
}

export function ruleFiles(root) {
  return allTargets()
    .flatMap((target) =>
      ruleNames(root, target.rulesDir).map(
        (name) => `${target.rulesDir}/${name}`,
      ),
    )
    .filter((path) => plainProblem(root, path) === null)
    .map((path) => {
      const abs = join(root, path);
      return { path, abs, state: ruleState(readFileSync(abs, "utf8")) };
    });
}

function compiledEntry(root, { path, content, plugin }) {
  const owned = plugin === undefined ? {} : { plugin };
  const entry = {
    path,
    kind: "agent",
    content,
    abs: join(root, path),
    ...owned,
  };
  const problem = plainProblem(root, path);
  if (problem !== null) {
    return { ...entry, skip: problem.message, refused: true };
  }
  const existing = existsSync(entry.abs)
    ? readFileSync(entry.abs, "utf8")
    : null;
  const state = existing === null ? "kit" : ruleState(existing);
  if (state === "foreign") {
    return {
      ...entry,
      skip: "exists without generated-by; not overwritten",
      refused: false,
    };
  }
  if (state === "edited") {
    return {
      ...entry,
      skip: "edited by hand since generated-by wrote it; kept",
      refused: false,
    };
  }
  return { ...entry, existing };
}

function compile(rules, targets) {
  const files = new Map();
  for (const target of targets) {
    for (const rule of rules) {
      if (rule.harnesses?.includes(target.id) === false) continue;
      const file = target.renderPathRule(rule);
      if (file === null) continue;
      if (files.has(file.path)) {
        throw new Error(
          `${rule.label}: two path rules compile to ${file.path}`,
        );
      }
      if (Buffer.byteLength(file.content) > MAX_FILE_BYTES) {
        throw new Error(
          `${rule.label}: compiles to over ${MAX_FILE_BYTES} bytes`,
        );
      }
      const owned =
        rule.source === OVERLAY_SOURCE ? {} : { plugin: rule.source };
      files.set(file.path, { ...file, ...owned });
    }
  }
  return [...files.values()];
}

export function planPathRules({ root, targets, provided, keep = new Set() }) {
  const rules = [...overlayRules(root), ...providedRules(provided ?? [])];
  const entries = compile(rules, targets).map((file) =>
    compiledEntry(root, file),
  );
  const planned = new Set(entries.map((entry) => entry.path));
  const managed = provided === undefined ? `mca-${OVERLAY_SOURCE}-` : "mca-";
  const stale = ruleFiles(root).filter(
    ({ path, state }) =>
      !planned.has(path) &&
      !keep.has(path) &&
      state !== "foreign" &&
      path.slice(path.lastIndexOf("/") + 1).startsWith(managed),
  );
  const kept = stale
    .filter(({ state }) => state === "edited")
    .map(({ path, abs }) => ({
      path,
      abs,
      kind: "agent",
      skip: "source is gone but the generated-by file was edited by hand; kept",
      refused: false,
    }));
  return {
    rules,
    entries: [...entries, ...kept],
    removals: stale.filter(({ state }) => state === "kit"),
  };
}
