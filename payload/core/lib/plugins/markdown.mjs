const INVISIBLE = /[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu;
const LOAD_COMMAND = /!(?:\$[^\s`]*)?`|(?:```|~~~)[^\S\n]*!/;
const IMPORT = /(^|[^\p{L}\p{N}])@\S|@[^\s@]*@\S/u;
const LINK = /\]\(|\]:/;
const LINK_GOES_ON = /\]:|\]\((?![^\s()`]*\))/;
const FENCE = /^( {0,3})(`{3,}|~{3,})(.*)$/;
const CONTAINER_FENCE = /^\s*(?:(?:>|[-*+]|\d{1,9}[.)])[ \t]*)+(?:```|~~~)/;
const DEEP_FENCE = /^(?: {4,}| *\t[ \t]*)(?:```|~~~)/;
const HTML_LINE = /^[\s>*+\-\d.)]*<[A-Za-z!/?]/;
const HIDING_TAG =
  /<[A-Za-z!/?][^>]*`|<[A-Za-z][^<>]*$|<[A-Za-z][^<>]*=[ \t]*["'][^"']*>/;
const BLANK = /^[ \t]*$/;
const AUTOLINK = /(?:https?|ftp):\/\/|www\./i;
const EMPHASIS = /[*_]/;

export function runsOnLoad(text) {
  return LOAD_COMMAND.test(text.replace(/\r\n?/g, "\n").replace(INVISIBLE, ""));
}

function closingRuns(runs) {
  const closers = [];
  const later = new Map();
  for (let index = runs.length - 1; index >= 0; index -= 1) {
    const { length } = runs[index][0];
    closers[index] = later.get(length);
    later.set(length, index);
  }
  return closers;
}

function hidesAcross(before, span, ticks, tilde) {
  const word = before.split(/\s/).at(-1);
  return (
    AUTOLINK.test(word) ||
    word.endsWith("~") ||
    (tilde && span.includes("~")) ||
    (ticks > 1 && EMPHASIS.test(span))
  );
}

function withoutLineSpans(line, struck) {
  if (line.includes("\\`") || HIDING_TAG.test(line)) return null;
  if (line.includes("`") && LINK.test(line)) return null;
  const runs = [...line.matchAll(/`+/g)];
  const closers = closingRuns(runs);
  const piped = line.includes("|");
  const tilde = line.indexOf("~");
  let out = "";
  let from = 0;
  for (let open = 0; open < runs.length; open += 1) {
    const close = closers[open];
    if (close === undefined) return null;
    const start = runs[open].index;
    const end = runs[close].index + runs[close][0].length;
    const span = line.slice(start, end);
    if (piped && span.includes("|")) return null;
    const before = line.slice(from, start);
    const opened = struck || (tilde !== -1 && tilde < start);
    if (hidesAcross(before, span, runs[open][0].length, opened)) return null;
    out += `${before} `;
    from = end;
    open = close;
  }
  return out + line.slice(from);
}

function withoutSpans(paragraph) {
  if (paragraph.some((line) => LINK_GOES_ON.test(line))) return paragraph;
  let struck = false;
  const cut = paragraph.map((line) => {
    const kept = withoutLineSpans(line, struck);
    struck ||= line.includes("~");
    return kept;
  });
  return cut.includes(null) ? paragraph : cut;
}

function closes(line, fence) {
  const found = FENCE.exec(line);
  if (found === null || found[2][0] !== fence.mark[0]) return false;
  if (found[2].length < fence.mark.length) return false;
  return /^ *$/.test(found[3]) ? true : null;
}

function opening(line) {
  const found = FENCE.exec(line);
  if (found === null) return null;
  const [, indent, mark, info] = found;
  if (mark.startsWith("`") && info.includes("`")) return null;
  return { indent: indent.length, mark, info };
}

const ambiguous = (line) =>
  CONTAINER_FENCE.test(line) ||
  DEEP_FENCE.test(line) ||
  HTML_LINE.test(line) ||
  line.includes("<!--");

function outsideCode(lines) {
  const out = [];
  let paragraph = [];
  let fence = null;
  const flush = () => {
    out.push(...withoutSpans(paragraph));
    paragraph = [];
  };
  for (const line of lines) {
    if (fence !== null) {
      if (!BLANK.test(line) && line.search(/[^ ]/) < fence.indent) return null;
      const closed = closes(line, fence);
      if (closed === null) return null;
      if (closed) fence = null;
      continue;
    }
    if (ambiguous(line)) return null;
    fence = opening(line);
    if (fence !== null) {
      flush();
      out.push(fence.info);
    } else if (BLANK.test(line)) {
      flush();
      out.push("");
    } else {
      paragraph.push(line);
    }
  }
  if (fence !== null) return null;
  flush();
  return out;
}

const RAW_BLOCK = /<(?:pre|script|style|textarea)\b|<\?|<![A-Z]|<!\[CDATA/i;

export function leftOpen(text) {
  let fence = null;
  let fenced = false;
  const prose = [];
  for (const line of text.replace(/\r\n?/g, "\n").split("\n")) {
    if (fence === null) {
      fence = opening(line);
      if (fence === null) prose.push(line);
      else fenced = true;
      continue;
    }
    if (!BLANK.test(line) && line.search(/[^ ]/) < fence.indent) return true;
    const closed = closes(line, fence);
    if (closed === null) return true;
    if (closed) fence = null;
  }
  const rest = prose.join("\n");
  const tagged = prose.some((line) => HTML_LINE.test(line));
  return (
    fence !== null ||
    RAW_BLOCK.test(rest) ||
    rest.lastIndexOf("<!--") > rest.lastIndexOf("-->") ||
    (fenced && (tagged || rest.includes("<!--")))
  );
}

function tickBeforeDefinition(text) {
  const tick = text.indexOf("`");
  return tick !== -1 && text.includes("]:", tick);
}

export function hasImport(text) {
  const normal = text.replace(/\r\n?/g, "\n");
  const live = tickBeforeDefinition(normal)
    ? null
    : outsideCode(normal.split("\n"));
  return IMPORT.test(live === null ? normal : live.join("\n"));
}
