const SINGLE_QUOTES = new Set(["'", "‘", "’", "‚", "‛"]);
const DOUBLE_QUOTES = new Set(['"', "“", "”", "„"]);
const DASHES = /^[–—―]/;
const BLANKS = new Set([" ", "\t", " "]);
const REDIRECT_TOKEN = /^(?:\d|\*)?>>?$/;
const REDIRECT_INLINE = /^(?:\d|\*)?>>?(?![>&])(.+)$/;
const REDIRECT_LEAD = /^(?:\d|\*)?>?$/;

class Unreadable extends Error {}

export function splitPowerShell(command) {
  try {
    return { ok: true, segments: scan(command) };
  } catch (error) {
    if (!(error instanceof Unreadable)) throw error;
    return { ok: false, segments: [] };
  }
}

function scan(text) {
  const segments = [];
  let words = [];
  let lead = null;
  let call = false;
  let opens = false;
  let piped = false;
  let token = null;

  const startToken = () => {
    token ??= { text: "", quoted: false, dollar: false };
    return token;
  };
  const endToken = () => {
    if (token === null) return;
    const dynamic =
      token.dollar || (!token.quoted && token.text.startsWith("@"));
    const text = token.quoted ? token.text : token.text.replace(DASHES, "-");
    words.push({ text, quoted: token.quoted, dynamic });
    token = null;
  };
  const endSegment = (nextLead, nextPiped = false, after = "") => {
    endToken();
    if (words.length > 0) {
      segments.push({ words, lead, call, opens, piped, after });
    }
    words = [];
    lead = nextLead;
    call = false;
    opens = false;
    piped = nextPiped;
  };
  const callsAhead = () =>
    (call && words.length === 0 && token === null) ||
    (words.length === 0 && token?.text === ".") ||
    (words.length === 1 && words[0].text === "." && token === null);

  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    const next = text[i + 1];
    if (SINGLE_QUOTES.has(ch)) {
      if (token?.text === "@") throw new Unreadable();
      const fresh = token === null;
      i = readSingle(text, i, startToken(), fresh);
    } else if (DOUBLE_QUOTES.has(ch)) {
      if (token?.text === "@") throw new Unreadable();
      const fresh = token === null;
      i = readDouble(text, i, startToken(), fresh);
    } else if (BLANKS.has(ch)) {
      endToken();
      i += 1;
    } else if (ch === "\r" || ch === "\n") {
      endSegment(null, false, "\n");
      i += 1;
    } else if (ch === "#" && token === null) {
      i = skipLine(text, i);
    } else if (ch === "<" && next === "#" && token === null) {
      i = skipBlockComment(text, i);
    } else if (ch === "`") {
      i = readEscape(text, i, startToken());
    } else if (ch === ";" || ch === "|") {
      const pipe = ch === "|" && next !== "|";
      const both = ch === "|" && next === "|";
      endSegment(null, pipe, both ? "||" : ch);
      i += both ? 2 : 1;
    } else if (ch === "&" && next === "&") {
      endSegment(null, false, "&&");
      i += 2;
    } else if (ch === "&" && token !== null && token.text.endsWith(">")) {
      startToken().text += ch;
      i += 1;
    } else if (ch === "&" && words.length === 0 && token === null) {
      call = true;
      i += 1;
    } else if (ch === "&") {
      endSegment(null, false, "&");
      i += 1;
    } else if (ch === "(") {
      if (callsAhead()) throw new Unreadable();
      opens = true;
      endSegment("paren");
      i += 1;
    } else if (ch === ")") {
      endSegment("paren");
      i += 1;
    } else if (
      ch === "{" &&
      (token?.text.endsWith("$") || token?.text === "@")
    ) {
      i = readBraced(text, i, token);
    } else if (ch === "{") {
      endSegment("block");
      i += 1;
    } else if (ch === "}") {
      endSegment("block");
      i += 1;
    } else if (ch === ",") {
      endToken();
      if (words.length > 0) words.at(-1).listed = true;
      i += 1;
    } else {
      const glued =
        ch === ">" &&
        token !== null &&
        (token.quoted || !REDIRECT_LEAD.test(token.text));
      if (glued) endToken();
      const open = startToken();
      if (ch === "$") open.dollar = true;
      open.text += ch;
      i += 1;
    }
  }
  endSegment(null);
  return segments;
}

function skipLine(text, from) {
  const end = text.slice(from).search(/\r|\n/);
  return end === -1 ? text.length : from + end;
}

function skipBlockComment(text, from) {
  const end = text.indexOf("#>", from + 2);
  if (end === -1) throw new Unreadable();
  return end + 2;
}

function readEscape(text, at, token) {
  const next = text[at + 1];
  if (next === undefined) return at + 1;
  if (next === "\r" || next === "\n") {
    const skip = next === "\r" && text[at + 2] === "\n" ? 3 : 2;
    return at + skip;
  }
  token.text += next;
  return at + 2;
}

function readBraced(text, at, token) {
  const end = text.indexOf("}", at);
  if (end === -1) throw new Unreadable();
  token.text += text.slice(at, end + 1);
  token.dollar = true;
  return end + 1;
}

function readSingle(text, at, token, fresh) {
  if (fresh) token.quoted = true;
  let i = at + 1;
  while (i < text.length) {
    if (SINGLE_QUOTES.has(text[i])) {
      if (SINGLE_QUOTES.has(text[i + 1])) {
        token.text += "'";
        i += 2;
      } else {
        return i + 1;
      }
    } else {
      token.text += text[i];
      i += 1;
    }
  }
  throw new Unreadable();
}

function readDouble(text, at, token, fresh) {
  if (fresh) token.quoted = true;
  let i = at + 1;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "`" && i + 1 < text.length) {
      token.text += text[i + 1];
      i += 2;
    } else if (DOUBLE_QUOTES.has(ch)) {
      if (DOUBLE_QUOTES.has(text[i + 1])) {
        token.text += '"';
        i += 2;
      } else {
        return i + 1;
      }
    } else {
      if (ch === "$") {
        if (text[i + 1] === "(") throw new Unreadable();
        token.dollar = true;
      }
      token.text += ch;
      i += 1;
    }
  }
  throw new Unreadable();
}

export function splitRedirects(words) {
  const rest = [];
  const targets = [];
  for (let i = 0; i < words.length; i += 1) {
    const word = words[i];
    const inline = word.quoted ? null : REDIRECT_INLINE.exec(word.text);
    if (!word.quoted && REDIRECT_TOKEN.test(word.text)) {
      if (i + 1 < words.length) targets.push(words[i + 1]);
      i += 1;
    } else if (inline) {
      targets.push({ text: inline[1], quoted: false, dynamic: word.dynamic });
    } else if (!word.quoted && /^(?:\d|\*)?>&\d$/.test(word.text)) {
      continue;
    } else {
      rest.push(word);
    }
  }
  return { rest, targets };
}
