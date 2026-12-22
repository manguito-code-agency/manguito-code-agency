import { extname } from "node:path";

const BLOCK_OPEN = "/" + "*";
const BLOCK_CLOSE = "*" + "/";
const DOC_OPEN = BLOCK_OPEN + "*";

const STYLES = {
  ".ts": "c",
  ".tsx": "c",
  ".mts": "c",
  ".cts": "c",
  ".js": "c",
  ".jsx": "c",
  ".mjs": "c",
  ".cjs": "c",
  ".py": "hash",
  ".sh": "hash",
  ".bash": "hash",
  ".zsh": "hash",
  ".sql": "sql",
};

export const SCANNED_PATHSPECS = Object.keys(STYLES).map(
  (ext) => `:(icase,glob)**/*${ext}`,
);

const ALLOWED =
  /TODO\(|FIXME\(|eslint|prettier-ignore|biome-ignore|istanbul ignore|c8 ignore|webpackChunkName|shellcheck|^#!|#\s*(?:type: ignore|noqa|pragma:|pylint:|fmt:|-\*-|mypy:|pyright:)/;
const CAST_CODE = /\bas\s+any\b|\bas\s+unknown\b/;
const CAST_DIRECTIVE = /@ts[-](?:ignore|expect-error|nocheck)/;
const JSDOC_TAGS = new Set([
  "param",
  "returns",
  "return",
  "type",
  "typedef",
  "import",
  "template",
  "property",
  "prop",
  "callback",
  "this",
  "extends",
  "satisfies",
  "public",
]);
const NAMED_TAGS = new Set(["param", "property", "prop"]);
const REGEX_BREAK = "(,=:[!&|?{};+-*%<>~^";
const REGEX_KEYWORDS = new Set([
  "return",
  "typeof",
  "case",
  "in",
  "of",
  "void",
  "delete",
  "throw",
]);

export function styleOf(path) {
  return STYLES[extname(path).toLowerCase()] ?? null;
}

function skipQuoted(line, from) {
  const quote = line[from];
  let i = from + 1;
  while (i < line.length && line[i] !== quote) i += line[i] === "\\" ? 2 : 1;
  return i + 1;
}

function skipRegex(line, from) {
  let i = from + 1;
  let inClass = false;
  while (i < line.length && (inClass || line[i] !== "/")) {
    if (line[i] === "\\") i += 1;
    else if (line[i] === "[") inClass = true;
    else if (line[i] === "]") inClass = false;
    i += 1;
  }
  i += 1;
  while (/[a-z]/i.test(line[i] ?? "")) i += 1;
  return i;
}

function startsComment(style, line, i) {
  const ch = line[i];
  const next = line[i + 1];
  if (style === "c") return ch === "/" && next === "/";
  if (style === "sql") return ch === "-" && next === "-";
  return ch === "#" && (i === 0 || /\s/.test(line[i - 1]));
}

function opensBlock(style, line, i) {
  return style !== "hash" && line.startsWith(BLOCK_OPEN, i);
}

function quotesFor(style) {
  return style === "c" ? "'\"`" : "'\"";
}

export function splitLine(line, style) {
  let code = "";
  const comments = [];
  let previous = "";
  let word = "";
  let i = 0;
  while (i < line.length) {
    const ch = line[i];
    if (startsComment(style, line, i)) {
      comments.push(line.slice(i));
      break;
    }
    if (opensBlock(style, line, i)) {
      const end = line.indexOf(BLOCK_CLOSE, i + 2);
      if (end === -1) {
        comments.push(line.slice(i));
        return { code, comments, blockOpen: true };
      }
      comments.push(line.slice(i, end + 2));
      code += " ";
      i = end + 2;
    } else if (quotesFor(style).includes(ch)) {
      code += " ";
      previous = "0";
      word = "";
      i = skipQuoted(line, i);
    } else if (
      style === "c" &&
      ch === "/" &&
      (previous === "" ||
        REGEX_BREAK.includes(previous) ||
        REGEX_KEYWORDS.has(word))
    ) {
      code += " ";
      previous = "0";
      word = "";
      i = skipRegex(line, i);
    } else {
      code += ch;
      if (!/\s/.test(ch)) previous = ch;
      word = /\w/.test(ch) ? word + ch : "";
      i += 1;
    }
  }
  return { code, comments, blockOpen: false };
}

function isDelimiterOnly(comment) {
  return comment.replace(/[\s*/#-]/g, "") === "";
}

function braceDelta(line) {
  let delta = 0;
  for (const ch of line) {
    if (ch === "{") delta += 1;
    if (ch === "}") delta -= 1;
  }
  return delta;
}

function isTagOnlyBlock(lines) {
  const block = lines.join("\n");
  const open = block.indexOf(DOC_OPEN) + 3;
  const close = block.lastIndexOf(BLOCK_CLOSE);
  const body = block.slice(open, close < open ? undefined : close);
  let depth = 0;
  for (const raw of body.split("\n")) {
    const line = raw.replace(/^\s*\*?\s?/, "").trim();
    if (line === "") continue;
    if (depth > 0) {
      depth += braceDelta(line);
      continue;
    }
    const tag = /^@(\w+)\s*(.*)$/.exec(line);
    if (!tag || !JSDOC_TAGS.has(tag[1])) return false;
    depth = braceDelta(tag[2]);
    if (depth !== 0) continue;
    const rest = tag[2].replace(/^\{.*\}\s*/, "");
    if (NAMED_TAGS.has(tag[1]) && /^\S+\s+\S/.test(rest)) return false;
    if (tag[1] === "returns" && rest !== "") return false;
  }
  return true;
}

function commentFinding(comment) {
  const trimmed = comment.trim();
  if (isDelimiterOnly(trimmed) || ALLOWED.test(trimmed)) return null;
  return CAST_DIRECTIVE.test(trimmed) ? "cast" : "comment";
}

export function scanLines(lines, { style, jsdoc = "none" }) {
  const found = [];
  const flag = (index, kind) => {
    if (lines[index].added) {
      found.push({
        line: index + 1,
        kind,
        text: lines[index].text.trim(),
      });
    }
  };
  let i = 0;
  while (i < lines.length) {
    const parts = splitLine(lines[i].text, style);
    if (style === "c" && CAST_CODE.test(parts.code)) flag(i, "cast");
    let end = i;
    if (parts.blockOpen) {
      while (end < lines.length - 1 && !lines[end].text.includes(BLOCK_CLOSE)) {
        end += 1;
      }
    }
    const blockLines = lines.slice(i, end + 1).map((line) => line.text);
    const tagOnly =
      parts.blockOpen &&
      jsdoc === "tags" &&
      lines[i].text.trim().startsWith(DOC_OPEN) &&
      isTagOnlyBlock(blockLines);
    for (let k = i; k <= end; k += 1) {
      const comments = k === i ? parts.comments : [lines[k].text];
      for (const comment of comments) {
        const kind = commentFinding(comment);
        if (kind === "cast") flag(k, "cast");
        else if (kind === "comment" && !tagOnly) flag(k, "comment");
      }
    }
    i = end + 1;
  }
  return dedupe(found);
}

function dedupe(found) {
  const seen = new Set();
  return found.filter((item) => {
    const key = `${item.line}:${item.kind}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function scanText(text, options, addedLines = null) {
  const lines = text.split("\n").map((line, index) => ({
    text: line,
    added: addedLines === null || addedLines.has(index + 1),
  }));
  return scanLines(lines, options);
}
