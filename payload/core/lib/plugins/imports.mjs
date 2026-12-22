import { posix } from "node:path";

const SCRIPT = /\.(mjs|cjs|js)$/i;
const DEV_ONLY = [
  /^(tests?|scripts)\//,
  /(^|\/)assets\//,
  /\.test\.(mjs|cjs|js)$/i,
  /^[^/]*\.config\.(mjs|cjs|js)$/i,
];
const WORD = /[\p{ID_Start}$_#][\p{ID_Continue}$\u200C\u200D]*/uy;
const NUMBER = /\.?\d[\w.]*/y;
const STRING = /"(?:[^"\\\n]|\\[\s\S])*"|'(?:[^'\\\n]|\\[\s\S])*'/y;
const REGEX = /\/(?![*/])(?:[^/\\[\n]|\\.|\[(?:[^\]\\\n]|\\.)*\])+\/[a-z]*/y;
const BEFORE_REGEX = new Set(
  "return typeof instanceof in of new delete void throw case do else yield await".split(
    " ",
  ),
);

function at(pattern, text, index) {
  pattern.lastIndex = index;
  return pattern.exec(text)?.[0] ?? null;
}

function regexMayStart(last) {
  if (last === undefined) return true;
  if (last.type === "word") return BEFORE_REGEX.has(last.value);
  if (last.type !== "punct") return false;
  return last.value !== ")" && last.value !== "]";
}

function skipped(source, index) {
  if (source.startsWith("//", index)) {
    const end = source.indexOf("\n", index);
    return end === -1 ? source.length : end;
  }
  if (source.startsWith("/*", index)) {
    const end = source.indexOf("*/", index + 2);
    return end === -1 ? source.length : end + 2;
  }
  return /\s/.test(source[index]) ? index + 1 : null;
}

function templatePart(source, index) {
  for (let end = index; end < source.length; end += 1) {
    if (source[end] === "\\") end += 1;
    else if (source[end] === "`") return { end: end + 1, open: false };
    else if (source.startsWith("${", end)) return { end: end + 2, open: true };
  }
  return { end: source.length, open: false };
}

function tokens(source) {
  const found = [];
  const braces = [];
  let index = source.startsWith("#!") ? source.indexOf("\n") + 1 : 0;
  if (index === 0 && source.startsWith("#!")) return found;
  const push = (type, value, end, extra = {}) => {
    found.push({ type, value, index, ...extra });
    index = end;
  };
  const template = (from, type) => {
    const part = templatePart(source, from);
    if (part.open) braces.push("template");
    const value = source.slice(from, part.end - (part.open ? 2 : 1));
    push(type, value, part.end, { partial: part.open });
  };
  while (index < source.length) {
    const next = skipped(source, index);
    if (next !== null) {
      index = next;
      continue;
    }
    const char = source[index];
    const word = at(WORD, source, index);
    const literal = word ?? at(NUMBER, source, index);
    const string = at(STRING, source, index);
    const regex =
      char === "/" && regexMayStart(found.at(-1))
        ? at(REGEX, source, index)
        : null;
    if (literal !== null) {
      push(word === null ? "number" : "word", literal, index + literal.length);
    } else if (string !== null) {
      push("string", string.slice(1, -1), index + string.length, {
        partial: false,
      });
    } else if (regex !== null) {
      push("regex", regex, index + regex.length);
    } else if (char === "`") {
      template(index + 1, "template");
    } else if (char === "}" && braces.at(-1) === "template") {
      braces.pop();
      template(index + 1, "chunk");
    } else {
      if (char === "{") braces.push("block");
      if (char === "}") braces.pop();
      push("punct", char, index + 1);
    }
  }
  return found;
}

function requireNames(list) {
  const names = new Set(["require"]);
  list.forEach((token, index) => {
    if (
      token.value === "createRequire" &&
      list[index - 1]?.value === "=" &&
      list[index - 2]?.type === "word"
    ) {
      names.add(list[index - 2].value);
    }
  });
  return names;
}

function closing(list, open) {
  let depth = 0;
  for (let index = open; index < list.length; index += 1) {
    if (list[index].value === "(") depth += 1;
    if (list[index].value === ")") depth -= 1;
    if (depth === 0) return index;
  }
  return list.length;
}

const quoted = (token) => (token?.type === "string" ? token : null);
const specifier = (token) =>
  token?.type === "template" ? token : quoted(token);
const call = (list, open) =>
  list[open]?.value === "(" ? specifier(list[open + 1]) : null;

function specifierAt(list, index, names) {
  const token = list[index];
  if (token.type !== "word") return null;
  const dotted = list[index - 1]?.value === ".";
  const next = list[index + 1];
  if (token.value === "from") return dotted ? null : quoted(next);
  if (token.value === "import") {
    if (next?.value !== ".") return quoted(next) ?? call(list, index + 1);
    const meta = list[index + 2]?.value === "meta";
    const resolve = list[index + 4]?.value === "resolve";
    return meta && resolve ? call(list, index + 5) : null;
  }
  if (token.value === "createRequire") {
    return next?.value === "("
      ? call(list, closing(list, index + 1) + 1)
      : null;
  }
  if (!names.has(token.value)) return null;
  if (next?.value === "." && list[index + 2]?.value === "resolve") {
    return call(list, index + 3);
  }
  return call(list, index + 1);
}

export function specifiers(source) {
  const list = tokens(source);
  const names = requireNames(list);
  return list.flatMap((_, index) => {
    const found = specifierAt(list, index, names);
    if (found === null) return [];
    const line = source.slice(0, found.index).split("\n").length;
    return [{ value: found.value, partial: found.partial, line }];
  });
}

const relative = (value) => /^\.\.?(\/|$)/.test(value);

function escapes(path, value) {
  const target = posix.join(posix.dirname(path), value);
  return (
    /[%\\]/.test(value) ||
    value.split("/").includes("node_modules") ||
    target === ".." ||
    target.startsWith("../")
  );
}

function problemOf(path, { value, partial }) {
  if (partial && value === "") return null;
  if (value.startsWith("node:")) return null;
  if (!relative(value)) {
    return `imports "${value}"; a script may import node: modules and its own files only`;
  }
  return escapes(path, value)
    ? `imports "${value}", which leaves the plugin folder`
    : null;
}

function localTargets(path, imports, scripts) {
  return imports
    .filter(({ value, partial }) => !partial && relative(value))
    .flatMap(({ value }) => {
      const base = posix.join(posix.dirname(path), value);
      return ["", ".js", ".cjs", ".mjs", "/index.js", "/index.cjs"]
        .map((end) => `${base}${end}`)
        .filter((target) => scripts.has(target));
    });
}

export function declaredScripts({ hooks = [], commands, provides }) {
  return [
    ...hooks.map((hook) => hook.script),
    ...Object.values(commands ?? {}),
    ...Object.values(provides ?? {}).map((provider) => provider.script),
  ];
}

export function assertOwnImports(plugin, declared, { paths, read }) {
  const scripts = new Set(paths.filter((path) => SCRIPT.test(path)));
  const queue = [
    ...declared.filter((path) => scripts.has(path)),
    ...[...scripts].filter((path) => !DEV_ONLY.some((dev) => dev.test(path))),
  ];
  const seen = new Set();
  while (queue.length > 0) {
    const path = queue.shift();
    if (seen.has(path)) continue;
    seen.add(path);
    const imports = specifiers(read(path).toString("utf8"));
    for (const found of imports) {
      const problem = problemOf(path, found);
      if (problem !== null) {
        throw new Error(`${plugin}: ${path} line ${found.line} ${problem}`);
      }
    }
    queue.push(...localTargets(path, imports, scripts));
  }
}
