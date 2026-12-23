import { expandGlob } from "./glob.mjs";
import { FOLD_CASE, foldCase, composed } from "./paths.mjs";

const WILDCARD = /[*?[]/;
const DOTFILES_ON = /dot_?glob|glob_?dots|GLOBIGNORE/i;
const MAX_PATTERN_CHARS = 1024;
const MAX_ENTRY_CHARS = 1024;
const MAX_CELLS = 200000;
const SURE = 2;
const MAYBE = 1;
const DEEP = { deep: true };
const UNCHECKED = Object.freeze({ entry: null, sure: false });

export function expandsDotfiles(command) {
  return DOTFILES_ON.test(command);
}

const NAMED_KINDS = [":", "=", "."];

function namedCloses(segment) {
  const found = new Map();
  for (const kind of NAMED_KINDS) {
    const next = new Int32Array(segment.length + 1).fill(-1);
    for (let at = segment.length - 2; at >= 0; at -= 1) {
      const here = segment[at] === kind && segment[at + 1] === "]";
      next[at] = here ? at : next[at + 1];
    }
    found.set(kind, next);
  }
  return found;
}

function bracketEnd(segment, open, closes) {
  let at = open + 1;
  if (segment[at] === "!" || segment[at] === "^") at += 1;
  if (segment[at] === "]") at += 1;
  let named = false;
  while (at < segment.length && segment[at] !== "]") {
    const next = segment[at] === "[" ? closes.get(segment[at + 1]) : undefined;
    const end = next?.[Math.min(at + 2, segment.length)] ?? -1;
    named ||= end !== -1;
    at = end === -1 ? at + 1 : end + 2;
  }
  return at < segment.length ? { end: at, named } : null;
}

function bracketTest(members) {
  const negated = members[0] === "!" || members[0] === "^";
  const listed = negated ? members.slice(1) : members;
  const member = (char) => {
    for (let at = 0; at < listed.length; at += 1) {
      if (listed[at + 1] === "-" && at + 2 < listed.length) {
        if (char >= listed[at] && char <= listed[at + 2]) return true;
        at += 2;
      } else if (char === listed[at]) return true;
    }
    return false;
  };
  return (char) => {
    const forms = FOLD_CASE ? [char, char.toUpperCase()] : [char];
    return forms.some((form) => member(form) !== negated);
  };
}

function segmentOf(text, brackets) {
  const tokens = [];
  const closes = brackets && text.includes("[") ? namedCloses(text) : null;
  let unclosed = false;
  let wild = false;
  for (let at = 0; at < text.length; at += 1) {
    const ch = text[at];
    const opens = closes !== null && !unclosed && ch === "[";
    const found = opens ? bracketEnd(text, at, closes) : null;
    unclosed ||= opens && found === null;
    if (ch === "*") tokens.push({ star: true });
    else if (ch === "?") tokens.push({});
    else if (found !== null) {
      const members = text.slice(at + 1, found.end);
      tokens.push(found.named ? {} : { test: bracketTest(members) });
      at = found.end;
    } else {
      tokens.push({ ch: foldCase(ch) });
      continue;
    }
    wild = true;
  }
  return { tokens, wild, hidden: text.startsWith(".") };
}

function sameChar(from, to) {
  if (to.ch === undefined) return true;
  if (from.ch !== undefined) return from.ch === to.ch;
  return from.test === undefined || from.test(to.ch);
}

function tokensMeet(from, to) {
  const width = to.length + 1;
  if ((from.length + 1) * width > MAX_CELLS) return true;
  const reach = new Uint8Array((from.length + 1) * width);
  reach[0] = 1;
  for (let i = 0; i <= from.length; i += 1) {
    for (let j = 0; j <= to.length; j += 1) {
      const at = i * width + j;
      if (reach[at] !== 1) continue;
      const own = from[i];
      const other = to[j];
      if (own?.star || (other?.star && own !== undefined))
        reach[at + width] = 1;
      if (other?.star || (own?.star && other !== undefined)) reach[at + 1] = 1;
      const single = own && other && !own.star && !other.star;
      if (single && sameChar(own, other)) reach[at + width + 1] = 1;
    }
  }
  return reach[reach.length - 1] === 1;
}

function isBare({ tokens }) {
  return tokens.every(({ ch, test }) => ch === undefined && !test);
}

function within(own, listed) {
  const star = listed.tokens.findIndex((token) => token.star);
  if (star === -1 || own.tokens.length < listed.tokens.length - 1) {
    return false;
  }
  const from = own.tokens.length - listed.tokens.length;
  return listed.tokens.every((token, at) => {
    if (at === star) return true;
    const mine = own.tokens[at < star ? at : from + at];
    return token.ch !== undefined && mine?.ch === token.ch;
  });
}

function segmentsMeet(own, listed, { dotfiles, floating }) {
  if (listed.hidden && !own.hidden && own.wild && !dotfiles) return 0;
  const open = own.wild && listed.wild;
  if (open && floating && isBare(own)) return 0;
  if (!tokensMeet(own.tokens, listed.tokens)) return 0;
  return open && !within(own, listed) ? MAYBE : SURE;
}

function pathsMeet(own, listed, options) {
  const { dotfiles, tick } = options;
  const width = listed.length + 1;
  if ((own.length + 1) * width > MAX_CELLS) return MAYBE;
  const reach = new Uint8Array((own.length + 1) * width);
  reach[0] = SURE;
  const step = (at, found) => {
    if (found > reach[at]) reach[at] = found;
  };
  for (let i = 0; i <= own.length; i += 1) {
    tick();
    for (let j = 0; j <= listed.length; j += 1) {
      const at = i * width + j;
      const found = reach[at];
      if (found === 0) continue;
      const mine = own[i];
      const theirs = listed[j];
      const past = at + (theirs?.jump ?? 1);
      if (theirs?.jump > 1) step(at + 1, found);
      if (theirs?.deep) {
        step(at + 1, found);
        if (mine !== undefined) step(at + width, found);
      }
      if (mine?.deep) {
        step(at + width, found);
        const taken = theirs && !theirs.deep && (dotfiles || !theirs.hidden);
        if (taken) step(past, found);
      } else if (mine !== undefined && theirs && !theirs.deep) {
        tick();
        const met = segmentsMeet(mine, theirs, options);
        step(past + width, Math.min(found, met));
      }
    }
  }
  return reach[reach.length - 1];
}

function split(path) {
  return path
    .replaceAll("\\", "/")
    .split("/")
    .filter((part) => part !== "");
}

function ownSegments(path) {
  return split(composed(path)).map((part) =>
    part === "**" ? DEEP : segmentOf(part, true),
  );
}

function fixedSegment(part) {
  return {
    tokens: [...foldCase(part)].map((ch) => ({ ch })),
    wild: false,
    hidden: part.startsWith("."),
  };
}

function partNodes(part, last) {
  if (part === "**") return last ? [segmentOf("*", false), DEEP] : [DEEP];
  const at = part.indexOf("**");
  if (at === -1) return [segmentOf(part, false)];
  const head = `${part.slice(0, at)}*`;
  const tail = `*${part.slice(at + 2)}`;
  const joined = segmentOf(`${part.slice(0, at)}${tail}`, false);
  return [
    { ...joined, jump: 4 },
    segmentOf(head, false),
    DEEP,
    segmentOf(tail, false),
  ];
}

function listedSegments({ root, glob = "", below = false }) {
  const parts = split(glob);
  const nodes = parts.flatMap((part, at) =>
    partNodes(part, at === parts.length - 1),
  );
  const segments = split(root).map(fixedSegment).concat(nodes);
  return below ? [...segments, DEEP] : segments;
}

function shapesOf(entry, tick) {
  if (entry.glob === undefined) {
    return [{ entry, segments: listedSegments(entry) }];
  }
  if (entry.glob.length > MAX_ENTRY_CHARS) return [UNCHECKED];
  return expandGlob(entry.glob).map((glob) => {
    tick();
    const spread = { ...entry, glob };
    return {
      entry: spread,
      floating: glob.startsWith("**"),
      segments: listedSegments(spread),
    };
  });
}

function literalCount(segment) {
  return segment.tokens.filter(({ ch }) => ch !== undefined).length;
}

export function spelledOut(path, listed) {
  const part = split(path).at(-1) ?? "";
  if (part.startsWith(".")) return !/^\.[*?]*$/.test(part);
  const spelled = literalCount(segmentOf(part, true));
  const name = literalCount(segmentOf(split(listed).at(-1) ?? "", false));
  return name > 0 && spelled * 2 >= name;
}

export function patternList(entries, { limitMs = Infinity } = {}) {
  const shaped = [];
  let used = 0;
  const search = (own, { dotfiles, tick, expired }) => {
    let best = null;
    for (let at = 0; at < entries.length; at += 1) {
      tick();
      if (expired()) return best ?? UNCHECKED;
      shaped[at] ??= shapesOf(entries[at], tick);
      for (const shape of shaped[at]) {
        if (expired()) return best ?? UNCHECKED;
        if (shape === UNCHECKED) {
          best ??= UNCHECKED;
          continue;
        }
        const { entry, floating, segments } = shape;
        const options = { dotfiles, floating, tick };
        const found = pathsMeet(own, segments, options);
        if (found === SURE && !floating) return { entry, sure: true };
        if (found !== 0) best ??= { entry, sure: false };
      }
    }
    return best;
  };
  return (path, { dotfiles = false, tick = () => {} } = {}) => {
    if (!WILDCARD.test(path)) return null;
    tick();
    if (path.length > MAX_PATTERN_CHARS) return UNCHECKED;
    const from = Date.now();
    const expired = () => used + Date.now() - from > limitMs;
    try {
      return search(ownSegments(path), { dotfiles, tick, expired });
    } finally {
      used += Date.now() - from;
    }
  };
}
