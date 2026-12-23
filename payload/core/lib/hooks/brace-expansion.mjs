import { MAX_COMMAND_LENGTH } from "./heredoc.mjs";

const MAX_WORD_UNITS = 1024;
const MAX_WORDS = 256;
const MAX_ADDED_WORDS = 200;
const BREAKS = new Set([" ", "\t", "\n", ";", "&", "|", "<", ">", "(", ")"]);
const SEPARATORS = new Set(["\n", ";", "&", "|", "(", ")"]);
const LEADING = new Set(["then", "do", "else", "elif", "!", "{"]);
const ASSIGNMENT = /^[A-Za-z_]\w*\+?=/;
const LETTER_RANGE = /^([A-Za-z])\.\.([A-Za-z])(?:\.\.-?\d+)?$/;
const NUMBER_RANGE = /^-?\d+\.\.-?\d+(?:\.\.-?\d+)?$/;
const MAX_RANGE_CHARS = 64;

function closing(text, from, mark, escapes) {
  for (let at = from; at < text.length; at += 1) {
    if (escapes && text[at] === "\\") at += 1;
    else if (text[at] === mark) return at + 1;
  }
  return text.length;
}

function parameterEnd(text, from) {
  let depth = 1;
  for (let at = from; at < text.length; at += 1) {
    if (text[at] === "\\") at += 1;
    else if (text[at] === "{") depth += 1;
    else if (text[at] === "}") depth -= 1;
    if (depth === 0) return at + 1;
  }
  return text.length;
}

function unitEnd(text, at) {
  const ch = text[at];
  const next = text[at + 1];
  if (ch === "\\") return at + 2;
  if (ch === "'") return closing(text, at + 1, "'", false);
  if (ch === '"' || ch === "`") return closing(text, at + 1, ch, true);
  if (ch === "$" && next === "'") return closing(text, at + 2, "'", true);
  if (ch === "$" && next === "{") return parameterEnd(text, at + 2);
  return at + 1;
}

function rangeText(units) {
  if (units.length > MAX_RANGE_CHARS) return null;
  const inner = units.join("");
  const letters = LETTER_RANGE.exec(inner);
  if (letters !== null) {
    const [low, high] = [letters[1], letters[2]].sort();
    const mixed = low < "a" !== high < "a";
    return mixed ? "[A-z]" : `[${low}-${high}]`;
  }
  return NUMBER_RANGE.test(inner) ? "[0-9]*" : null;
}

function partners(units) {
  const open = [];
  const found = new Int32Array(units.length).fill(-1);
  for (let at = 0; at < units.length; at += 1) {
    if (units[at] === "{") open.push(at);
    else if (units[at] === "}" && open.length > 0) found[open.pop()] = at;
  }
  return found;
}

function levelMarks(units) {
  const pairs = partners(units);
  const size = units.length + 2;
  const comma = new Int32Array(size).fill(-1);
  const unmarked = new Int32Array(size).fill(-1);
  const marked = new Int32Array(size).fill(-1);
  for (let at = units.length - 1; at >= 0; at -= 1) {
    const unit = units[at];
    const skip = unit === "{" ? pairs[at] + 1 : at + 1;
    if (unit === "{" && pairs[at] === -1) continue;
    const marks = unit === "," || (unit === "." && units[at + 1] === ".");
    comma[at] = unit === "," ? at : comma[skip];
    unmarked[at] = marks ? marked[skip] : unmarked[skip];
    marked[at] = unit === "}" ? at : marked[skip];
  }
  return { pairs, comma, unmarked };
}

function firstGroup(units, from) {
  const { pairs, comma, unmarked } = levelMarks(units);
  const literalPair = from === 0 && units[0] === "{" && units[1] === "}";
  for (let at = literalPair ? 2 : from; at < units.length; at += 1) {
    const close = units[at] === "{" ? unmarked[at + 1] : -1;
    if (close === -1) continue;
    const commas = [];
    let mark = comma[at + 1];
    while (mark !== -1 && mark < close) {
      commas.push(mark);
      mark = comma[mark + 1];
    }
    const nested = units.slice(at + 1, close).includes("{");
    const range =
      commas.length === 0 && !nested && pairs[at] === close
        ? rangeText(units.slice(at + 1, close))
        : null;
    if (commas.length > 0 || range !== null) {
      return { at, close, commas, range };
    }
  }
  return null;
}

function choices(units, { at, close, commas, range }) {
  if (range !== null) return [[...range]];
  const marks = [at, ...commas, close];
  return commas
    .concat(close)
    .map((end, index) => units.slice(marks[index] + 1, end));
}

function expandWord(units, tick) {
  const done = [];
  const pending = [{ units, from: 0 }];
  while (pending.length > 0) {
    tick();
    const current = pending.pop();
    const group = firstGroup(current.units, current.from);
    if (group === null) {
      done.push(current.units.join(""));
      continue;
    }
    const head = current.units.slice(0, group.at);
    const tail = current.units.slice(group.close + 1);
    for (const part of choices(current.units, group).toReversed()) {
      pending.push({ units: head.concat(part, tail), from: group.at });
    }
    if (done.length + pending.length > MAX_WORDS) return null;
  }
  return done.filter((word) => word !== "");
}

function readWord(text, at) {
  const units = [];
  let end = at;
  while (end < text.length && !BREAKS.has(text[end])) {
    const next = unitEnd(text, end);
    units.push(text.slice(end, next));
    end = next;
  }
  return { units, end };
}

function lineEnd(text, from) {
  const at = text.indexOf("\n", from);
  return at === -1 ? text.length : at;
}

function bodiesEnd(text, from, delimiters) {
  let at = from;
  let waiting = 0;
  while (waiting < delimiters.length && at < text.length) {
    const end = lineEnd(text, at);
    if (text.slice(at, end).trim() === delimiters[waiting]) waiting += 1;
    at = end + 1;
  }
  return waiting === delimiters.length ? Math.min(at, text.length) : from;
}

export function unbrace(text, tick) {
  if (!text.includes("{")) return { text, failed: false };
  const delimiters = [];
  let out = "";
  let operator = "";
  let command = true;
  let failed = false;
  let spare = MAX_ADDED_WORDS;
  let at = 0;
  while (at < text.length) {
    tick();
    const ch = text[at];
    if (BREAKS.has(ch)) {
      if (ch === "<" || ch === ">") operator += ch;
      else if (ch !== " " && ch !== "\t") {
        operator = operator.endsWith(">") ? operator + ch : "";
      }
      if (SEPARATORS.has(ch) && !operator) command = true;
      out += ch;
      at += 1;
      if (ch === "\n" && delimiters.length > 0) {
        const end = bodiesEnd(text, at, delimiters);
        delimiters.length = 0;
        out += text.slice(at, end);
        at = end;
      }
      continue;
    }
    if (ch === "#" && (at === 0 || BREAKS.has(text[at - 1]))) {
      const end = lineEnd(text, at);
      out += text.slice(at, end);
      at = end;
      continue;
    }
    const { units, end } = readWord(text, at);
    const word = text.slice(at, end);
    at = end;
    if (operator === "<<") delimiters.push(word.replace(/^-|["'\\]/g, ""));
    const kept =
      (command && operator === "") || !units.includes("{") || operator === "<<";
    const long = !kept && units.length > MAX_WORD_UNITS;
    const found = kept || long ? null : expandWord(units, tick);
    const words = found !== null && found.length - 1 <= spare ? found : null;
    failed ||= !kept && words === null;
    spare -= words === null ? 0 : Math.max(0, words.length - 1);
    const joiner = operator.includes(">") ? ` ${operator} ` : " ";
    const expanded = words === null ? word : words.join(joiner);
    if (out.length + expanded.length > MAX_COMMAND_LENGTH) {
      failed ||= expanded !== word;
      out += word;
    } else out += expanded;
    if (operator === "") {
      command &&= LEADING.has(word) || ASSIGNMENT.test(word);
    }
    operator = "";
  }
  return { text: out, failed };
}
