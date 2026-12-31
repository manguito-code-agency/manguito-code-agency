import { leafJoiner, plainLeaf } from "./drop-targets.mjs";
import { redirectTargets, withoutRedirects } from "./shell.mjs";
import { programName } from "./wrappers.mjs";

const SPLIT = /&&|\|\||[&|\r\n]/;
const REDIRECT_START = /^(?:\d*[<>]|&>)/;
const REDIRECT_PREFIX = /^\d*>*$/;
const DUPLICATED = /\d?[<>]&\d/g;
const SWITCH_WORD = /^\/[A-Za-z?]$/;
const FLAG = /^\/[A-Za-z?](?::.*)?$/;
const DYNAMIC = /[%!]/;
const UNNAMED_SOURCE = "%1";
const GLUE = new Set(["/", ",", ";", "="]);
const SOFT_GLUE = new Set([",", ";", "="]);
const SWITCH_RUNS = "ckr";
const LAUNCHERS = new Set([
  "for",
  "if",
  "call",
  "start",
  "cmd",
  "powershell",
  "pwsh",
  "mshta",
  "wscript",
  "cscript",
  "rundll32",
]);

const WHITESPACE = /\s/;
const LEADING_GLUE = /^[,;=]+/;

function word(text) {
  return { text, quoted: false, dynamic: DYNAMIC.test(text) };
}

function words(texts) {
  return texts.map(word);
}

function folderOf(text) {
  const at = Math.max(text.lastIndexOf("\\"), text.lastIndexOf("/"));
  return at === -1 ? "" : text.slice(0, at + 1);
}

function removal(paths, args) {
  const recursive = args.some((arg) => /^\/s$/i.test(arg));
  return { writes: words(paths), removes: words(paths), recursive };
}

function deleting(paths) {
  return { writes: words(paths), removes: [], recursive: false };
}

function landedIn(paths) {
  if (paths.length < 2) return [];
  const join = leafJoiner(paths.at(-1));
  return paths.slice(0, -1).flatMap((source) => {
    const leaf = plainLeaf(source);
    return leaf === null ? [] : [join(leaf)];
  });
}

function copying(paths) {
  return deleting([...paths.slice(-1), ...landedIn(paths)]);
}

function moving(paths) {
  return {
    ...deleting([...paths, ...landedIn(paths)]),
    removes: words(paths.slice(0, -1)),
    moved: true,
    over: words(paths.slice(1).slice(-1)),
    overWhen: "missing",
  };
}

function renaming(paths) {
  const [source = UNNAMED_SOURCE, name] = paths;
  const target = name === undefined ? [] : [`${folderOf(source)}${name}`];
  return {
    writes: words([source, ...target]),
    removes: words([source]),
    moved: true,
    recursive: false,
  };
}

const HANDLERS = {
  rd: removal,
  rmdir: removal,
  del: deleting,
  erase: deleting,
  copy: copying,
  move: moving,
  ren: renaming,
  rename: renaming,
};

export const CMD_COMMANDS = Object.keys(HANDLERS);

function switchRemainder(arg) {
  let at = 0;
  while (arg[at] === "/") {
    while (arg[at] === "/") at += 1;
    const letter = (arg[at] ?? "").toLowerCase();
    at += 1;
    if (letter !== "" && SWITCH_RUNS.includes(letter)) return arg.slice(at);
    while (at < arg.length && arg[at] !== "/") at += 1;
  }
  return null;
}

function quoteWord(text) {
  return WHITESPACE.test(text) ? `"${text}"` : text;
}

function quoteMsvcrt(text) {
  if (text !== "" && !/[\s"]/.test(text)) return text;
  let body = "";
  let slashes = 0;
  for (const char of text) {
    if (char === "\\") {
      slashes += 1;
      continue;
    }
    const doubled = char === '"' ? slashes * 2 + 1 : slashes;
    body += `${"\\".repeat(doubled)}${char}`;
    slashes = 0;
  }
  return `"${body}${"\\".repeat(slashes * 2)}"`;
}

const REBUILDS = [(text) => text, quoteWord, quoteMsvcrt];

export function* cmdScripts(args) {
  const seen = new Set();
  for (let at = 0; at < args.length; at += 1) {
    const glued = switchRemainder(args[at]);
    if (glued === null) continue;
    const after = args.slice(at + 1);
    for (const rebuild of REBUILDS) {
      const words = [glued, ...after.map(rebuild)];
      const script = words.filter((arg) => arg !== "").join(" ");
      if (seen.has(script)) continue;
      seen.add(script);
      yield script;
    }
  }
}

export function cmdParts(script) {
  const parts = script.split(SPLIT);
  const joined = script.replace(DUPLICATED, " ");
  if (joined !== script) parts.push(...joined.split(SPLIT));
  return parts.filter((part) => part.trim() !== "");
}

export function cmdTokens(part) {
  const tokens = [];
  let current = null;
  let verified = -1;
  let at = 0;
  while (at < part.length) {
    const char = part[at];
    if (char === '"') {
      const close = part.indexOf('"', at + 1);
      if (close === -1) {
        if (current !== null) tokens.push(current);
        current = null;
        verified = -1;
        at += 1;
      } else {
        current = (current ?? "") + part.slice(at + 1, close);
        at = close + 1;
      }
    } else if (WHITESPACE.test(char)) {
      if (current !== null) tokens.push(current);
      current = null;
      verified = -1;
      at += 1;
    } else if (char === ">" && current !== null) {
      if (current.length !== verified && !REDIRECT_PREFIX.test(current)) {
        tokens.push(current);
        current = "";
      }
      current += char;
      verified = current.length;
      at += 1;
    } else {
      current = (current ?? "") + char;
      at += 1;
    }
  }
  if (current !== null) tokens.push(current);
  return tokens;
}

function glueAt(text) {
  for (let at = 0; at < text.length; at += 1) {
    if (GLUE.has(text[at])) return at;
  }
  return -1;
}

function gluedWords(text) {
  const words = [];
  let current = "";
  const flush = () => {
    if (current !== "") words.push(current);
    current = "";
  };
  for (const char of text) {
    if (SOFT_GLUE.has(char)) {
      flush();
    } else if (
      char === "/" &&
      (current === "" || (current.length === 2 && SWITCH_WORD.test(current)))
    ) {
      flush();
      current = char;
    } else {
      current += char;
    }
  }
  flush();
  return words;
}

function builtinNamed(name) {
  return Object.hasOwn(HANDLERS, name) || LAUNCHERS.has(name);
}

function readPart(part) {
  if (part.includes("^")) return { unreadable: true, specs: [] };
  const tokens = cmdTokens(part);
  if (tokens.length === 0) return { unreadable: false, specs: [] };
  const specs = [];
  const redirects = redirectTargets(tokens);
  if (redirects.length > 0) {
    specs.push({ writes: words(redirects), removes: [], recursive: false });
  }
  const end = tokens.findIndex((token) => REDIRECT_START.test(token));
  const forms =
    end === -1 ? [tokens] : [tokens.slice(0, end), withoutRedirects(tokens)];
  const known = new Set();
  let unreadable = false;
  for (const form of forms) {
    const read = readWords(form);
    unreadable ||= read.unreadable;
    specs.push(
      ...read.specs.filter((spec) => !known.has(JSON.stringify(spec))),
    );
    for (const spec of read.specs) known.add(JSON.stringify(spec));
  }
  return { unreadable, specs };
}

function readWords([lead, ...args]) {
  const specs = [];
  if (lead === undefined) return { unreadable: false, specs };
  const first = lead.replace(/^@+/, "");
  if (first.startsWith("(") || DYNAMIC.test(first)) {
    return { unreadable: true, specs };
  }
  const cut = glueAt(first);
  const glued = cut !== -1 && builtinNamed(first.slice(0, cut).toLowerCase());
  if (cut !== -1 && !glued && [...first].some((char) => SOFT_GLUE.has(char))) {
    return { unreadable: true, specs };
  }
  const name = glued ? first.slice(0, cut).toLowerCase() : programName(first);
  if (LAUNCHERS.has(name)) return { unreadable: true, specs };
  if (Object.hasOwn(HANDLERS, name)) {
    const head = glued ? first.slice(cut).replace(LEADING_GLUE, "") : "";
    const unsplit = [...(head === "" ? [] : [head]), ...args];
    const split = [
      ...(glued ? gluedWords(first.slice(cut)) : []),
      ...args.flatMap(gluedWords),
    ];
    const seen = new Set();
    for (const given of [unsplit, split]) {
      const key = JSON.stringify(given);
      if (seen.has(key)) continue;
      seen.add(key);
      specs.push(
        HANDLERS[name](
          given.filter((arg) => !FLAG.test(arg)),
          given,
        ),
      );
    }
  }
  return { unreadable: false, specs };
}

export function readCmd(script) {
  const specs = [];
  let unreadable = false;
  for (const part of cmdParts(script)) {
    const read = readPart(part);
    unreadable ||= read.unreadable;
    specs.push(...read.specs);
  }
  return { specs, unreadable };
}
