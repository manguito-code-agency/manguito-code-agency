const cache = new Map();
const MAX_ALTERNATIVES = 256;

function parseGroup(glob, start, inGroup) {
  const done = [];
  let alternative = [""];
  let i = start;
  const append = (parts) => {
    alternative = alternative.flatMap((head) =>
      parts.map((part) => head + part),
    );
    if (alternative.length > MAX_ALTERNATIVES) throw new RangeError("braces");
  };
  while (i < glob.length) {
    const ch = glob[i];
    if (ch === "{") {
      const inner = parseGroup(glob, i + 1, true);
      append(inner.options);
      i = inner.next;
    } else if (inGroup && ch === ",") {
      done.push(...alternative);
      alternative = [""];
      i += 1;
    } else if (inGroup && ch === "}") {
      i += 1;
      break;
    } else {
      append([ch]);
      i += 1;
    }
  }
  return { options: [...done, ...alternative], next: i };
}

export function expandGlob(glob) {
  try {
    return parseGroup(glob, 0, false).options;
  } catch (error) {
    if (error instanceof RangeError) return [];
    throw error;
  }
}

function tokenize(pattern) {
  const tokens = [];
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (ch === "*" && pattern[i + 1] === "*") {
      const slash = pattern[i + 2] === "/";
      i += slash ? 2 : 1;
      const kind = slash ? "dirs" : "deep";
      if (tokens.at(-1)?.kind !== kind) tokens.push({ kind });
    } else if (ch === "*") {
      tokens.push({ kind: "star" });
    } else if (ch === "?") {
      tokens.push({ kind: "one" });
    } else {
      tokens.push({ kind: "char", ch });
    }
  }
  return tokens;
}

function advance(token, reach, text) {
  const size = text.length;
  const next = new Uint8Array(size + 1);
  let seen = false;
  for (let p = 0; p <= size; p += 1) {
    const here = reach[p] === 1;
    if (token.kind === "char") {
      if (p > 0 && reach[p - 1] === 1 && text[p - 1] === token.ch) next[p] = 1;
    } else if (token.kind === "one") {
      if (p > 0 && reach[p - 1] === 1 && text[p - 1] !== "/") next[p] = 1;
    } else if (token.kind === "star") {
      if (here || (p > 0 && next[p - 1] === 1 && text[p - 1] !== "/")) {
        next[p] = 1;
      }
    } else if (token.kind === "deep") {
      if (here || (p > 0 && next[p - 1] === 1)) next[p] = 1;
    } else if (here || (p > 0 && seen && text[p - 1] === "/")) {
      next[p] = 1;
    }
    seen ||= here;
  }
  return next;
}

function matchTokens(tokens, text) {
  let reach = new Uint8Array(text.length + 1);
  reach[0] = 1;
  for (const token of tokens) reach = advance(token, reach, text);
  return reach[text.length] === 1;
}

export function compileGlob(glob) {
  const cached = cache.get(glob);
  if (cached) return cached;
  const alternatives = expandGlob(glob).map(tokenize);
  const matcher = {
    test: (text) => alternatives.some((tokens) => matchTokens(tokens, text)),
  };
  cache.set(glob, matcher);
  return matcher;
}

export function matchesAny(globs, path) {
  if (!Array.isArray(globs)) return false;
  return globs.some(
    (glob) => typeof glob === "string" && compileGlob(glob).test(path),
  );
}
