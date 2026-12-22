import { parseFrontmatter } from "./frontmatter.mjs";

const FRONTMATTER = /^---\n([\s\S]*?)\n---[ \t]*(?:\n|$)/;
const OTHER_BREAKS = /[\r\u0085\u2028\u2029]/;
const UNSEEN_LEAD = /^[\s\p{Cf}\p{Default_Ignorable_Code_Point}\u0085]+/u;
const UNSEEN = /(?!\t)[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const TOP_LINE = /^([A-Za-z][A-Za-z0-9_-]*):(?: +(.*))?$/;
const LIST_LINE = /^ *- +(\S.*)$/;
const MAP_LINE = /^ +[A-Za-z0-9_.-]+: +(\S.*)$/;
const INDICATOR = /^(?:[{}&*!|>%@`,\]#]|[?:-](?: |$))/;

export function splitHeader(text) {
  const normal = text.replace(/^\uFEFF/, "").replaceAll("\r\n", "\n");
  if (OTHER_BREAKS.test(normal)) return { state: "unsure" };
  if (!normal.trimStart().startsWith("---")) return { state: "none", normal };
  const head = FRONTMATTER.exec(normal);
  return head === null
    ? { state: "unsure" }
    : { state: "found", whole: head[0], inner: head[1], normal };
}

function readable(value) {
  if (INDICATOR.test(value)) return false;
  if (!/^["'[]/.test(value)) return true;
  if (value.startsWith("[") && /[[{&*!]/.test(value.slice(1))) return false;
  try {
    parseFrontmatter(`---\nvalue: ${value}\n---\n`);
    return true;
  } catch {
    return false;
  }
}

function nested(line, kind) {
  const found =
    LIST_LINE.exec(line) ?? (kind === "map" ? MAP_LINE.exec(line) : null);
  return found !== null && readable(found[1].trim());
}

function headerProblem(lines, keys, blocks) {
  const seen = new Set();
  let open = null;
  for (const line of lines) {
    if (UNSEEN.test(line)) return "holds an invisible or control character";
    if (/^[ \t]*$/.test(line) || line.startsWith("#")) continue;
    if (/^[ -]/.test(line)) {
      if (open === null || !nested(line, open)) {
        return "has an indented or list line that cannot be read";
      }
      continue;
    }
    const top = TOP_LINE.exec(line);
    if (top === null) return "has a line that is not `key: value`";
    const [, key, raw = ""] = top;
    if (!keys.includes(key)) return `may not declare ${key}`;
    if (seen.has(key)) return `declares ${key} twice`;
    seen.add(key);
    const value = raw.trim();
    open = value === "" ? (blocks[key] ?? null) : null;
    if (value === "" && open === null) return `has no value for ${key}`;
    if (value !== "" && !readable(value)) {
      return `has a value for ${key} that cannot be read`;
    }
  }
  return null;
}

export function strictHeaderProblem(text, { keys, blocks = {} }) {
  if (!text.replace(UNSEEN_LEAD, "").startsWith("---")) return null;
  const split = splitHeader(text);
  const exact =
    split.state === "found" &&
    split.normal.startsWith("---\n") &&
    /\n---\n?$/.test(split.whole);
  if (!exact) return "starts like a header that cannot be read";
  return headerProblem(split.inner.split("\n"), keys, blocks);
}
