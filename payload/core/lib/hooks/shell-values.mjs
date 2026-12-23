const NAMED = /\$(?:\{([A-Za-z_]\w*)\}|([A-Za-z_]\w*))/y;
const UNRESOLVED_AFTER_DOLLAR = /[({[0-9@*#?$!'-]/;
const UNQUOTED_STOP = /[\s;&|<>()]/;
const DQ_ESCAPABLE = /^[$`"\\\n]$/;
const DQ_SPECIAL = /[\\"$`]/g;
const ANSI_SPECIAL = /[\\']/g;
const COMMENT_BEFORE = /[\s;&|()]/;
const PLAIN_IN_FIELD = /^[\p{L}\p{M}\p{N}_./@%+=:,*?[\]-]$/u;
const FIELD_BREAKS = /([ \t\n]+)/;
const SPLITS_OR_GLOBS = /[ \t\n*?[]/;
const UNFOLLOWABLE = /[^\P{Cc}\t\n]/u;

export function followable(value, maxChars) {
  return (
    value !== null &&
    value !== "" &&
    value.length <= maxChars &&
    !UNFOLLOWABLE.test(value)
  );
}

export function createQuoting(text, start = 0) {
  const frames = [{ quote: "", parens: 0, tick: false }];
  let at = start;
  const open = (tick) => frames.push({ quote: "", parens: 0, tick });
  const step = () => {
    const top = frames[frames.length - 1];
    const ch = text[at];
    const next = text[at + 1];
    if (top.quote === "'") {
      if (ch === "'") top.quote = "";
    } else if (top.quote === "$'") {
      if (ch === "\\") at += 1;
      else if (ch === "'") top.quote = "";
    } else if (ch === "\\") {
      at += 1;
    } else if (ch === "$" && next === "(") {
      open(false);
      at += 1;
    } else if (ch === "`") {
      if (top.tick) frames.pop();
      else open(true);
    } else if (top.quote === '"') {
      if (ch === '"') top.quote = "";
    } else if (ch === "$" && next === "'") {
      top.quote = "$'";
      at += 1;
    } else if (ch === '"' || ch === "'") {
      top.quote = ch;
    } else if (
      ch === "#" &&
      (at === start || COMMENT_BEFORE.test(text[at - 1]))
    ) {
      const end = text.indexOf("\n", at);
      at = end === -1 ? text.length : end;
    } else if (ch === "(") {
      top.parens += 1;
    } else if (ch === ")") {
      if (top.parens > 0) top.parens -= 1;
      else if (frames.length > 1) frames.pop();
    }
    at += 1;
  };
  return (position) => {
    while (at < position) step();
    return frames[frames.length - 1].quote;
  };
}

function singleQuoted(value) {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function fieldChar(ch) {
  if (PLAIN_IN_FIELD.test(ch)) return ch;
  return ch === "'" ? "\\'" : `'${ch}'`;
}

function splitFields(value) {
  return value
    .split(FIELD_BREAKS)
    .map((part, at) =>
      at % 2 === 1 ? " " : Array.from(part, fieldChar).join(""),
    )
    .join("");
}

export function writtenAs(value, quote, splitting) {
  if (quote === '"') return value.replace(DQ_SPECIAL, "\\$&");
  if (quote === "'") return value.replaceAll("'", "'\\''");
  if (quote !== "") return value.replace(ANSI_SPECIAL, "\\$&");
  if (splitting !== null && SPLITS_OR_GLOBS.test(value)) splitting.seen = true;
  return splitting?.on === true ? splitFields(value) : singleQuoted(value);
}

export function assignedValue(word, env, home) {
  let out = "";
  let quote = "";
  let at = 0;
  if (word === "~" || word.startsWith("~/")) {
    out = home;
    at = 1;
  }
  for (; at < word.length; at += 1) {
    const ch = word[at];
    const next = word[at + 1] ?? "";
    if (quote === "'") {
      if (ch === "'") quote = "";
      else out += ch;
    } else if (ch === "\\") {
      if (quote === '"' && !DQ_ESCAPABLE.test(next)) out += ch;
      else {
        if (next !== "\n") out += next;
        at += 1;
      }
    } else if (ch === '"') {
      quote = quote === "" ? '"' : "";
    } else if (ch === "'" && quote === "") {
      quote = "'";
    } else if (ch === "`") {
      return null;
    } else if (ch === "$") {
      NAMED.lastIndex = at;
      const ref = NAMED.exec(word);
      if (ref === null) {
        const literal = quote === '"' && next === "'";
        if (!literal && UNRESOLVED_AFTER_DOLLAR.test(next)) return null;
        if (quote === "" && next === '"') return null;
        out += ch;
      } else {
        const value = env.get(ref[1] ?? ref[2]);
        if (value === undefined) return null;
        out += value;
        at += ref[0].length - 1;
      }
    } else if (quote === "" && UNQUOTED_STOP.test(ch)) {
      return null;
    } else {
      out += ch;
    }
  }
  return quote === "" ? out : null;
}
