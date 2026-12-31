import { isAbsolute, join } from "node:path";
import { foldCase } from "./paths.mjs";

export const KIT_FOLDERS = [".agents", ".claude"];
export const KIT_RECORDS = [
  ".agents/kit.json",
  ".agents/kit.lock.json",
  ".agents/hooks.json",
];
export const CONNECTOR_FILES = [".mcp.json", ".agents/mcp_config.json"];
export const ENGINE_FILES = ["engine.json", "workspaces.json"];
export const KIT_SCRIPTS = ["mca.mjs", "agency.mjs"];
export const KIT_CLI_NAMES = new Set(KIT_SCRIPTS);
export const KIT_COMMANDS = ["mca", "mca-kit"];
export const KIT_PROGRAMS = new Set([...KIT_COMMANDS, ...KIT_SCRIPTS]);
export const LAUNCHER_MARK = "mca launcher (manguito-code-agency)";
const LAUNCHER_STATE = ".path-command.json";
const KIT_ROOTS = [...KIT_FOLDERS, "kit.json", "hooks.json", "core"];
const GLOB_CHARS = /[*?[]/;
const ABSOLUTE = /^(?:[/\\]|[A-Za-z]:)/;
const MAX_PATTERN_CHARS = 1024;
const MAX_BRACE_NAMES = 64;

function classEnd(pattern, at) {
  let end = at + 1;
  if (pattern[end] === "!" || pattern[end] === "^") end += 1;
  if (pattern[end] === "]") end += 1;
  while (end < pattern.length && pattern[end] !== "]") end += 1;
  return end < pattern.length ? end : -1;
}

function classTest(pattern, at, end) {
  let from = at + 1;
  const negated = pattern[from] === "!" || pattern[from] === "^";
  if (negated) from += 1;
  const members = pattern.slice(from, end);
  return (char) => {
    let hit = false;
    for (let i = 0; i < members.length; i += 1) {
      if (members[i + 1] === "-" && i + 2 < members.length) {
        hit ||= char >= members[i] && char <= members[i + 2];
        i += 2;
      } else {
        hit ||= char === members[i];
      }
    }
    return hit !== negated;
  };
}

function patternTokens(pattern) {
  const tokens = [];
  for (let at = 0; at < pattern.length; at += 1) {
    const ch = pattern[at];
    const end = ch === "[" ? classEnd(pattern, at) : -1;
    if (ch === "*") {
      tokens.push({ star: true });
    } else if (ch === "?") {
      tokens.push({ test: () => true });
    } else if (end > 0) {
      tokens.push({ test: classTest(pattern, at, end) });
      at = end;
    } else {
      tokens.push({ test: (char) => char === ch });
    }
  }
  return tokens;
}

function globMatches(pattern, text) {
  if (pattern.length > MAX_PATTERN_CHARS) return true;
  const tokens = patternTokens(pattern);
  let p = 0;
  let t = 0;
  let starAt = -1;
  let resume = 0;
  while (t < text.length) {
    if (p < tokens.length && tokens[p].star) {
      starAt = p;
      resume = t;
      p += 1;
    } else if (p < tokens.length && tokens[p].test(text[t])) {
      p += 1;
      t += 1;
    } else if (starAt >= 0) {
      p = starAt + 1;
      resume += 1;
      t = resume;
    } else {
      return false;
    }
  }
  while (p < tokens.length && tokens[p].star) p += 1;
  return p === tokens.length;
}

function mayMatchHidden(pattern) {
  return pattern.startsWith(".") || pattern.startsWith("[");
}

function braceGroupEnd(text, open) {
  let depth = 0;
  for (let at = open; at < text.length; at += 1) {
    if (text[at] === "{") depth += 1;
    if (text[at] === "}") depth -= 1;
    if (depth === 0) return at;
  }
  return -1;
}

function braceChoices(inner) {
  const choices = [];
  let depth = 0;
  let from = 0;
  for (let at = 0; at < inner.length; at += 1) {
    if (inner[at] === "{") depth += 1;
    if (inner[at] === "}") depth -= 1;
    if (inner[at] === "," && depth === 0) {
      choices.push(inner.slice(from, at));
      from = at + 1;
    }
  }
  choices.push(inner.slice(from));
  return choices;
}

function expandBraces(part) {
  const open = part.indexOf("{");
  if (open === -1) return [part];
  const close = braceGroupEnd(part, open);
  if (close === -1) return null;
  const head = part.slice(0, open);
  const tail = part.slice(close + 1);
  const expanded = [];
  for (const choice of braceChoices(part.slice(open + 1, close))) {
    const rest = expandBraces(head + choice + tail);
    if (rest === null) return null;
    expanded.push(...rest);
    if (expanded.length > MAX_BRACE_NAMES) return null;
  }
  return expanded;
}

function matchesAny(part, names) {
  if (part.includes("{")) {
    if (part.length > MAX_PATTERN_CHARS) return true;
    const alternatives = expandBraces(part);
    if (alternatives === null) return true;
    return alternatives.some((alternative) => matchesAny(alternative, names));
  }
  if (!GLOB_CHARS.test(part)) return names.includes(part);
  return names.some(
    (name) =>
      (!name.startsWith(".") || mayMatchHidden(part)) &&
      globMatches(part, name),
  );
}

function foldedParts(path) {
  const parts = [];
  for (const part of path.replaceAll("\\", "/").split("/")) {
    if (part === "" || part === ".") continue;
    if (part === ".." && parts.length > 0 && parts.at(-1) !== "..") {
      parts.pop();
    } else {
      parts.push(foldCase(part));
    }
  }
  while (parts[0] === "..") parts.shift();
  return parts;
}

export function namesKitItem(path) {
  if (ABSOLUTE.test(path)) return false;
  const parts = foldedParts(path);
  if (parts.length === 0) return false;
  return (
    matchesAny(parts[0], KIT_ROOTS) ||
    parts.some((part) => matchesAny(part, KIT_FOLDERS))
  );
}

function appData(env, homedir, variable, leaf) {
  const set = env[variable] ?? "";
  return isAbsolute(set) ? set : join(homedir, "AppData", leaf);
}

export function launcherPlaces({ env, homedir, platform = process.platform }) {
  const windows = platform === "win32";
  const bin = windows
    ? join(appData(env, homedir, "LOCALAPPDATA", "Local"), "mca", "bin")
    : join(homedir, ".local", "bin");
  const state = windows
    ? join(appData(env, homedir, "APPDATA", "Roaming"), "mca")
    : join(homedir, ".config", "mca");
  const files = KIT_COMMANDS.flatMap((name) => [name, `${name}.cmd`]);
  return [
    ...files.map((name) => ({ folder: bin, name, marked: true })),
    { folder: state, name: LAUNCHER_STATE, marked: false },
  ];
}
