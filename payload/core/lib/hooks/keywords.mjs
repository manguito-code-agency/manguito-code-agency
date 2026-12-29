import {
  CLOSING_WORDS,
  OPENING_WORDS,
  separatorsOf,
  splitKeywordParen,
  withSeparators,
} from "./shell.mjs";

const NAME = /^[^\s;&|<>(){}'"$`\\*?[\]=!#]+$/;
const SPACE = /\s/;
const BLOCK_STARTERS = new Set(["if", "while", "until"]);
const LOOP_STARTERS = new Set(["while", "until", "for", "select"]);
const CASE_OR_FOR = new Set(["for", "select", "case"]);
const MOVING_WORDS = new Set(["cd", "pushd", "popd", "eval", "builtin"]);
const BRACE_CLOSER_TAIL = /^[<>&\d]/;
export const UNMATCHED =
  "Guard: a shell function here has no closing brace the guard can find. Confirm it by hand.";
export const SHAPE =
  "Guard: a shell function here is written in a form the guard cannot follow. Confirm it by hand.";

function skipSpaces(text, at) {
  let index = at;
  while (index < text.length && SPACE.test(text[index])) index += 1;
  return index;
}

function wordEnd(text, at) {
  let index = at;
  while (index < text.length && !SPACE.test(text[index])) index += 1;
  return index;
}

function skipKeywords(text) {
  let at = skipSpaces(text, 0);
  for (;;) {
    const end = wordEnd(text, at);
    if (!OPENING_WORDS.has(text.slice(at, end))) return at;
    at = skipSpaces(text, end);
  }
}

export function parseDefinition(text) {
  let at = skipKeywords(text);
  let word = text.slice(at, wordEnd(text, at));
  const keyword = word === "function";
  if (keyword) {
    at = skipSpaces(text, at + word.length);
    word = text.slice(at, wordEnd(text, at));
  }
  const paren = word.indexOf("(");
  const name = paren === -1 ? word : word.slice(0, paren);
  if (!NAME.test(name) || CLOSING_WORDS.has(name)) return null;
  let next = skipSpaces(text, at + name.length);
  if (text[next] === "(") {
    next = skipSpaces(text, next + 1);
    if (text[next] !== ")") return null;
    next = skipSpaces(text, next + 1);
  } else if (!keyword) {
    return null;
  }
  const opener = text[next];
  const spaced =
    next + 1 >= text.length ||
    SPACE.test(text[next + 1]) ||
    text[next + 1] === "(";
  if ((opener === "{" && spaced) || opener === "(") {
    return { name, opener, body: text.slice(next + 1).trim(), shaky: false };
  }
  return { name, opener: null, body: "", shaky: true };
}

function closesBrace(word) {
  if (word === "}") return true;
  return word[0] === "}" && BRACE_CLOSER_TAIL.test(word.slice(1));
}

function braceDelta(text) {
  const definition = parseDefinition(text);
  if (definition !== null && definition.opener === "{") return 1;
  let delta = 0;
  let at = skipSpaces(text, 0);
  while (at < text.length) {
    const end = wordEnd(text, at);
    const word = text.slice(at, end);
    if (word === "{") {
      delta += 1;
    } else if (!OPENING_WORDS.has(word)) {
      return closesBrace(word) ? delta - 1 : delta;
    }
    at = skipSpaces(text, end);
  }
  return delta;
}

function bodyOf(parts) {
  const kept = parts.filter((part) => part.text !== "");
  return withSeparators(
    kept.map((part) => part.text),
    kept.map((part) => part.after),
  );
}

function braceBody(segments, at, definition) {
  const after = separatorsOf(segments) ?? [];
  const parts = [{ text: definition.body, after: after[at] ?? "" }];
  let depth = 1;
  for (let index = at + 1; index < segments.length; index += 1) {
    depth += braceDelta(segments[index]);
    if (depth <= 0) return { body: bodyOf(parts), last: index - 1, asks: [] };
    parts.push({ text: segments[index], after: after[index] ?? "" });
  }
  return { body: bodyOf(parts), last: segments.length - 1, asks: [UNMATCHED] };
}

function parenBody(segments, at, definition) {
  const after = separatorsOf(segments) ?? [];
  const parts = [];
  let text = definition.body;
  for (let index = at; index < segments.length; index += 1) {
    if (index > at) text = segments[index].trim();
    const closed = text.endsWith(")");
    parts.push({
      text: closed ? text.slice(0, -1).trim() : text,
      after: after[index] ?? "",
    });
    if (closed) return { body: bodyOf(parts), last: index, asks: [] };
  }
  return {
    body: bodyOf(parts),
    last: segments.length - 1,
    asks: [UNMATCHED],
  };
}

function leadOf(tokens) {
  const lead = { opens: 0, closes: 0, header: false, inside: false };
  for (const token of tokens) {
    if (CASE_OR_FOR.has(token)) {
      lead.opens += 1;
      lead.inside = token === "case";
      return { ...lead, loop: token !== "case" };
    }
    if (BLOCK_STARTERS.has(token)) {
      lead.opens += 1;
      lead.header = true;
      lead.loop = LOOP_STARTERS.has(token);
    } else if (token === "elif") {
      lead.header = true;
    } else if (!OPENING_WORDS.has(token)) {
      if (token === "fi" || token === "done" || token === "esac") {
        lead.closes += 1;
      }
      break;
    }
  }
  return { ...lead, loop: lead.loop === true };
}

function finishLoops(plan, loops, level, moves, last) {
  while (loops.length > 0 && loops.at(-1).level >= level) {
    const { start } = loops.pop();
    let moving = false;
    for (let index = start; index <= last; index += 1) {
      moving ||= moves[index];
    }
    if (moving) {
      for (let index = start; index <= last; index += 1) {
        plan.blind[index] = true;
      }
    }
  }
}

export function planStructure(segments, tokensOf, known) {
  const count = segments.length;
  const plan = {
    skip: new Array(count).fill(false),
    fork: new Array(count).fill(false),
    blind: new Array(count).fill(false),
    defs: new Map(),
    asks: [],
  };
  const names = new Set(known.keys());
  const moves = new Array(count).fill(false);
  const loops = [];
  let depth = 0;
  for (let at = 0; at < count; at += 1) {
    const definition = parseDefinition(segments[at]);
    if (definition?.shaky) plan.asks.push(SHAPE);
    if (definition !== null && !definition.shaky) {
      const found =
        definition.opener === "{"
          ? braceBody(segments, at, definition)
          : parenBody(segments, at, definition);
      plan.asks.push(...found.asks);
      for (let index = at; index <= found.last; index += 1) {
        plan.skip[index] = true;
      }
      plan.defs.set(at, {
        name: definition.name,
        body: found.body,
        subshell: definition.opener === "(",
      });
      names.add(definition.name);
      at = found.last;
      continue;
    }
    const tokens = splitKeywordParen(tokensOf(segments[at]));
    const lead = leadOf(tokens);
    plan.fork[at] = depth > 0 || lead.header || lead.inside;
    moves[at] = tokens.some(
      (token) => MOVING_WORDS.has(token) || names.has(token),
    );
    if (lead.loop) loops.push({ start: at, level: depth });
    depth = Math.max(0, depth + lead.opens - lead.closes);
    finishLoops(plan, loops, depth, moves, at);
  }
  finishLoops(plan, loops, -1, moves, count - 1);
  return plan;
}
