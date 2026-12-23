const HEREDOC_WORD =
  /<<(-?)[ \t]*(?:'([^'\n]*)'|"([^"\n]*)"|\\([^\s;&|<>()]+)|([^\s;&|<>()'"\\$`]+))/y;
const WORD_BREAK = /[\s;&|()]/;
const UNESCAPING_OPENERS = ["${", "((", "["];
const HEREDOC_NEXT = /^(?:[\s;&|<>()]|$)/;
const CLOSERS = { "]": "[", "}": "${" };
const TICK_ESCAPE = /\\([$`\\])/g;
const QUOTED_TICK_ESCAPE = /\\([$`\\"])/g;
const ANSI = "$'";

function lineEnd(text, from) {
  const at = text.indexOf("\n", from);
  return at === -1 ? text.length : at;
}

function closingTick(text, from) {
  for (let at = from; at < text.length; at += 1) {
    if (text[at] === "\\") at += 1;
    else if (text[at] === "`") return at;
  }
  return -1;
}

function heredocEnd(text, from, { strip, word }) {
  let at = from;
  while (at < text.length) {
    const end = lineEnd(text, at);
    const line = text.slice(at, end);
    if ((strip ? line.replace(/^\t+/, "") : line) === word) return end;
    at = end + 1;
  }
  return text.length;
}

function without(text, from, to, cuts) {
  let kept = "";
  let at = from;
  for (const [start, end] of cuts) {
    if (start < at || end > to) continue;
    kept += text.slice(at, start);
    at = end;
  }
  return kept + text.slice(at, to);
}

function heredocAt(text, at) {
  HEREDOC_WORD.lastIndex = at;
  const found = HEREDOC_WORD.exec(text);
  if (found === null) return null;
  if (!HEREDOC_NEXT.test(text[HEREDOC_WORD.lastIndex] ?? "")) return null;
  const [, strip, single, double, escaped, bare] = found;
  return {
    strip: strip === "-",
    word: single ?? double ?? escaped ?? bare,
    quoted: bare === undefined,
    end: HEREDOC_WORD.lastIndex,
  };
}

function tickBodies(body, quoted) {
  const plain = body.replace(TICK_ESCAPE, "$1");
  const unquoted = quoted ? body.replace(QUOTED_TICK_ESCAPE, "$1") : plain;
  return unquoted === plain ? [plain] : [plain, unquoted];
}

function mathReader(text) {
  const open = { "[": 0, "${": 0, "((": 0 };
  let parenAt = -1;
  const pair = (at) => {
    const doubled = parenAt === at - 1 && text[at - 1] === text[at];
    parenAt = doubled ? -1 : at;
    return doubled;
  };
  return {
    read(at) {
      const ch = text[at];
      if (ch === "[") open["["] += 1;
      else if (ch === "$" && text[at + 1] === "{") open["${"] += 1;
      else if (ch === "$" && text.startsWith("((", at + 1)) open["(("] += 1;
      else if (ch === "(" && pair(at)) open["(("] += 1;
      else if (ch === ")" && open["(("] > 0 && pair(at)) open["(("] -= 1;
      const closed = CLOSERS[ch];
      if (closed !== undefined && open[closed] > 0) open[closed] -= 1;
    },
    inside: () => Object.values(open).some((count) => count > 0),
  };
}

function firstOpener(text) {
  const found = UNESCAPING_OPENERS.map((opener) => text.indexOf(opener));
  return Math.min(...found.map((at) => (at === -1 ? Infinity : at)));
}

export function readSubstitutions(text, tick, { unescape = true } = {}) {
  const bodies = [];
  const literal = new Set();
  const cuts = [];
  const notes = [];
  let escaped = -1;
  const frames = [];
  let pending = [];
  let quote = null;
  const math = mathReader(text);
  const opener = firstOpener(text);
  const quotedAt = (at) => unescape && (quote === '"' || opener < at);

  const open = (from) => {
    frames.push({ from, depth: 0, quote });
    quote = null;
  };
  const close = (at) => {
    const frame = frames.pop();
    quote = frame.quote;
    if (frames.length === 0) {
      bodies.push(without(text, frame.from, at, cuts));
    }
  };
  const skipBodies = (from) => {
    let at = from;
    for (const heredoc of pending) {
      const end = heredocEnd(text, at, heredoc);
      const body = text.slice(at, end);
      if (heredoc.quoted) {
        for (const line of body.split("\n")) literal.add(line.trim());
        cuts.push([at, end]);
      } else {
        const inner = readSubstitutions(body, tick);
        for (const line of inner.literal) literal.add(line);
        cuts.push(...inner.cuts.map(([from, to]) => [at + from, at + to]));
      }
      at = Math.min(end + 1, text.length);
    }
    pending = [];
    return at;
  };

  for (let i = 0; i < text.length; i += 1) {
    tick();
    const ch = text[i];
    const next = text[i + 1];
    if (quote === null && ch !== "\\") math.read(i);
    if (quote === "'") {
      if (ch === "'") quote = null;
    } else if (ch === "\\") {
      i += 1;
      escaped = i;
    } else if (quote === ANSI) {
      if (ch === "'") quote = null;
    } else if (ch === "`") {
      const end = closingTick(text, i + 1);
      if (end === -1) break;
      if (frames.length === 0) {
        bodies.push(...tickBodies(text.slice(i + 1, end), quotedAt(i)));
      }
      i = end;
    } else if (ch === "$" && next === "(") {
      if (text[i + 2] !== "(") {
        open(i + 2);
        i += 1;
      } else {
        if (frames.length > 0) frames.at(-1).depth += 2;
        i += 2;
      }
    } else if (quote === '"') {
      if (ch === '"') quote = null;
    } else if ((ch === "<" || ch === ">") && next === "(") {
      open(i + 2);
      i += 1;
    } else if (ch === "$" && next === "'") {
      quote = ANSI;
      i += 1;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
    } else if (
      ch === "#" &&
      (i === 0 || (escaped !== i - 1 && WORD_BREAK.test(text[i - 1])))
    ) {
      const end = lineEnd(text, i);
      notes.push([i, end]);
      i = end - 1;
    } else if (text.startsWith("<<<", i)) {
      i += 2;
    } else if (ch === "<" && next === "<") {
      const heredoc = math.inside() ? null : heredocAt(text, i);
      if (heredoc !== null) {
        pending.push(heredoc);
        i = heredoc.end - 1;
      }
    } else if (ch === "\n" && pending.length > 0) {
      i = skipBodies(i + 1) - 1;
    } else if (frames.length > 0 && ch === "(") {
      frames.at(-1).depth += 1;
    } else if (frames.length > 0 && ch === ")") {
      if (frames.at(-1).depth > 0) frames.at(-1).depth -= 1;
      else close(i);
    }
  }
  const dropped = [...cuts, ...notes].sort((a, b) => a[0] - b[0]);
  return {
    bodies,
    literal,
    cuts,
    code: without(text, 0, text.length, cuts),
    spoken: without(text, 0, text.length, notes),
    unquoted: without(text, 0, text.length, dropped),
  };
}
