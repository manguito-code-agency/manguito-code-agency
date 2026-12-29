import { splitSegments, tokenize } from "./shell.mjs";

export const MAX_COMMAND_LENGTH = 32768;
export const MAX_VALUE_CHARS = 512;
const MAX_EXPANDED_CHARS = MAX_COMMAND_LENGTH * 4;
const WORD = "[A-Za-z0-9_.-]+";
const PATH = "[A-Za-z0-9_./~@%+=:,][A-Za-z0-9_./~@%+=:,-]*";
const ARGUMENT = "[A-Za-z0-9_./~@%+=:,-]+";
const DELIMITER = new RegExp(
  `(?:'(${WORD})'|"(${WORD})"|\\\\(${WORD})|(${WORD}))(?=[ \\t\\n;&|()<>]|$)`,
  "y",
);
const BARE_DELIMITER =
  /^(-?)[ \t]*(?:'([^'\n]*)'|"([^"\n]*)"|\\?([^\s;&|()<>'"\\]+))(?=[ \t;&|()<>]|$)/;
const SAFE_PREFIX = new RegExp(
  `^(?:cd[ \\t]+${PATH}|mkdir[ \\t]+-p[ \\t]+${PATH}|git[ \\t]+add(?:[ \\t]+${ARGUMENT})+)$`,
);
const LINE_UNSAFE = /[$`|(){}]/;
const LINE_CONTINUES = /(?:\\|&&|\|\|)\s*$/;
const COMMENT_LEAD = new Set(["&", ";", "|", "<", ">", " ", "\t"]);
const WRAPPERS = new Set(["sudo", "command", "nohup"]);
const DATA_SINKS = new Set(["cat", "tee"]);
const NAME = "[A-Za-z_][A-Za-z0-9_]*";
const REFERENCE = new RegExp(`\\$(?:\\{(${NAME})\\}|(${NAME}))`, "y");
const DEFAULT_WORD = "[^$`\\\\}'\"()\\n]*";
const PLAIN_BRACE = new RegExp(
  `\\$\\{(?:#?${NAME}(?:\\[(?:[@*]|\\d+)\\])?|${NAME}:?[-=?+]${DEFAULT_WORD})\\}`,
  "y",
);
const NESTED_CAT = new RegExp(
  `[ \\t\\n]*cat[ \\t]+<<(-?)[ \\t]*(?:'(${WORD})'|"(${WORD})"|\\\\(${WORD})|(${WORD}))[ \\t]*\\n`,
  "y",
);
const SUBSTITUTION_CLOSE = /[ \t\n]*\)/y;
const MAX_SUBSTITUTION_DEPTH = 8;
const ASSIGN_WORD = new RegExp(
  `(${NAME})=("[^"\\n]*"|'[^'\\n]*'|[^\\s;&|<>()"'\`\\\\]*)`,
  "y",
);
const DATA_PROGRAMS = new Set([...DATA_SINKS, "python", "python3"]);
const GIT_TAKES_STDIN =
  /^git(?: -C \S+)? (?:commit|tag)(?: .*)? (?:-F ?-|--file[= ]-)(?= |$)/;
const HERE_STRING = /<<</g;
const PLAIN_REFERENCE = /\$\{[A-Za-z_]\w*\}/g;
const UNFOLLOWED =
  /\(\(|\$\[|[<>=]\(|\(\s*\)|(?:^|[\s;&|(])(?:case|exec|hash|enable|mkfifo|function|coproc|alias|eval|source|trap|shopt|setopt|unsetopt|emulate|foreach|repeat|\.)(?=[\s;]|$)/;
const FOLDER_CALL =
  /(?<=^|[\s;&|(])(?:cat|cd|du|eslint|find|git|grep|ls|npm|npx|pnpm|prettier|rg|tree|tsc|wc)(?:[ \t]+[^\s;&|()]+)+/g;
const DOT_WORD = /(?<=[ \t])\.(?=[ \t]|$)/g;
const CLOSES_TEST = /[ \t](?:\]\]?|\})(?=[ \t]|$)/;
const ADDS_FOLDER = /(?<=^|[\s;&|(])git add \.(?=[\s;&|)]|$)/g;
const ASSIGNED = /(?<=^|[\s;&|("'])([A-Za-z_]\w*)\+?=/g;
const REFERENCES = new RegExp(REFERENCE.source, "g");
const SINGLE_QUOTED = /'[^']*'/g;
const OPENERS =
  /\(|\{|(?<=^|[\s;&|(])(?:if|while|until|for|case|select)(?=[\s;(<>]|$)/g;
const CLOSERS =
  /\)|(?<=(?:^|[;&|(])[ \t]*)(?:\}|(?:done|fi|esac)(?=[\s;&|)<>]|$))/g;
const COMMAND_BREAK = /;|&&|\|\||(?<![<>])&(?!>)/g;
const RUNNER_EXEC =
  /(?<=^|[\s;&|(])((?:pnpm|npm|yarn|bun|docker(?:[ \t]+compose)?)(?:[ \t]+-[\w-]+)*[ \t]+)exec(?=[ \t])/g;
const LEADING_VALUES =
  /^\s*(?:[A-Za-z_]\w*=(?:\$\((?:date|mktemp|pwd)(?:[ \t]+[\w%+=.,:/-]+)*\)|[^\s()$<>|]*)[ \t]+)+/;
const HARMLESS_SUBSTITUTION = /\$\((?=(?:date|mktemp|pwd)\b)/g;
const UNPLAIN_BRACE = /\$\{(?!#?\w+\})/;
const BRACE_MARKS = /\$\{|[{}"']/g;
const WRITES_PARAMETER =
  /\$\(\(|\$\[|\$\{(?!#?\w+\}|\w+:?[-?+])|\$[#=~^+]*(?:\w+|[@*])\[/;
const SUBSHELL = /\$\([^()]*\)/g;
const SIMPLE_SUBSHELL = /\$\([^(){};|&]*\)/g;
const PIPE_STAGE = /;|&&|\|\||\||(?<![<>])&(?!>)/;
const ASSIGNMENT_WORD = /^([A-Za-z_]\w*)=/;
const PLAIN_NAME = /^[a-z_][a-z0-9_]*$/;
const KEEPS_VALUES = new Set(
  (
    ": awk bun cat cd chmod cp curl date diff docker du echo eslint exit " +
    "false find git grep head jest jq ls mkdir mv node npm npx pnpm " +
    "prettier pwd python python3 rg rm sed sleep sort tail tee touch tree " +
    "true tsc uniq vitest wc yarn"
  ).split(" "),
);
const BLOCK_END = /[)}]|(?<![\w./-])(?:fi|done|esac)(?![\w./-])/;
const RENAMES_PROGRAM =
  /(?<![\w.$-])(?:commands|functions|[gs]?aliases|BASH_CMDS|BASH_ALIASES)(?:\[|\+=)/;
const INTERPRETER_NAME = /^python\w*$/i;
const SELF_WRITTEN = /^(?:_|pipestatus|dirstack|match|mbegin|mend)$/i;
const LISTED_BREAKS = new Set(["", ";", "&&"]);
export const LITERAL = /^[A-Za-z0-9_./][A-Za-z0-9_./@%+=:,-]*$/;
export const PLAIN_VALUES = Object.freeze({
  path: (text) => text,
  whole: () => null,
  homeNames: (home) => (LITERAL.test(home) ? ["HOME"] : []),
  splitting: () => null,
  writer: () => null,
  tooLong: () => true,
});
export const SPECIAL_NAME =
  /^(?:path|fpath|cdpath|manpath|ifs|env|home|pwd|oldpwd|shell|shellopts|bashopts|globignore|fignore|prompt_command|random|srandom|seconds|lineno|optind|optarg|reply|columns|lines|term|status|argv|options|mailpath|psvar|watch|posixly_correct|timeformat|nlspath|locpath|gconv_path|glibc_tunables|lang|language|ps[0-4]|tmp(?:dir|prefix|suffix)|(?:bash|zsh|ksh|ld_|dyld_|mail|hist|lc_|malloc_)\w*)$/i;
const OPAQUE_CALL = /[`\\#\n]|<<|\$['"[]|\bcase\b/;
const GROUPED_TICK = /[()]|\$\{/;

export class UnreadableBody extends Error {
  constructor(variants = []) {
    super("unreadable heredoc body");
    this.variants = variants;
  }
}

const INELIGIBLE = Symbol("ineligible");
const AMBIGUOUS = Symbol("ambiguous");
const UNTERMINATED = Symbol("unterminated");
const UNREADABLE = Symbol("unreadable");
const COMMAND_EXPANSION = /\$[([]|`/;
const UNCLOSED = -1;
const NO_HEREDOC = -1;
const NOT_FOUND = -1;

function lineEnd(text, from) {
  const newline = text.indexOf("\n", from);
  return newline === NOT_FOUND ? text.length : newline;
}

function skipQuoted(text, at, { multiline }) {
  const quote = text[at];
  for (let j = at + 1; j < text.length; j += 1) {
    const ch = text[j];
    if (ch === "\n" && !multiline) return UNCLOSED;
    if (ch === "\\" && quote === '"') {
      if (text[j + 1] === "\n" && !multiline) return UNCLOSED;
      j += 1;
    } else if (ch === quote) {
      return j + 1;
    }
  }
  return UNCLOSED;
}

function scanLine(text, from, tick) {
  let heredocAt = NO_HEREDOC;
  let at = from;
  while (at < text.length) {
    tick();
    const ch = text[at];
    if (ch === "\n") break;
    if (ch === "\\") {
      if (text[at + 1] === "\n") return INELIGIBLE;
      at += 2;
    } else if (ch === "'" || ch === '"') {
      at = skipQuoted(text, at, { multiline: false });
      if (at === UNCLOSED) return INELIGIBLE;
    } else if (ch === "#" && (at === from || COMMENT_LEAD.has(text[at - 1]))) {
      at = lineEnd(text, at);
    } else if (ch === "<" && text[at + 1] === "<" && text[at + 2] === "<") {
      at += 3;
    } else if (ch === "<" && text[at + 1] === "<") {
      if (heredocAt !== NO_HEREDOC) return INELIGIBLE;
      heredocAt = at;
      at += 2;
    } else {
      at += 1;
    }
  }
  return { end: at, heredocAt };
}

function findTerminator(text, from, word, strip, tick) {
  let at = from;
  while (at <= text.length) {
    tick();
    const end = lineEnd(text, at);
    const line = text.slice(at, end);
    if ((strip ? line.replace(/^\t+/, "") : line) === word) {
      return { start: at, resume: Math.min(end + 1, text.length) };
    }
    if (end === text.length) return null;
    at = end + 1;
  }
  return null;
}

function leadingWords(tokens) {
  let index = 0;
  while (index < tokens.length && WRAPPERS.has(tokens[index])) index += 1;
  return tokens.slice(index);
}

function splitPieces(before) {
  if (/[;&|]/.test(before.replace(/&&/g, ""))) return null;
  const pieces = splitSegments(before);
  if (/&&\s*$/.test(before)) pieces.push("");
  return pieces;
}

function startsSafely(pieces) {
  return pieces.slice(0, -1).every((piece) => SAFE_PREFIX.test(piece));
}

function feedsDataSink(before, after) {
  const pieces = splitPieces(before);
  if (pieces === null || !startsSafely(pieces)) return false;
  const rest = /^\s*[;&]/.test(after) ? "" : (splitSegments(after)[0] ?? "");
  const words = tokenize(`${pieces.at(-1) ?? ""} ${rest}`, "linux");
  return DATA_SINKS.has(leadingWords(words)[0]);
}

function atWordStart(last, quote) {
  if (last === "" || /[ \t<>]$/.test(last)) return true;
  return quote === '"' && /(?:^|[ \t<>])"$/.test(last);
}

function lookup(name, env, last, quote, allowPwd) {
  if (name === "PWD") {
    if (allowPwd && atWordStart(last, quote)) return ".";
    return undefined;
  }
  return env.get(name);
}

function quotedRef(text, at, inner) {
  REFERENCE.lastIndex = at;
  const ref = REFERENCE.exec(text);
  const value = ref === null ? undefined : inner.get(ref[1] ?? ref[2]);
  return value === undefined ? null : { value, length: ref[0].length };
}

export function expandRefs(
  text,
  env,
  allowPwd,
  inner = null,
  limit = Infinity,
  writer = null,
) {
  let out = "";
  let last = "";
  let at = 0;
  let quote = "";
  const add = (piece) => {
    out += piece;
    last = `${last}${piece.slice(-2)}`.slice(-2);
  };
  while (at < text.length && out.length <= limit) {
    const ch = text[at];
    if (ch === "\\") {
      add(text.slice(at, at + 2));
      at += 2;
      continue;
    }
    if (quote === "'") {
      if (ch === "'") quote = "";
      const found =
        inner === null || ch !== "$" ? null : quotedRef(text, at, inner);
      if (found !== null) {
        add(writer === null ? found.value : writer.nested(found.value, at));
        at += found.length;
        continue;
      }
    } else if (ch === '"') {
      quote = quote === '"' ? "" : '"';
    } else if (ch === "'" && quote === "") {
      quote = "'";
      if (inner !== null) writer?.enter(at + 1);
    } else if (ch === "$") {
      REFERENCE.lastIndex = at;
      const ref = REFERENCE.exec(text);
      if (ref !== null) {
        const value = lookup(ref[1] ?? ref[2], env, last, quote, allowPwd);
        if (value !== undefined) {
          add(writer === null ? value : writer.value(value, at));
          at += ref[0].length;
          continue;
        }
      }
    }
    add(ch);
    at += 1;
  }
  return out.length > limit ? null : out;
}

function valueOf(raw, env, path) {
  if (raw.length > MAX_VALUE_CHARS) return null;
  let text;
  if (raw[0] === "'") {
    text = raw.slice(1, -1);
  } else {
    const bare = raw[0] === '"' ? raw.slice(1, -1) : raw;
    text = expandRefs(bare, env, false, null, MAX_VALUE_CHARS);
  }
  return literal(text, path);
}

function literal(text, path) {
  if (typeof text !== "string") return null;
  const found = path(text);
  return LITERAL.test(found) ? found : null;
}

function layered(over, under) {
  return { get: (name) => over.get(name) ?? under.get(name) };
}

function commit(env, changes) {
  for (const [name, value] of changes) env.set(name, value);
}

function skipBlanks(text, from) {
  let at = from;
  while (text[at] === " " || text[at] === "\t") at += 1;
  return at;
}

function readStatements(text, env, endsLine, tick, path) {
  const changes = new Map();
  const pending = new Map();
  const seen = layered(pending, layered(changes, env));
  let settled = 0;
  let at = 0;
  for (;;) {
    let cursor = at;
    let words = 0;
    for (;;) {
      tick();
      cursor = skipBlanks(text, cursor);
      ASSIGN_WORD.lastIndex = cursor;
      const word = ASSIGN_WORD.exec(text);
      if (word === null) break;
      const value = valueOf(word[2], seen, path);
      if (value === null || SPECIAL_NAME.test(word[1])) return null;
      pending.set(word[1], value);
      cursor += word[0].length;
      words += 1;
      if (!/^[ \t;&]?$/.test(text[cursor] ?? "")) return null;
    }
    if (words === 0) break;
    cursor = skipBlanks(text, cursor);
    if (text[cursor] === ";") {
      cursor += 1;
    } else if (text.startsWith("&&", cursor)) {
      cursor += 2;
    } else if (!endsLine || cursor !== text.length) {
      break;
    }
    commit(changes, pending);
    pending.clear();
    at = cursor;
    settled = cursor;
  }
  return { changes, end: settled };
}

function readAssignmentLine(text, at, { env, path }, tick) {
  const end = lineEnd(text, at);
  const line = text.slice(at, end);
  if (LINE_CONTINUES.test(line)) return null;
  const read = readStatements(line, env, true, tick, path);
  if (read === null || read.end === 0) return null;
  if (line.slice(read.end).trim() !== "") return null;
  return { changes: read.changes, resume: Math.min(end + 1, text.length) };
}

function resolveSides(before, after, scope, tick) {
  const lead = readStatements(before, scope.env, false, tick, scope.path);
  if (lead === null) return null;
  const env = layered(lead.changes, scope.env);
  const unread = before.slice(lead.end);
  const rest = expandRefs(unread, env, true, null, scope.room);
  if (rest === null) return null;
  const tail = expandRefs(after, env, true, null, scope.room - rest.length);
  if (tail === null || LINE_UNSAFE.test(rest) || LINE_UNSAFE.test(tail)) {
    return null;
  }
  const head = before.slice(0, lead.end);
  return { head, rest, tail, changes: lead.changes };
}

function simpleCall(inner) {
  if (GROUPED_TICK.test(inner) || OPAQUE_CALL.test(inner)) return null;
  let at = 0;
  while (at < inner.length) {
    const ch = inner[at];
    if (ch === "'" || ch === '"') {
      const close = inner.indexOf(ch, at + 1);
      if (close === NOT_FOUND) return null;
      at = close + 1;
    } else {
      at += 1;
    }
  }
  return inner.trim();
}

function matchedAt(pattern, text, at) {
  pattern.lastIndex = at;
  return pattern.exec(text);
}

function readArithmetic(text, from, tick, depth) {
  let open = 0;
  let at = from;
  for (; at < text.length; at += 1) {
    tick();
    const ch = text[at];
    if (ch === "'" || ch === '"' || ch === "\\") return null;
    if (ch === "(") open += 1;
    else if (ch === ")") open -= 1;
    if (open === 0) break;
  }
  if (text[at + 1] !== ")") return null;
  const calls = unquotedCalls(text.slice(from + 1, at), tick, depth);
  return calls === null ? null : { calls, next: at + 2 };
}

function readCatHeredoc(text, from, tick, depth) {
  const [opening, dash, single, double, escaped, bare] = matchedAt(
    NESTED_CAT,
    text,
    from,
  );
  const word = single ?? double ?? escaped ?? bare;
  const start = from + opening.length;
  const found = findTerminator(text, start, word, dash === "-", tick);
  if (found === null) return null;
  const close = matchedAt(SUBSTITUTION_CLOSE, text, found.resume);
  if (close === null) return null;
  const body = text.slice(start, found.start);
  if (bare === undefined && COMMAND_EXPANSION.test(body)) return null;
  const calls = bare === undefined ? [] : unquotedCalls(body, tick, depth);
  return calls === null
    ? null
    : { calls, next: found.resume + close[0].length };
}

function readCall(text, from, tick, depth) {
  const nested = [];
  let quote = null;
  let at = from;
  while (at < text.length) {
    tick();
    const ch = text[at];
    const expands = quote !== "'" && ch === "$";
    if (expands && text[at + 1] === "(") {
      const read = readSubstitution(text, at + 2, tick, depth);
      if (read === null) return null;
      nested.push(...read.calls);
      at = read.next;
    } else if (expands && text[at + 1] === "{") {
      const brace = matchedAt(PLAIN_BRACE, text, at);
      if (brace === null) return null;
      at += brace[0].length;
    } else {
      if (quote === null && ch === ")") break;
      if (quote === null && ch === "(") return null;
      if (ch === quote) quote = null;
      else if (quote === null && (ch === "'" || ch === '"')) quote = ch;
      at += 1;
    }
  }
  const inner = text.slice(from, at);
  if (at >= text.length || OPAQUE_CALL.test(inner)) return null;
  return { calls: [inner.trim(), ...nested], next: at + 1 };
}

function readSubstitution(text, from, tick, depth) {
  if (depth >= MAX_SUBSTITUTION_DEPTH) return null;
  if (text[from] === "(") return readArithmetic(text, from, tick, depth + 1);
  const read =
    matchedAt(NESTED_CAT, text, from) === null ? readCall : readCatHeredoc;
  return read(text, from, tick, depth + 1);
}

function unquotedCalls(body, tick, depth = 0) {
  if (/\\$/m.test(body)) return null;
  const calls = [];
  let at = 0;
  while (at < body.length) {
    tick();
    const ch = body[at];
    const next = body[at + 1];
    if (ch === "\\") {
      at += 2;
    } else if (ch === "`") {
      const close = body.indexOf("`", at + 1);
      if (close === NOT_FOUND) return null;
      const call = simpleCall(body.slice(at + 1, close));
      if (call === null) return null;
      calls.push(call);
      at = close + 1;
    } else if (ch === "$" && next === "(") {
      const read = readSubstitution(body, at + 2, tick, depth);
      if (read === null) return null;
      calls.push(...read.calls);
      at = read.next;
    } else if (ch === "$" && next === "[") {
      return null;
    } else if (ch === "$" && next === "{") {
      const plain = matchedAt(PLAIN_BRACE, body, at);
      if (plain === null) return null;
      at += plain[0].length;
    } else {
      at += 1;
    }
  }
  return calls.filter((call) => call !== "");
}

function readHeredoc(text, at, tick, scope) {
  const scanned = scanLine(text, at, tick);
  if (scanned === INELIGIBLE || scanned.heredocAt === NO_HEREDOC) {
    return INELIGIBLE;
  }
  const { end, heredocAt } = scanned;
  const line = text.slice(at, end);
  if (LINE_CONTINUES.test(line)) return INELIGIBLE;
  if (line.split("<<").length !== 2) return INELIGIBLE;
  const strip = text[heredocAt + 2] === "-";
  let from = heredocAt + (strip ? 3 : 2);
  while (text[from] === " " || text[from] === "\t") from += 1;
  DELIMITER.lastIndex = from;
  const match = DELIMITER.exec(text);
  if (!match) return INELIGIBLE;
  const wordEnd = from + match[0].length;
  const before = line.slice(0, heredocAt - at);
  const after = line.slice(wordEnd - at);
  const sides = resolveSides(before, after, scope, tick);
  if (sides === null) return INELIGIBLE;
  if (!feedsDataSink(sides.rest, sides.tail)) return INELIGIBLE;
  const bareWord = match[4] !== undefined;
  const unfinished = bareWord ? INELIGIBLE : UNTERMINATED;
  if (end === text.length) return unfinished;
  const word = match[1] ?? match[2] ?? match[3] ?? match[4];
  const found = findTerminator(text, end + 1, word, strip, tick);
  if (found === null) return unfinished;
  let calls = [];
  if (bareWord) {
    const body = text.slice(end + 1, found.start);
    calls = unquotedCalls(body, tick);
    if (calls === null) {
      return COMMAND_EXPANSION.test(body) ? UNREADABLE : INELIGIBLE;
    }
  }
  const edits = [];
  const resolvedBefore = sides.head + sides.rest;
  if (resolvedBefore !== before) edits.push([at, heredocAt, resolvedBefore]);
  edits.push([heredocAt, wordEnd, " "]);
  if (sides.tail !== after) edits.push([wordEnd, end, sides.tail]);
  edits.push([
    end + 1,
    found.resume,
    "",
    calls.map((call) => `(${call})\n`).join(""),
  ]);
  commit(scope.env, sides.changes);
  scope.room -= sides.rest.length + sides.tail.length;
  scope.quotedBody ||= !bareWord;
  return {
    edits,
    resume: found.resume,
    clean: !/[;&]/.test(withoutRedirectAmpersands(after)),
  };
}

function withoutRedirectAmpersands(text) {
  let out = "";
  let at = 0;
  let redirectAt = -1;
  while (at < text.length) {
    const ch = text[at];
    if (ch === "\\") {
      out += text.slice(at, at + 2);
      at += 2;
    } else if (ch === "'" || ch === '"') {
      const end = skipQuoted(text, at, { multiline: true });
      if (end === UNCLOSED) return out + text.slice(at);
      out += text.slice(at, end);
      at = end;
    } else if (ch === "&" && redirectAt === at - 1) {
      at += 1;
    } else {
      if (ch === "<" || ch === ">") redirectAt = at;
      out += ch;
      at += 1;
    }
  }
  return out;
}

function applyEdits(text, edits, withCalls) {
  let out = "";
  let at = 0;
  for (const [from, to, replacement, calls = ""] of edits) {
    out += text.slice(at, from) + replacement + (withCalls ? calls : "");
    at = to;
  }
  return out + text.slice(at);
}

function hasBareParens(text) {
  let at = 0;
  while (at < text.length) {
    const ch = text[at];
    if (ch === "(" || ch === ")") return true;
    if (ch === "\\") {
      at += 2;
    } else if (ch === "'" || ch === '"') {
      at = skipQuoted(text, at, { multiline: true });
      if (at === UNCLOSED) return true;
    } else {
      at += 1;
    }
  }
  return false;
}

function lineIsSelfContained(line) {
  let backticks = 0;
  let at = 0;
  while (at < line.length) {
    const ch = line[at];
    if (ch === "\\") {
      if (at + 1 >= line.length) return false;
      at += 2;
    } else if (ch === "'" || ch === '"') {
      const end = skipQuoted(line, at, { multiline: false });
      if (end === UNCLOSED) return false;
      if (ch === '"') backticks += line.slice(at, end).split("`").length - 1;
      at = end;
    } else {
      if (ch === "`") backticks += 1;
      at += 1;
    }
  }
  return backticks % 2 === 0;
}

function findOperators(line) {
  const found = [];
  let at = 0;
  while (at < line.length) {
    const ch = line[at];
    if (ch === "\\") {
      at += 2;
    } else if (ch === "'" || ch === '"') {
      at = skipQuoted(line, at, { multiline: false });
      if (at === UNCLOSED) {
        return { offsets: found, unclosed: found.length > 0 };
      }
    } else if (ch === "<" && line[at + 1] === "<" && line[at + 2] === "<") {
      at += 3;
    } else if (ch === "<" && line[at + 1] === "<") {
      found.push(at + 2);
      at += 2;
    } else {
      at += 1;
    }
  }
  return { offsets: found, unclosed: false };
}

function parseOperator(line) {
  const { offsets, unclosed } = findOperators(line);
  if (unclosed || offsets.length > 1) return AMBIGUOUS;
  if (offsets.length === 0) return null;
  const match = BARE_DELIMITER.exec(line.slice(offsets[0]));
  if (!match) return null;
  return {
    head: line,
    strip: match[1] === "-",
    word: match[2] ?? match[3] ?? match[4],
  };
}

function addLine(index, key, at) {
  const found = index.get(key);
  if (found === undefined) index.set(key, [at]);
  else found.push(at);
}

function indexLines(lines) {
  const raw = new Map();
  const stripped = new Map();
  lines.forEach((line, at) => {
    addLine(raw, line, at);
    addLine(stripped, line.replace(/^\t+/, ""), at);
  });
  return { raw, stripped };
}

function firstAtOrAfter(found, from) {
  let low = 0;
  let high = found.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (found[mid] < from) low = mid + 1;
    else high = mid;
  }
  return low < found.length ? found[low] : NOT_FOUND;
}

function bodiesAreSelfContained(text, tick) {
  const lines = text.split("\n");
  const index = indexLines(lines);
  let at = 0;
  while (at < lines.length) {
    tick();
    const operator = parseOperator(lines[at]);
    if (operator === AMBIGUOUS) return false;
    at += 1;
    if (operator === null) continue;
    const byWord = operator.strip ? index.stripped : index.raw;
    const end = firstAtOrAfter(byWord.get(operator.word) ?? [], at);
    if (end === NOT_FOUND) continue;
    if (!lineIsSelfContained(operator.head)) return false;
    if (!lines.slice(at, end + 1).every(lineIsSelfContained)) return false;
    at = end + 1;
  }
  return true;
}

function isBlank(text, at) {
  return text.slice(at, lineEnd(text, at)).trim() === "";
}

function startingScope(home, path) {
  const env = new Map();
  const known = literal(home, path);
  if (known !== null) env.set("HOME", known);
  return { env, path, room: MAX_EXPANDED_CHARS, quotedBody: false };
}

function asWritten(text, tick) {
  if (text.length > MAX_COMMAND_LENGTH) return null;
  return bodiesAreSelfContained(text, tick) ? [text] : null;
}

function withCalls(variants, edits) {
  const called = edits.map(([, , , calls = ""]) => calls).join("");
  return variants === null || called === "" ? variants : [...variants, called];
}

function bareCode(line, doubt) {
  let out = "";
  let at = 0;
  let escapeEnd = 0;
  while (at < line.length) {
    const ch = line[at];
    if (ch === "\\") {
      if (at + 1 >= line.length) return null;
      out += "__";
      at += 2;
      escapeEnd = at;
    } else if (ch === "'" || ch === '"') {
      const end = skipQuoted(line, at, { multiline: true });
      if (end === UNCLOSED) return null;
      if (ch === '"') {
        const span = line.slice(at, end);
        if (COMMAND_EXPANSION.test(span)) return null;
        if (unsureBrace(span.replace(/\\./gs, ""))) doubt();
      }
      out += "_".repeat(end - at);
      at = end;
    } else if (ch === "#" && (at === 0 || COMMENT_LEAD.has(line[at - 1]))) {
      if (out.includes("=~") || (at > 0 && at === escapeEnd)) doubt();
      break;
    } else if (ch === "#" && /[()]/.test(line[at - 1])) {
      return null;
    } else if (ch === "`" || (ch === "$" && line[at + 1] === "'")) {
      return null;
    } else {
      out += ch;
      at += 1;
    }
  }
  if (unsureBrace(out)) doubt();
  return out;
}

function unsureBrace(text) {
  let depth = 0;
  for (const [mark] of text.matchAll(BRACE_MARKS)) {
    if (mark === "${") depth += 1;
    else if (depth === 0) continue;
    else if (mark === "}") depth -= 1;
    else return true;
  }
  return depth > 0;
}

function pipesBlock(code) {
  return code
    .replace(SIMPLE_SUBSHELL, "_")
    .split(COMMAND_BREAK)
    .some((piece) => {
      const end = BLOCK_END.exec(piece);
      return end !== null && piece.includes("|", end.index);
    });
}

function isArgument(call, at, text) {
  if (CLOSES_TEST.test(call)) return false;
  let end = at - 1;
  while (text[end] === " " || text[end] === "\t") end -= 1;
  if (text[end] === "=" || text.startsWith("[[", end - 1)) return false;
  while ("&|!".includes(text[end])) end -= 1;
  return text[end] !== "<" && text[end] !== ">";
}

function withoutLookalikes(code) {
  return code
    .replace(FOLDER_CALL, (call, at, whole) =>
      isArgument(call, at, whole) ? call.replace(DOT_WORD, "_") : call,
    )
    .replace(RUNNER_EXEC, (call, runner, at, whole) =>
      isArgument(call, at, whole) ? `${runner}_` : call,
    );
}

function opened(code) {
  const count = (pattern) => [...code.matchAll(pattern)].length;
  return count(OPENERS) - count(CLOSERS);
}

function takesData(words) {
  return DATA_PROGRAMS.has(words[0]) || GIT_TAKES_STDIN.test(words.join(" "));
}

function commandAround(code, at) {
  const breaks = [...code.matchAll(COMMAND_BREAK)];
  const last = breaks.filter(({ index }) => index < at).at(-1);
  const next = breaks.find(({ index }) => index > at);
  return {
    start: last === undefined ? 0 : last.index + last[0].length,
    stop: next?.index ?? code.length,
  };
}

function dataOperator(line, code, at, doubt) {
  if (!/^$|[ \t]$/.test(code.slice(0, at).slice(-1))) return null;
  if (LINE_CONTINUES.test(code)) return null;
  if (UNPLAIN_BRACE.test(code)) doubt();
  if (opened(code.slice(0, at).replace(PLAIN_REFERENCE, "_")) !== 0) doubt();
  const strip = line[at + 2] === "-";
  const from = skipBlanks(line, at + (strip ? 3 : 2));
  DELIMITER.lastIndex = from;
  const match = DELIMITER.exec(line);
  if (match === null) return null;
  const end = from + match[0].length;
  const { start, stop } = commandAround(code, at);
  if (code.slice(start, stop).includes("|")) return null;
  const lead = LEADING_VALUES.exec(code.slice(start, at))?.[0].length ?? 0;
  const head = start + lead;
  if (code.slice(head, stop).includes("(")) return null;
  const values = line.slice(start, head).replace(HARMLESS_SUBSTITUTION, "(");
  if (values.includes("$")) doubt();
  if (!takesData(tokenize(line.slice(head, at), "linux"))) return null;
  return {
    start,
    strip,
    word: match[1] ?? match[2] ?? match[3] ?? match[4],
    bare: match[4] !== undefined,
    shell: `${line.slice(0, at)} ${line.slice(end)}`,
    code: `${code.slice(0, at)} ${code.slice(end)}`,
    target: `${line.slice(head, at)} ${line.slice(end, Math.max(end, stop))}`,
  };
}

function closingLine(lines, from, { word, strip }) {
  for (let at = from; at < lines.length; at += 1) {
    const line = strip ? lines[at].replace(/^\t+/, "") : lines[at];
    if (line === word) return at;
  }
  return NOT_FOUND;
}

function assigns(line, pattern) {
  return [...line.matchAll(ASSIGNED)].some(([, name]) => pattern.test(name));
}

function referencedNames(line) {
  const names = new Set();
  if (line.includes("\\$")) return null;
  if (line.match(SINGLE_QUOTED)?.some((span) => span.includes("$"))) {
    return null;
  }
  const rest = line.replace(REFERENCES, (_, braced, bare) => {
    names.add(braced ?? bare);
    return "";
  });
  return rest.includes("$") ? null : names;
}

function mentionedOnce(name, shell) {
  const mention = new RegExp(`(?<![$\\w{/.-])${name}(?![\\w/.-])`, "g");
  return shell.match(mention)?.length === 1;
}

function listedAssignments(line, code, tick) {
  const found = new Map();
  const breaks = [...code.matchAll(COMMAND_BREAK)].map((match) => ({
    at: match.index,
    after: match[0],
  }));
  let start = 0;
  let before = "";
  let depth = 0;
  for (const { at, after } of [...breaks, { at: code.length, after: "" }]) {
    const listed = LISTED_BREAKS.has(before) && LISTED_BREAKS.has(after);
    tick();
    const text = line.slice(start, at).trim();
    if (listed && depth === 0 && !text.includes("$")) {
      const read = readStatements(
        text,
        new Map(),
        true,
        tick,
        PLAIN_VALUES.path,
      );
      if (read !== null && read.end === text.length) {
        commit(found, read.changes);
      }
    }
    depth += opened(code.slice(start, at).replace(PLAIN_REFERENCE, "_"));
    start = at + after.length;
    before = after;
  }
  return found;
}

function quotedLine(lines, from) {
  let quote = null;
  for (let index = from; index < lines.length; index += 1) {
    const line = lines[index];
    for (let at = 0; at < line.length; at += 1) {
      const ch = line[at];
      if (quote !== null) {
        if (ch === "\\" && quote === '"') at += 1;
        else if (ch === quote) quote = null;
      } else if (ch === "\\") {
        at += 1;
      } else if (ch === "'" || ch === '"') {
        quote = ch;
      } else if (ch === "#" && (at === 0 || COMMENT_LEAD.has(line[at - 1]))) {
        break;
      }
    }
    if (quote === null) {
      return { line: lines.slice(from, index + 1).join("\n"), last: index };
    }
  }
  return null;
}

function withoutNames(line, names) {
  return line.replace(REFERENCES, (whole, braced, bare) =>
    names.has(braced ?? bare) ? "" : whole,
  );
}

function runsOnlyPrograms(code, targets) {
  const outer = code.replace(SUBSHELL, "_");
  return (
    !outer.includes("(") &&
    outer.split(PIPE_STAGE).every((stage) => {
      for (const word of stage.split(/[ \t]+/)) {
        if (word === "") continue;
        const [, name] = ASSIGNMENT_WORD.exec(word) ?? [];
        if (name === undefined) return KEEPS_VALUES.has(word);
        if (!targets.has(name) && !PLAIN_NAME.test(name)) return false;
      }
      return true;
    })
  );
}

function keepsValues({ texts, codes }, targets) {
  return (
    !texts.some((text) => WRITES_PARAMETER.test(text)) &&
    codes.every((code) => runsOnlyPrograms(code, targets))
  );
}

export function withoutDataBodies(text, tick = () => {}) {
  if (!text.includes("<<") || text.includes("\r")) return null;
  if (text.length > MAX_COMMAND_LENGTH) return null;
  const lines = text.split("\n");
  const kept = [];
  const targetLines = new Set();
  const listed = new Map();
  const shellRead = { texts: [], codes: [] };
  const names = new Set();
  const doubtful = new Set();
  const certain =
    readStatements(lines[0], new Map(), false, tick, PLAIN_VALUES.path)
      ?.changes ?? new Map();
  let open = 0;
  let continues = false;
  let sure = true;
  const doubt = () => {
    sure = false;
  };
  for (let at = 0; at < lines.length; at += 1) {
    tick();
    const read = quotedLine(lines, at);
    if (read === null) return null;
    const { line } = read;
    const code = bareCode(line, doubt);
    if (code === null) return null;
    const plain = code.replace(PLAIN_REFERENCE, "_");
    const commands = withoutLookalikes(plain);
    if (assigns(line, SPECIAL_NAME)) return null;
    if (UNFOLLOWED.test(commands)) {
      if (UNFOLLOWED.test(plain.replace(ADDS_FOLDER, "git add _"))) return null;
      doubt();
    }
    if (assigns(line, INTERPRETER_NAME)) doubt();
    if (RENAMES_PROGRAM.test(line) || pipesBlock(plain)) doubt();
    const listable = open === 0 && !continues;
    continues = /(?:&&|\|)\s*$/.test(code);
    const before = open;
    open += opened(plain);
    const [first, second] = code.replace(HERE_STRING, "___").split("<<");
    if (second === undefined) {
      if (listable) commit(listed, listedAssignments(line, code, tick));
      kept.push(line);
      shellRead.texts.push(line);
      shellRead.codes.push(code);
      at = read.last;
      continue;
    }
    if (read.last !== at) return null;
    if (before !== 0 || open !== 0) doubt();
    if (code.replace(HERE_STRING, "").split("<<").length > 2) return null;
    const operator = dataOperator(line, code, first.length, doubt);
    if (operator === null) return null;
    let referenced = referencedNames(operator.target);
    if (referenced === null) {
      referenced = referencedNames(operator.shell);
      if (referenced === null) return null;
      doubt();
    }
    const { start } = operator;
    const sameLine = listable
      ? listedAssignments(line.slice(0, start), code.slice(0, start), tick)
      : new Map();
    for (const name of referenced) {
      names.add(name);
      if (SELF_WRITTEN.test(name)) doubt();
      if (certain.has(name)) continue;
      if (!listed.has(name) && !sameLine.has(name)) return null;
      doubtful.add(name);
    }
    if (listable) commit(listed, listedAssignments(line, code, tick));
    const close = closingLine(lines, at + 1, operator);
    if (close === NOT_FOUND) return null;
    const body = lines.slice(at + 1, close).join("\n");
    const calls = operator.bare ? unquotedCalls(body, tick) : [];
    if (calls === null) return null;
    if (operator.bare) shellRead.texts.push(body);
    shellRead.texts.push(operator.shell);
    shellRead.codes.push(operator.code);
    targetLines.add(kept.length);
    kept.push(operator.shell, ...calls.map((call) => `(${call})`));
    at = close;
  }
  if (targetLines.size === 0) return null;
  if (open !== 0) doubt();
  const shell = kept.join("\n");
  if (![...names].every((name) => mentionedOnce(name, shell))) return null;
  if (doubtful.size === 0) return { shell, unset: null, sure };
  if (doubtful.size > 1 || !keepsValues(shellRead, names)) return null;
  const unset = kept.map((line, at) =>
    targetLines.has(at) ? withoutNames(line, doubtful) : line,
  );
  return { shell, unset: unset.join("\n"), sure };
}

export function extractHeredocs(
  text,
  tick = () => {},
  { home = null, values = PLAIN_VALUES } = {},
) {
  if (!text.includes("<<") || text.includes("\r")) return [text];
  const edits = [];
  const scope = startingScope(home, values.path);
  let at = 0;
  while (at < text.length) {
    tick();
    if (isBlank(text, at)) {
      at = lineEnd(text, at) + 1;
      continue;
    }
    const assigned = readAssignmentLine(text, at, scope, tick);
    if (assigned !== null) {
      commit(scope.env, assigned.changes);
      at = assigned.resume;
      continue;
    }
    const read = readHeredoc(text, at, tick, scope);
    if (read === UNTERMINATED) return null;
    if (read === UNREADABLE) throw new UnreadableBody([text]);
    if (read === INELIGIBLE) break;
    edits.push(...read.edits);
    if (!read.clean) break;
    at = read.resume;
  }
  if (edits.length === 0) return asWritten(text, tick);
  const prepared = applyEdits(text, edits, false);
  if (!prepared.split("\n").every(lineIsSelfContained)) {
    return scope.quotedBody ? null : withCalls(asWritten(text, tick), edits);
  }
  const judged = applyEdits(text, edits, true);
  return hasBareParens(prepared) ? [judged, text] : [judged];
}
