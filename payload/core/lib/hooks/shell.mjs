import { resolve } from "node:path";
import {
  ASSIGNMENT,
  ddOutput,
  isWrapper,
  parseWrapper,
  programName,
  wrapperTable,
} from "./wrappers.mjs";

const SHELL_ESCAPABLE = /[\s'"$`&;|()<>*?\\]/;
const FD_PREFIX = String.raw`(?:\d*|\{[A-Za-z_][A-Za-z0-9_]*\})`;
const REDIRECT_OPERATOR = new RegExp(
  `^(?:${FD_PREFIX}(?:>&|<&|>>|>\\||>|<>|<<<|<)|&>>?)`,
);
const WRITE_OPERATOR = new RegExp(`^(?:${FD_PREFIX}(?:>&|>>|>\\||>|<>)|&>>?)`);
const DESCRIPTOR_WORD = /^(?:\d+-?|-)$/;
const CLOSER_BY_OPENER = { "{": "}", "(": ")", "[": "]" };
const SEPARATORS = new Set(["&", ";", "|", "\n"]);
const MAX_UNKNOWN_VALUES = 4;
const MAX_WRAPPER_STEPS = 256;
const TOO_MANY_WRAPPERS =
  "Guard: this command stacks too many wrappers to read. Confirm it by hand.";
export const KEYWORD_SHAPE =
  "Guard: this command uses a shell keyword form the guard cannot follow. Confirm it by hand.";
const OPENING_WORDS = new Set([
  "{",
  "!",
  "if",
  "then",
  "elif",
  "else",
  "do",
  "while",
  "until",
]);
const CLOSING_WORDS = new Set(["}", "fi", "done", "esac"]);
const PAREN_WORDS = new Set([...OPENING_WORDS, "time", "coproc"]);
const MAX_COPROC_SPLITS = 8;
const HEADER_WORDS = new Set(["if", "elif", "while", "until"]);
const LOOP_WORDS = new Set(["for", "select"]);
const MOVING_WORDS = new Set(["cd", "pushd", "popd"]);
const MAX_BRACE_READINGS = 4;
const MAX_EXPANSIONS = 64;
const NO_NAMES = new Set();
const COMMENT_LEADERS = /[\s;&|()]/;
const ANSI = "$'";
const DISOWN_MARKS = new Set(["!", "|"]);
const DISOWN_MARK = /&[!|]/;
const OPERATOR_PREFIX = /^(?:\d*|\{[A-Za-z_][A-Za-z0-9_]*\})?[<>&|]*$/;
const SIMPLE_ESCAPES = {
  a: "\x07",
  b: "\b",
  e: "\x1b",
  E: "\x1b",
  f: "\f",
  n: "\n",
  r: "\r",
  t: "\t",
  v: "\v",
  "\\": "\\",
  "'": "'",
  '"': '"',
  "?": "?",
};
const NUMERIC_ESCAPES = {
  x: { pattern: /^[0-9A-Fa-f]{1,2}/, radix: 16 },
  u: { pattern: /^[0-9A-Fa-f]{1,4}/, radix: 16 },
  U: { pattern: /^[0-9A-Fa-f]{1,8}/, radix: 16 },
};
const OCTAL_ESCAPE = /^[0-7]{1,3}/;
const SEPARATOR_LISTS = new WeakMap();

export { CLOSING_WORDS, OPENING_WORDS };

export function separatorsOf(segments) {
  return SEPARATOR_LISTS.get(segments);
}

export function withSeparators(segments, separators) {
  SEPARATOR_LISTS.set(segments, separators);
  return segments;
}

function startsWord(previous) {
  return previous === undefined || COMMENT_LEADERS.test(previous);
}

function commentEnd(command, at) {
  const end = command.indexOf("\n", at);
  return end === -1 ? command.length : end;
}

function codePoint(value) {
  return value > 0x10ffff ? "\ufffd" : String.fromCodePoint(value);
}

function readAnsiEscape(text, at) {
  const code = text[at + 1];
  const rest = text.slice(at + 2);
  const simple = SIMPLE_ESCAPES[code];
  if (simple !== undefined) return { text: simple, end: at + 1, nul: false };
  const numeric = NUMERIC_ESCAPES[code];
  const digits = numeric === undefined ? null : numeric.pattern.exec(rest);
  if (digits !== null) {
    const value = Number.parseInt(digits[0], numeric.radix);
    return {
      text: codePoint(value),
      end: at + 1 + digits[0].length,
      nul: value === 0,
    };
  }
  const octal = OCTAL_ESCAPE.exec(text.slice(at + 1));
  if (octal !== null) {
    const value = Number.parseInt(octal[0], 8) & 0xff;
    return {
      text: String.fromCharCode(value),
      end: at + octal[0].length,
      nul: value === 0,
    };
  }
  if (code === "c" && at + 2 < text.length) {
    const control =
      text[at + 2] === "?" ? 0x7f : text.charCodeAt(at + 2) & 0x1f;
    return {
      text: String.fromCharCode(control),
      end: at + 2,
      nul: control === 0,
    };
  }
  return { text: `\\${code}`, end: at + 1, nul: false };
}

export class Undecidable extends Error {
  constructor(readings = []) {
    super("undecidable");
    this.readings = readings;
  }
}

function openerAt(command, at) {
  const ch = command[at];
  const next = command[at + 1];
  if (ch === "$" && (next === "{" || next === "(" || next === "[")) {
    return { text: ch + next, closer: CLOSER_BY_OPENER[next] };
  }
  if ((ch === "<" || ch === ">") && next === "(") {
    return { text: ch + next, closer: ")" };
  }
  return null;
}

function trackFrame(frames, ch) {
  const top = frames.at(-1);
  if (ch === top) frames.pop();
  else if (ch === "(" && top === ")") frames.push(")");
}

function toggleBacktick(frames) {
  if (frames.at(-1) === "`") frames.pop();
  else frames.push("`");
}

function endsCaseClause(command, at) {
  return command[at] === ";" && /^[;&|]/.test(command[at + 1] ?? "");
}

function scanSegments(
  command,
  {
    splitAmpersand,
    splitCombined,
    nested,
    comments = false,
    ansi = false,
    disown = false,
  },
) {
  const segments = [];
  const after = [];
  const frames = [];
  let current = "";
  let quote = null;
  let redirectAt = -1;
  let sawFrame = false;
  const flush = (separator = "") => {
    if (current.trim()) {
      segments.push(current.trim());
      after.push(separator);
    }
    current = "";
  };
  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i];
    const afterRedirect = redirectAt === i - 1;
    const afterWrite = afterRedirect && command[i - 1] === ">";
    if (quote === null && (ch === "<" || ch === ">")) redirectAt = i;
    const opener = quote === null && nested ? openerAt(command, i) : null;
    if (quote === "'") {
      current += ch;
      if (ch === "'") quote = null;
    } else if (quote === '"' || quote === ANSI) {
      current += ch;
      if (ch === "\\" && i + 1 < command.length) {
        i += 1;
        current += command[i];
      } else if (ch === (quote === ANSI ? "'" : '"')) {
        quote = null;
      }
    } else if (
      comments &&
      ch === "#" &&
      frames.length === 0 &&
      startsWord(command[i - 1])
    ) {
      const end = commentEnd(command, i);
      current += command.slice(i, end);
      i = end - 1;
    } else if (ch === "\\" && i + 1 < command.length) {
      current += ch + command[i + 1];
      i += 1;
    } else if (ansi && ch === "$" && command[i + 1] === "'") {
      quote = ANSI;
      current += ANSI;
      i += 1;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
      current += ch;
    } else if (opener !== null) {
      sawFrame = true;
      frames.push(opener.closer);
      current += opener.text;
      i += 1;
    } else if (ch === "`" && nested) {
      sawFrame = true;
      toggleBacktick(frames);
      current += ch;
    } else if (nested && sawFrame && endsCaseClause(command, i)) {
      throw new Undecidable();
    } else if (frames.length > 0) {
      trackFrame(frames, ch);
      current += ch;
    } else if (
      (ch === "&" && command[i + 1] === "&") ||
      (ch === "|" && command[i + 1] === "|")
    ) {
      flush(ch + ch);
      i += 1;
    } else if (ch === "|" && afterWrite) {
      current += ch;
    } else if (
      ch === "|" &&
      command[i + 1] === "&" &&
      (splitAmpersand || nested || command[i + 2] !== "&")
    ) {
      flush("|");
      i += 1;
    } else if (ch === "&" && afterRedirect) {
      current += ch;
    } else if (ch === "&" && !splitAmpersand) {
      current += ch;
    } else if (ch === "&" && command[i + 1] === ">" && !splitCombined) {
      current += ch;
    } else if (ch === "&" && disown && DISOWN_MARKS.has(command[i + 1])) {
      flush("&");
      i += 1;
    } else if (SEPARATORS.has(ch)) {
      flush(ch);
    } else {
      current += ch;
    }
  }
  if (frames.length > 0) throw new Undecidable();
  flush();
  return withSeparators(segments, after);
}

const AMPERSAND_READINGS = [
  { splitAmpersand: false, splitCombined: false },
  { splitAmpersand: true, splitCombined: false },
  { splitAmpersand: true, splitCombined: true },
];
const PLAIN_READINGS = AMPERSAND_READINGS.map((reading) => ({
  ...reading,
  nested: false,
}));
const NESTED_READINGS = AMPERSAND_READINGS.map((reading) => ({
  ...reading,
  nested: true,
}));
const PIECES_READING = { ...PLAIN_READINGS[1], disown: true };

export function splitSegments(command) {
  return scanSegments(command, PIECES_READING);
}

export function splitPlain(command) {
  return scanSegments(command, PLAIN_READINGS[0]);
}

function unique(lists) {
  const byKey = new Map();
  for (const segments of lists) {
    byKey.set(JSON.stringify([segments, separatorsOf(segments)]), segments);
  }
  return [...byKey.values()];
}

function readingModes(command) {
  let modes = [...PLAIN_READINGS, ...NESTED_READINGS];
  if (command.includes(ANSI)) {
    modes = [...modes, ...modes.map((reading) => ({ ...reading, ansi: true }))];
  }
  if (DISOWN_MARK.test(command)) {
    modes = [
      ...modes,
      ...modes
        .filter((reading) => reading.splitAmpersand)
        .map((reading) => ({ ...reading, disown: true })),
    ];
  }
  if (!command.includes("#")) return modes;
  return [
    ...modes,
    ...modes.map((reading) => ({ ...reading, comments: true })),
  ];
}

export function splitReadings(command) {
  const modes = readingModes(command);
  const plain = modes
    .filter((reading) => !reading.nested)
    .map((reading) => scanSegments(command, reading));
  try {
    const nested = modes
      .filter((reading) => reading.nested)
      .map((reading) => scanSegments(command, reading));
    return unique([...plain, ...nested]);
  } catch (error) {
    if (error instanceof Undecidable) throw new Undecidable(unique(plain));
    throw error;
  }
}

export function trailingParens(text) {
  let count = 0;
  while (text[text.length - 1 - count] === ")") count += 1;
  return count;
}

function bodyEnd(text) {
  let end = text.length;
  while (end > 0 && (text[end - 1] === ")" || text[end - 1].trim() === "")) {
    end -= 1;
  }
  return end;
}

export function tokenize(
  segment,
  platform = process.platform,
  { framed = false, ansi = false, uncommented = false } = {},
) {
  const opened = segment.replace(/^\(+/, "");
  const text = framed
    ? opened
    : opened.slice(0, opened.length - trailingParens(opened)).trim();
  const end = framed ? bodyEnd(text) : text.length;
  const tokens = [];
  const frames = [];
  let current = "";
  let inToken = false;
  let quote = null;
  let truncated = false;
  let ampersandAt = -1;
  let verified = -1;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    const found = framed && quote === null ? openerAt(text, i) : null;
    if (found !== null) {
      inToken = true;
      frames.push(found.closer);
      current += found.text;
      i += 1;
    } else if (frames.length > 0) {
      current += ch;
      if (quote === ANSI) {
        if (ch === "\\" && i + 1 < text.length) {
          i += 1;
          current += text[i];
        } else if (ch === "'") {
          quote = null;
        }
      } else if (quote === "'") {
        if (ch === "'") quote = null;
      } else if (quote === '"') {
        if (ch === "\\" && i + 1 < text.length) {
          i += 1;
          current += text[i];
        } else if (ch === '"') {
          quote = null;
        }
      } else if (ch === "\\" && i + 1 < text.length) {
        i += 1;
        current += text[i];
      } else if (ansi && ch === "$" && text[i + 1] === "'") {
        quote = ANSI;
        i += 1;
        current += "'";
      } else if (ch === "'" || ch === '"') {
        quote = ch;
      } else if (ch === "`") {
        toggleBacktick(frames);
      } else {
        trackFrame(frames, ch);
      }
    } else if (quote === ANSI) {
      if (ch === "'") {
        quote = null;
        truncated = false;
      } else if (ch === "\\" && i + 1 < text.length) {
        const escape = readAnsiEscape(text, i);
        truncated ||= escape.nul;
        if (!truncated) current += escape.text;
        i = escape.end;
      } else if (!truncated) {
        current += ch;
      }
    } else if (quote === "'") {
      if (ch === "'") quote = null;
      else current += ch;
    } else if (quote === '"') {
      if (ch === "\\" && i + 1 < text.length) {
        const next = text[i + 1];
        if (['"', "\\", "$", "`"].includes(next)) {
          current += next;
          i += 1;
        } else {
          current += ch;
        }
      } else if (ch === '"') {
        quote = null;
      } else {
        current += ch;
      }
    } else if (framed && ch === "`") {
      inToken = true;
      frames.push("`");
      current += ch;
    } else if (framed && ch === ")" && i >= end) {
      break;
    } else if (uncommented && ch === "#" && !inToken) {
      break;
    } else if (/\s/.test(ch)) {
      if (inToken) tokens.push(current);
      current = "";
      inToken = false;
      ampersandAt = -1;
      verified = -1;
    } else if (ch === "\\" && i + 1 < text.length) {
      inToken = true;
      if (platform === "win32" && !SHELL_ESCAPABLE.test(text[i + 1])) {
        current += ch;
      } else {
        current += text[i + 1];
        i += 1;
      }
    } else if (ansi && ch === "$" && text[i + 1] === "'") {
      inToken = true;
      quote = ANSI;
      truncated = false;
      i += 1;
    } else if (ch === "'" || ch === '"') {
      inToken = true;
      quote = ch;
    } else if ((ch === ">" || ch === "<") && inToken && text[i + 1] !== "(") {
      if (current.length === verified || OPERATOR_PREFIX.test(current)) {
        current += ch;
      } else {
        const glued = ampersandAt === current.length - 1 && ch === ">";
        tokens.push(glued ? current.slice(0, -1) : current);
        current = glued ? `&${ch}` : ch;
        ampersandAt = -1;
      }
      verified = current.length;
    } else {
      inToken = true;
      if (ch === "&") ampersandAt = current.length;
      if ((ch === "&" || ch === "|") && current.length === verified) {
        verified += 1;
      }
      current += ch;
    }
  }
  if (inToken) tokens.push(current);
  return tokens;
}

const FRAMED_HINT = /[$`]|[<>]\(/;

function tokenizerReadings(segment, platform, options = {}) {
  const platforms = platform === "win32" ? [platform, "linux"] : [platform];
  const ansi = segment.includes(ANSI) ? [true, false] : [false];
  return ansi.flatMap((reading) =>
    platforms.map((name) =>
      tokenize(segment, name, { ...options, ansi: reading }),
    ),
  );
}

export function uncommentedReadings(segment, platform = process.platform) {
  if (!segment.includes("#")) return [];
  return tokenizerReadings(segment, platform, {
    framed: true,
    uncommented: true,
  });
}

export function tokenizeFloor(segment, platform = process.platform) {
  return unique(tokenizerReadings(segment, platform));
}

export function tokenizeReadings(segment, platform = process.platform) {
  const base = tokenizeFloor(segment, platform);
  if (!FRAMED_HINT.test(segment)) return base;
  return unique([
    ...base,
    ...tokenizerReadings(segment, platform, { framed: true }),
  ]);
}

function leadingRedirectEnd(tokens) {
  let index = 0;
  while (index < tokens.length) {
    const operator = REDIRECT_OPERATOR.exec(tokens[index]);
    if (operator === null) break;
    index += operator[0].length === tokens[index].length ? 2 : 1;
  }
  return Math.min(index, tokens.length);
}

function moveLeadingRedirects(tokens) {
  const end = leadingRedirectEnd(tokens);
  return {
    tokens: [...tokens.slice(end), ...tokens.slice(0, end)],
    moved: end > 0,
  };
}

function stripOnce(tokens, cwd) {
  let index = 0;
  let nextCwd = cwd;
  while (index < tokens.length) {
    const token = tokens[index];
    if (ASSIGNMENT.test(token)) {
      index += 1;
    } else if (["command", "sudo", "nohup", "time", "exec"].includes(token)) {
      index += 1;
    } else if (token === "env") {
      index += 1;
      while (
        index < tokens.length &&
        (tokens[index].startsWith("-") || ASSIGNMENT.test(tokens[index]))
      ) {
        const flag = tokens[index];
        if (
          (flag === "-C" || flag === "--chdir") &&
          index + 1 < tokens.length
        ) {
          nextCwd = resolve(nextCwd, tokens[index + 1]);
          index += 2;
        } else if (flag.startsWith("--chdir=")) {
          nextCwd = resolve(nextCwd, flag.slice("--chdir=".length));
          index += 1;
        } else if (flag === "-u") {
          index += 2;
        } else {
          index += 1;
        }
      }
    } else {
      break;
    }
  }
  return { tokens: tokens.slice(index), cwd: nextCwd };
}

export function stripPrefixes(tokens, cwd) {
  const first = moveLeadingRedirects(tokens);
  let current = { tokens: first.tokens, cwd, redirected: first.moved };
  for (;;) {
    const stripped = stripOnce(current.tokens, current.cwd);
    if (stripped.tokens.length === current.tokens.length) return current;
    const moved = moveLeadingRedirects(stripped.tokens);
    current = {
      tokens: moved.tokens,
      cwd: stripped.cwd,
      redirected: current.redirected || moved.moved,
    };
  }
}

function plainResolve(base, path) {
  return resolve(base, path);
}

function skipAssignments(tokens) {
  let index = 0;
  while (index < tokens.length && ASSIGNMENT.test(tokens[index])) index += 1;
  return tokens.slice(index);
}

function onlyRedirects(tokens) {
  return leadingRedirectEnd(tokens) === tokens.length;
}

function afterPattern(tokens) {
  const at = tokens.findIndex((token) => token.includes(")"));
  if (at === -1) return null;
  const tail = tokens[at].slice(tokens[at].indexOf(")") + 1);
  return tail === "" ? tokens.slice(at + 1) : [tail, ...tokens.slice(at + 1)];
}

function reading(rest, asks = []) {
  return { rest, asks };
}

function braceReadings(rest) {
  const found = [];
  for (let at = 0; at < rest.length; at += 1) {
    if (rest[at] === "{") {
      found.push(reading(rest.slice(at + 1), [KEYWORD_SHAPE]));
      if (found.length === MAX_BRACE_READINGS) break;
    }
  }
  return found;
}

function caseReadings(rest) {
  if (rest.length < 2 || rest[1] !== "in") {
    return [reading(rest.slice(1), [KEYWORD_SHAPE])];
  }
  return [reading(afterPattern(rest.slice(2)) ?? [])];
}

function splitAtParen(tokens, at) {
  const paren = tokens[at].indexOf("(");
  if (paren <= 0) return tokens;
  return [
    ...tokens.slice(0, at),
    tokens[at].slice(0, paren),
    tokens[at].slice(paren),
    ...tokens.slice(at + 1),
  ];
}

function parenOffsets(word) {
  const offsets = [];
  let at = word.indexOf("(", 1);
  while (at > 0) {
    offsets.push(at);
    at = word.indexOf("(", at + 1);
  }
  return offsets;
}

function coprocReadings(rest) {
  const readings = [reading(rest)];
  if (rest.length === 0) return readings;
  const offsets = parenOffsets(rest[0]);
  for (const at of offsets.slice(0, MAX_COPROC_SPLITS)) {
    const split = [rest[0].slice(0, at), rest[0].slice(at), ...rest.slice(1)];
    readings.push(reading(split), reading(split.slice(1)));
  }
  if (offsets.length > MAX_COPROC_SPLITS) {
    readings.push(reading(rest.slice(1), [KEYWORD_SHAPE]));
  }
  if (!rest[0].startsWith("(")) readings.push(reading(rest.slice(1)));
  return readings;
}

function functionReadings(rest) {
  return [
    reading(rest.slice(1), [KEYWORD_SHAPE]),
    reading(rest.slice(2), [KEYWORD_SHAPE]),
  ];
}

export function splitKeywordParen(tokens) {
  const paren = tokens.length === 0 ? -1 : tokens[0].indexOf("(");
  const glued = paren > 0 && PAREN_WORDS.has(tokens[0].slice(0, paren));
  return glued ? splitAtParen(tokens, 0) : tokens;
}

export function readKeyword(body) {
  const word = body[0];
  const rest = body.slice(1);
  if (OPENING_WORDS.has(word)) {
    const braces = HEADER_WORDS.has(word) ? braceReadings(rest) : [];
    return [reading(rest), ...braces];
  }
  if (CLOSING_WORDS.has(word)) {
    const plain = rest.filter((token) => token !== "&");
    return [reading(rest, onlyRedirects(plain) ? [] : [KEYWORD_SHAPE])];
  }
  if (LOOP_WORDS.has(word)) {
    const asks = rest.length === 0 ? [KEYWORD_SHAPE] : [];
    return [reading([], asks), ...braceReadings(rest)];
  }
  if (word === "case") return caseReadings(rest);
  if (word === "in") return [reading(afterPattern(rest) ?? [])];
  if (word === "coproc") return coprocReadings(rest);
  if (word === "function") return functionReadings(rest);
  if (rest.length > 0 && rest[0].startsWith("()")) {
    return [reading(rest.slice(1), [KEYWORD_SHAPE])];
  }
  if (word.includes(")")) return [reading(afterPattern(body))];
  return null;
}

export function lineMoves(line, names = NO_NAMES) {
  const ansi = line.includes(ANSI) ? [true, false] : [false];
  return ansi.some((reading) =>
    scanSegments(line, { ...PIECES_READING, ansi: reading }).some((segment) =>
      tokenize(segment, process.platform, { ansi: reading }).some(
        (token) => MOVING_WORDS.has(token) || names.has(token),
      ),
    ),
  );
}

function changesFolder(parsed, names) {
  return (
    parsed.eval &&
    (parsed.opaque || parsed.nested.some((line) => lineMoves(line, names)))
  );
}

function leadingParens(token) {
  let count = 0;
  while (token[count] === "(") count += 1;
  return count;
}

function dropClosers(tokens, open) {
  const kept = [];
  let left = open;
  let inner = 0;
  let closed = 0;
  for (const token of tokens) {
    if (left === 0) {
      kept.push(token);
      continue;
    }
    let piece = "";
    for (const ch of token) {
      if (ch === "(") {
        inner += 1;
        piece += ch;
      } else if (ch === ")" && inner > 0) {
        inner -= 1;
        piece += ch;
      } else if (ch === ")" && left > 0) {
        left -= 1;
        closed += 1;
        if (piece !== "") kept.push(piece);
        piece = "";
      } else {
        piece += ch;
      }
    }
    if (piece !== "") kept.push(piece);
  }
  return { tokens: kept, closed };
}

function enterSubshell(tokens, open) {
  let rest = tokens;
  let opens = 0;
  while (rest.length > 0 && rest[0].startsWith("(")) {
    const count = leadingParens(rest[0]);
    opens += count;
    const tail = rest[0].slice(count);
    rest = tail === "" ? rest.slice(1) : [tail, ...rest.slice(1)];
  }
  const inside = dropClosers(rest, open + opens);
  return { tokens: inside.tokens, opens, closed: inside.closed };
}

function fedFields(item, reading = {}) {
  if (item.fed !== true && reading.fed !== true) return {};
  const replace = [...(item.replace ?? []), ...(reading.replace ?? [])];
  return replace.length === 0 ? { fed: true } : { fed: true, replace };
}

function subshellFields(item) {
  const opens = item.opens ?? 0;
  const closed = item.closed ?? 0;
  return opens > 0 || closed > 0 ? { opens, closed } : {};
}

function joinContinuations(command, { comments = false } = {}) {
  if (!command.includes("\\")) return command;
  let joined = "";
  let quote = null;
  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i];
    if (quote === "'") {
      joined += ch;
      if (ch === "'") quote = null;
    } else if (
      comments &&
      quote === null &&
      ch === "#" &&
      (startsWord(joined.at(-1)) || startsWord(command[i - 1]))
    ) {
      const end = commentEnd(command, i);
      joined += command.slice(i, end);
      i = end - 1;
    } else if (ch === "\\") {
      const next = command[i + 1];
      const crlf = next === "\r" && command[i + 2] === "\n";
      if (next === "\n") {
        i += 1;
      } else if (crlf) {
        i += 2;
      } else if (next === undefined) {
        joined += ch;
      } else {
        joined += ch + next;
        i += 1;
      }
    } else if (quote === '"') {
      joined += ch;
      if (ch === '"') quote = null;
    } else {
      joined += ch;
      if (ch === "'" || ch === '"') quote = ch;
    }
  }
  return joined;
}

const CLOBBER_MARK = /(?:&>>?|>>?&|>>?)[!|]|>>&/;

function zshClobberReading(command) {
  return command
    .replace(/>>&[!|]?/g, "&>>")
    .replace(/>&[!|]/g, ">&")
    .replace(/(&>>?|>>?)[!|]/g, "$1");
}

export function joinedReadings(command) {
  const found = new Set([command, joinContinuations(command)]);
  if (command.includes("#")) {
    found.add(joinContinuations(command, { comments: true }));
  }
  if (CLOBBER_MARK.test(command)) {
    for (const text of [...found]) found.add(zshClobberReading(text));
  }
  return [...found];
}

function unwrapFrom(start, { resolveDir, keywords, names, tick }) {
  const table = wrapperTable(keywords);
  const done = [];
  const pending = [start];
  let expanded = 0;
  while (pending.length > 0) {
    tick();
    const current = pending.pop();
    const assigned = skipAssignments(current.tokens);
    const body = keywords ? splitKeywordParen(assigned) : assigned;
    const moved = moveLeadingRedirects(body);
    if (moved.moved && !REDIRECT_OPERATOR.test(moved.tokens[0] ?? "")) {
      pending.push({ ...current, tokens: moved.tokens, redirected: true });
      continue;
    }
    if (keywords && body.length > 0 && body[0].startsWith("(")) {
      const entered = enterSubshell(body, 0);
      pending.push({
        ...current,
        tokens: entered.tokens,
        opens: (current.opens ?? 0) + entered.opens,
        closed: (current.closed ?? 0) + entered.closed,
        steps: current.steps + 1,
      });
      continue;
    }
    const parsed =
      body.length === 0
        ? null
        : parseWrapper(body, current.cwd, resolveDir, 0, table);
    const keyword =
      !keywords || body.length === 0 || parsed !== null
        ? null
        : readKeyword(body);
    const stackable = parsed !== null || keyword !== null;
    if (!stackable || current.steps >= MAX_WRAPPER_STEPS) {
      done.push({
        tokens: body,
        cwd: current.cwd,
        redirected: current.redirected,
        nested: current.nested,
        writes: current.writes,
        moves: current.moves,
        asks: stackable ? [...current.asks, TOO_MANY_WRAPPERS] : current.asks,
        ...subshellFields(current),
        ...fedFields(current),
      });
      continue;
    }
    if (keyword !== null) {
      expanded += keyword.length - 1;
      if (expanded > MAX_EXPANSIONS) {
        done.push({
          tokens: [],
          cwd: current.cwd,
          redirected: current.redirected,
          nested: current.nested,
          writes: current.writes,
          moves: current.moves,
          asks: [...current.asks, TOO_MANY_WRAPPERS],
          ...subshellFields(current),
          ...fedFields(current),
        });
        continue;
      }
      for (const read of keyword) {
        pending.push({
          ...current,
          tokens: read.rest,
          asks: [...current.asks, ...read.asks],
          steps: current.steps + 1,
        });
      }
      continue;
    }
    const values = current.forks > 0 && parsed.unknown ? MAX_UNKNOWN_VALUES : 0;
    for (let extra = 0; extra <= values; extra += 1) {
      const reading =
        extra === 0
          ? parsed
          : parseWrapper(body, current.cwd, resolveDir, extra, table);
      pending.push({
        tokens: reading.rest,
        cwd: reading.cwd,
        redirected: current.redirected,
        nested: [...current.nested, ...reading.nested],
        writes: [...current.writes, ...reading.writes],
        moves: current.moves || changesFolder(reading, names),
        asks: [...current.asks, ...reading.asks],
        forks: values > 0 ? 0 : current.forks,
        steps: current.steps + 1,
        ...subshellFields(current),
        ...fedFields(current, reading),
      });
    }
  }
  return done;
}

function redirectFreeReadings(first, options) {
  const { keywords } = options;
  const bare = withoutRedirects(first.tokens);
  const wraps = (word) =>
    isWrapper(programName(word.replace(/^\(+/, "")), wrapperTable(keywords));
  if (bare.length === first.tokens.length || !bare.some(wraps)) return [];
  const words = skipAssignments(bare).length;
  const start = { ...first, tokens: bare };
  return unwrapFrom(start, options).filter(
    ({ tokens }) => tokens.length < words && !MOVING_WORDS.has(tokens[0]),
  );
}

export function stripReadings(
  tokens,
  cwd,
  resolveDir = plainResolve,
  {
    floor = false,
    keywords = true,
    names = NO_NAMES,
    open = 0,
    tick = () => {},
  } = {},
) {
  const base = {
    ...stripPrefixes(tokens, cwd),
    nested: [],
    writes: [],
    moves: false,
    asks: [],
  };
  const readings = [{ ...base, floor: true }];
  if (floor) return readings;
  const first = {
    tokens,
    cwd,
    redirected: false,
    nested: [],
    writes: [],
    moves: false,
    asks: [],
    forks: 1,
    steps: 0,
  };
  const starts = [first];
  if (keywords && open > 0) {
    const entered = dropClosers(tokens, open);
    if (entered.closed > 0) {
      starts.push({ ...first, tokens: entered.tokens, closed: entered.closed });
    }
  }
  const known = new Set([JSON.stringify(base)]);
  const options = { resolveDir, keywords, names, tick };
  const unwrapped = [
    ...starts.flatMap((begin) => unwrapFrom(begin, options)),
    ...redirectFreeReadings(first, options),
  ];
  for (const reading of unwrapped) {
    const key = JSON.stringify(reading);
    if (!known.has(key)) {
      known.add(key);
      readings.push({ ...reading, floor: false });
    }
  }
  return readings;
}

function ddOutputs(tokens) {
  if (tokens.length === 0 || programName(tokens[0]) !== "dd") return [];
  return tokens
    .slice(1)
    .map(ddOutput)
    .filter((target) => target !== null);
}

export function withoutRedirects(tokens) {
  const kept = [];
  for (let at = 0; at < tokens.length; at += 1) {
    const token = tokens[at];
    const operator = REDIRECT_OPERATOR.exec(token);
    if (operator === null) {
      kept.push(token);
    } else if (operator[0].length === token.length) {
      at += 1;
    }
  }
  return kept;
}

export function redirectTargets(tokens) {
  const targets = ddOutputs(tokens);
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    const operator = WRITE_OPERATOR.exec(token);
    if (operator !== null) {
      const inline = token.slice(operator[0].length);
      const word = inline === "" ? tokens[i + 1] : inline;
      const duplicate = operator[0].endsWith("&");
      const descriptor = word === undefined || DESCRIPTOR_WORD.test(word);
      if (word !== undefined && !(duplicate && descriptor)) {
        if (!/^[&>|]/.test(inline)) targets.push(word);
      }
    }
  }
  return targets;
}
