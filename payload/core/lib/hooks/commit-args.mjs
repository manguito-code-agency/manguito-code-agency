import { lstatSync } from "node:fs";
import { homedir as osHomedir } from "node:os";
import { resolve } from "node:path";
import {
  CLEANUP_MODES,
  cleanupMessage,
  trimTrailingNewlines,
} from "../git/commit-rules.mjs";
import { KIT_PROGRAMS } from "./kit-names.mjs";
import { normalizeMsysPath } from "./msys-paths.mjs";
import { splitPowerShell } from "./powershell.mjs";
import { readRegularFile } from "./regular-file.mjs";
import { shellName } from "./shell-flags.mjs";
import {
  Undecidable,
  joinedReadings,
  splitReadings,
  stripReadings,
  tokenizeReadings,
  trailingParens,
} from "./shell.mjs";
import { programName } from "./wrappers.mjs";

export const MAX_COMMITS = 8;
export const MAX_MESSAGE_FILE_BYTES = 64 * 1024;
const MAX_STATES = 8;
const HOW =
  "Write the message to a file, run `node .agents/core/bin/mca.mjs git check <repo> --for commit --message-file <file>`, then `git commit -F <file>`.";
const GLOBAL_VALUE_OPTIONS = new Set([
  "--namespace",
  "--super-prefix",
  "--config-env",
]);
const SHORT_FLAGS = new Set(["a", "i", "o", "n", "p", "q", "s", "v", "z"]);
const SHORT_VALUES = new Set(["m", "F", "c", "C", "t"]);
const SHORT_OPTIONAL = new Set(["u", "S"]);
const LONG_FLAGS = [
  "amend",
  "all",
  "allow-empty",
  "allow-empty-message",
  "branch",
  "dry-run",
  "include",
  "interactive",
  "long",
  "no-edit",
  "no-post-rewrite",
  "no-status",
  "no-verify",
  "no-gpg-sign",
  "null",
  "only",
  "patch",
  "pathspec-file-nul",
  "porcelain",
  "quiet",
  "reset-author",
  "short",
  "signoff",
  "no-signoff",
  "status",
  "verbose",
  "no-verbose",
  "edit",
  "verify",
];
const LONG_VALUES = [
  "author",
  "date",
  "cleanup",
  "file",
  "fixup",
  "squash",
  "message",
  "reuse-message",
  "reedit-message",
  "template",
  "trailer",
  "pathspec-from-file",
];
const LONG_OPTIONAL = ["gpg-sign", "untracked-files"];
const LONG_NAMES = [...LONG_FLAGS, ...LONG_VALUES, ...LONG_OPTIONAL];
const SHORT_TO_LONG = new Map([
  ["m", "message"],
  ["F", "file"],
  ["c", "reedit-message"],
  ["C", "reuse-message"],
  ["t", "template"],
]);
const RUNNERS = new Set([
  "cmd",
  "eval",
  "xargs",
  "pwsh",
  "powershell",
  "su",
  "runuser",
  "script",
  "watch",
  "parallel",
  "wsl",
  "iex",
  "invoke-expression",
  "start-process",
  "ssh",
]);
const POWERSHELL_CD = new Set([
  "cd",
  "chdir",
  "sl",
  "set-location",
  "pushd",
  "push-location",
]);
const WORD_SPLIT = /[\s;&|(){}'"`]+/;

function ask(text) {
  return { ask: `Commit message: ${text}` };
}

function isWordChar(ch) {
  return (
    (ch >= "a" && ch <= "z") ||
    (ch >= "A" && ch <= "Z") ||
    (ch >= "0" && ch <= "9") ||
    ch === "_" ||
    ch === "." ||
    ch === "-"
  );
}

function expandHome(text, home) {
  if (text === "~" || text.startsWith("~/")) return home + text.slice(1);
  return text;
}

function isGitName(text) {
  return programName(text) === "git";
}

export function holdsGitCommit(text) {
  const words = text.split(WORD_SPLIT).filter((word) => word !== "");
  const at = words.findIndex((word) => isGitName(word));
  if (at === -1) return false;
  return words.slice(at + 1).includes("commit");
}

function isKitCheck(texts) {
  const at = programName(texts[0] ?? "") === "node" ? 1 : 0;
  const name = (texts[at] ?? "").split(/[\\/]/).at(-1);
  return (
    KIT_PROGRAMS.has(name) &&
    texts[at + 1] === "git" &&
    texts[at + 2] === "check"
  );
}

function writable(texts) {
  if (!isKitCheck(texts)) return texts;
  return texts.filter((_, at) => texts[at - 1] !== "--message-file");
}

function exactGitCommit(texts) {
  if (isKitCheck(texts)) return false;
  const at = texts.findIndex((text) => isGitName(text));
  if (at === -1) return false;
  return texts.slice(at + 1).includes("commit");
}

function stripTabs(line) {
  let at = 0;
  while (line[at] === "\t") at += 1;
  return line.slice(at);
}

const MARK = "\u0001";
const HEREDOC_OPEN = '"$(cat <<';

function followsMessageFlag(text, at) {
  let start = at;
  while (start > 0 && text[start - 1] !== " " && text[start - 1] !== "\t") {
    start -= 1;
  }
  if (start < at) return text.slice(start, at) === "--message=";
  let end = start;
  while (end > 0 && (text[end - 1] === " " || text[end - 1] === "\t")) {
    end -= 1;
  }
  let from = end;
  while (from > 0 && text[from - 1] !== " " && text[from - 1] !== "\t") {
    from -= 1;
  }
  const word = text.slice(from, end);
  if (word === "--message") return true;
  return /^-[A-Za-z]*m$/.test(word);
}

function readHeredocAt(text, at) {
  let pos = at + HEREDOC_OPEN.length;
  const strip = text[pos] === "-";
  if (strip) pos += 1;
  let quote = "";
  if (text[pos] === "'" || text[pos] === '"' || text[pos] === "\\") {
    quote = text[pos];
    pos += 1;
  }
  const start = pos;
  while (pos < text.length && isWordChar(text[pos])) pos += 1;
  const word = text.slice(start, pos);
  if (word === "") return null;
  if (quote === "'" || quote === '"') {
    if (text[pos] !== quote) return null;
    pos += 1;
  }
  if (text[pos] !== "\n") return null;
  const lines = [];
  let cursor = pos + 1;
  for (;;) {
    if (cursor > text.length) return null;
    const newline = text.indexOf("\n", cursor);
    const lineEnd = newline === -1 ? text.length : newline;
    const line = text.slice(cursor, lineEnd);
    if ((strip ? stripTabs(line) : line) === word) {
      cursor = lineEnd;
      break;
    }
    if (newline === -1) return null;
    lines.push(strip ? stripTabs(line) : line);
    cursor = newline + 1;
  }
  let end = cursor;
  if (text[end] === "\n") end += 1;
  if (text.slice(end, end + 2) !== ')"') return null;
  const body = lines.join("\n");
  if (quote === "" && /[$`\\]/.test(body)) return null;
  return { body, end: end + 2 };
}

export function extractHeredocMessages(command) {
  const bodies = [];
  let out = "";
  let from = 0;
  let at = command.indexOf(HEREDOC_OPEN);
  while (at !== -1) {
    const read = followsMessageFlag(command, at)
      ? readHeredocAt(command, at)
      : null;
    if (read !== null) {
      out += `${command.slice(from, at)}"${MARK}${bodies.length}"`;
      bodies.push(read.body);
      from = read.end;
      at = command.indexOf(HEREDOC_OPEN, from);
    } else {
      at = command.indexOf(HEREDOC_OPEN, at + HEREDOC_OPEN.length);
    }
  }
  return { text: out + command.slice(from), bodies };
}

function resolveLong(name) {
  if (LONG_NAMES.includes(name)) return name;
  const hits = LONG_NAMES.filter((known) => known.startsWith(name));
  return hits.length === 1 ? hits[0] : null;
}

function emptyParsed() {
  return {
    messages: [],
    file: null,
    trailers: [],
    signoff: false,
    cleanup: null,
    flags: new Set(),
    fixup: false,
    reuse: false,
    dynamic: false,
  };
}

function takeValue(parsed, name, value) {
  if (value.dynamic) parsed.dynamic = true;
  const text = value.text;
  if (name === "message") parsed.messages.push(text);
  else if (name === "file") parsed.file = text;
  else if (name === "trailer") parsed.trailers.push(text);
  else if (name === "cleanup") parsed.cleanup = text;
  else if (name === "fixup" || name === "squash") parsed.fixup = true;
  else if (name === "reuse-message" || name === "reedit-message") {
    parsed.reuse = true;
  } else if (name === "template") parsed.flags.add("template");
}

function parseLong(parsed, args, at) {
  const raw = args[at].text.slice(2);
  const eq = raw.indexOf("=");
  const key = eq === -1 ? raw : raw.slice(0, eq);
  const name = resolveLong(key);
  if (name === null) return { ask: "an option the gate does not know" };
  const inline = eq === -1 ? null : { ...args[at], text: raw.slice(eq + 1) };
  if (LONG_FLAGS.includes(name)) {
    if (inline !== null) return { ask: "an option the gate does not know" };
    parsed.flags.add(name);
    return { next: at + 1 };
  }
  if (LONG_OPTIONAL.includes(name)) return { next: at + 1 };
  if (inline !== null) {
    takeValue(parsed, name, inline);
    return { next: at + 1 };
  }
  if (name === "fixup" || name === "squash") {
    takeValue(parsed, name, args[at + 1] ?? { text: "", dynamic: false });
    return { next: at + 2 };
  }
  if (at + 1 >= args.length) return { ask: "an option with no value" };
  takeValue(parsed, name, args[at + 1]);
  return { next: at + 2 };
}

function parseShort(parsed, args, at) {
  const text = args[at].text;
  for (let pos = 1; pos < text.length; pos += 1) {
    const letter = text[pos];
    if (SHORT_FLAGS.has(letter)) {
      if (letter === "s") parsed.signoff = true;
      continue;
    }
    if (letter === "e") {
      parsed.flags.add("edit");
      continue;
    }
    if (SHORT_OPTIONAL.has(letter)) return { next: at + 1 };
    if (!SHORT_VALUES.has(letter)) {
      return { ask: "an option the gate does not know" };
    }
    const name = SHORT_TO_LONG.get(letter);
    const rest = text.slice(pos + 1);
    if (rest !== "") {
      takeValue(parsed, name, { text: rest, dynamic: args[at].dynamic });
      return { next: at + 1 };
    }
    if (at + 1 >= args.length) return { ask: "an option with no value" };
    takeValue(parsed, name, args[at + 1]);
    return { next: at + 2 };
  }
  return { next: at + 1 };
}

export function parseCommitArgs(args) {
  const parsed = emptyParsed();
  let at = 0;
  while (at < args.length) {
    const text = args[at].text;
    let step;
    if (text === "--") break;
    if (text.startsWith("--")) step = parseLong(parsed, args, at);
    else if (text.startsWith("-") && text.length > 1) {
      step = parseShort(parsed, args, at);
    } else {
      at += 1;
      continue;
    }
    if (step.ask !== undefined) return step;
    at = step.next;
  }
  return parsed;
}

function joinedTrailers(trailers) {
  return trailers
    .map((entry) => {
      if (entry.includes(":")) return entry;
      const eq = entry.indexOf("=");
      if (eq === -1) return entry;
      return `${entry.slice(0, eq)}: ${entry.slice(eq + 1)}`;
    })
    .join("\n");
}

function withFooter(message, parsed) {
  const extra = [];
  if (parsed.trailers.length > 0) extra.push(joinedTrailers(parsed.trailers));
  if (parsed.signoff) extra.push("Signed-off-by: kit <kit@example.com>");
  if (extra.length === 0) return message;
  return `${trimTrailingNewlines(message)}\n\n${extra.join("\n")}\n`;
}

function messageFromValues(values, bodies) {
  const parts = [];
  for (const value of values) {
    if (value.startsWith(MARK) && /^[0-9]+$/.test(value.slice(1))) {
      parts.push(bodies[Number(value.slice(1))]);
    } else if (
      value.includes("$") ||
      value.includes("`") ||
      value.includes(MARK)
    ) {
      return ask(
        `a message value holds $ or a backtick the gate cannot read. ${HOW}`,
      );
    } else {
      parts.push(value);
    }
  }
  return { text: parts.join("\n\n") };
}

function modeOf(parsed) {
  if (parsed.cleanup === null || parsed.cleanup === "default") {
    return "whitespace";
  }
  if (CLEANUP_MODES.includes(parsed.cleanup)) return parsed.cleanup;
  return null;
}

function linkedOrMissing(path) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  return stat === undefined || stat.isSymbolicLink();
}

function messageFromFile(parsed, folder, earlier) {
  if (parsed.file === "-" || parsed.file === "") {
    return ask(`the message comes from standard input. ${HOW}`);
  }
  const abs = resolve(folder, parsed.file);
  if (earlier.some((token) => resolve(folder, token) === abs)) {
    return ask(
      `the message file is written in the same command, so it cannot be read first. ${HOW}`,
    );
  }
  const text = linkedOrMissing(abs)
    ? null
    : readRegularFile(abs, MAX_MESSAGE_FILE_BYTES);
  if (text === null) {
    return ask(
      `${parsed.file} is missing, not a plain file or over 64 KiB. ${HOW}`,
    );
  }
  return { text };
}

export function resolveMessage(parsed, { folder, comment, earlier, bodies }) {
  if (parsed.dynamic) {
    return ask(`a value is built at run time, so it cannot be read. ${HOW}`);
  }
  if (parsed.flags.has("dry-run")) return { skip: true };
  if (parsed.reuse) {
    return ask(`it reuses or re-edits an older message. ${HOW}`);
  }
  const hasMessage = parsed.messages.length > 0;
  const hasFile = parsed.file !== null;
  if (hasMessage && hasFile) return ask(`-m and -F are both given. ${HOW}`);
  if (parsed.flags.has("edit")) {
    return ask(`an editor will open after the message. ${HOW}`);
  }
  if (!hasMessage && !hasFile) {
    if (parsed.fixup || parsed.flags.has("no-edit")) return { skip: true };
    return ask(
      `no message on the command line, so an editor would open. ${HOW}`,
    );
  }
  const mode = modeOf(parsed);
  if (mode === null) {
    return ask(`--cleanup=${parsed.cleanup} cannot be applied here. ${HOW}`);
  }
  if (comment === null) {
    return ask(`core.commentChar is not a single character. ${HOW}`);
  }
  let read;
  if (hasMessage) read = messageFromValues(parsed.messages, bodies);
  else read = messageFromFile(parsed, folder, earlier);
  if (read.ask !== undefined) return read;
  const cleaned = cleanupMessage(read.text, { mode, comment });
  return { message: withFooter(cleaned, parsed) };
}

function commentChar(pairs) {
  let value = "#";
  for (const pair of pairs) {
    const eq = pair.indexOf("=");
    if (eq === -1) continue;
    if (pair.slice(0, eq).toLowerCase() !== "core.commentchar") continue;
    const next = pair.slice(eq + 1);
    value = [...next].length === 1 ? next : null;
  }
  return value;
}

function folderFrom(base, arg, home, platform) {
  if (base === null || arg.dynamic || arg.text.includes("$")) return null;
  const native = normalizeMsysPath(expandHome(arg.text, home), platform);
  return resolve(base, native);
}

function readGit(args, cwd, home, platform) {
  let folder = cwd;
  const config = [];
  let at = 0;
  while (at < args.length) {
    const text = args[at].text;
    const next = args[at + 1];
    if (text === "-C" && next !== undefined) {
      folder = folderFrom(folder, next, home, platform);
      at += 2;
    } else if (text === "-c" && next !== undefined) {
      config.push(next.text);
      at += 2;
    } else if (text === "--work-tree" && next !== undefined) {
      folder = folderFrom(cwd, next, home, platform);
      at += 2;
    } else if (text.startsWith("--work-tree=")) {
      folder = folderFrom(
        cwd,
        { text: text.slice("--work-tree=".length), dynamic: args[at].dynamic },
        home,
        platform,
      );
      at += 1;
    } else if (text === "--git-dir" || GLOBAL_VALUE_OPTIONS.has(text)) {
      at += 2;
    } else if (text.startsWith("-")) {
      at += 1;
    } else {
      break;
    }
  }
  if (args[at]?.text !== "commit") return null;
  return {
    folder,
    comment: commentChar(config),
    rest: args.slice(at + 1),
  };
}

function commitFrom(call, earlier, bodies) {
  if (call.folder === null) {
    return ask("the folder of this commit could not be resolved.");
  }
  const parsed = parseCommitArgs(call.rest);
  if (parsed.ask !== undefined) return ask(`${parsed.ask}. ${HOW}`);
  const resolved = resolveMessage(parsed, {
    folder: call.folder,
    comment: call.comment,
    earlier,
    bodies,
  });
  if (resolved.ask !== undefined) return resolved;
  if (resolved.skip === true) return { skip: true };
  return { folder: call.folder, message: resolved.message };
}

function plainArgs(tokens) {
  return tokens.map((text) => ({ text, dynamic: false }));
}

function cdTarget(tokens, cwd, home, platform) {
  const rest = tokens.slice(1).filter((token) => token !== "--");
  const arg = rest.find((token) => !token.startsWith("-"));
  if (arg === undefined) return home;
  if (arg === "-") return null;
  return folderFrom(cwd, { text: arg, dynamic: false }, home, platform);
}

function nestedAsk() {
  return ask(
    `a git commit is nested inside another command, so its message cannot be read. ${HOW}`,
  );
}

function holdsNested(tokens, nested, understood) {
  if (nested.some((line) => holdsGitCommit(line))) return true;
  if (understood) return false;
  const name = programName(tokens[0] ?? "");
  const runner = shellName(tokens[0] ?? "") !== null || RUNNERS.has(name);
  const rest = tokens.slice(1);
  if (runner && rest.some((token) => holdsGitCommit(token))) return true;
  const substituted = rest.filter(
    (token) => token.includes("(") || token.includes("`"),
  );
  if (substituted.some((token) => holdsGitCommit(token))) return true;
  const dynamicProgram = (tokens[0] ?? "").includes("$");
  if (dynamicProgram && rest.includes("commit")) return true;
  return exactGitCommit(tokens);
}

function gitCallOf(stripped, state, ctx) {
  const body = stripped.tokens;
  if (stripped.fed === true) return null;
  if (body.length === 0 || programName(body[0]) !== "git") return null;
  return readGit(
    plainArgs(body.slice(1)),
    state.unknown ? null : stripped.cwd,
    ctx.home,
    ctx.platform,
  );
}

function destinationOf(body, stripped, state, ctx) {
  const lead = programName(body[0]);
  if (lead !== "cd" && lead !== "pushd") return state;
  const target = cdTarget(body, stripped.cwd, ctx.home, ctx.platform);
  if (target === null) return { ...state, unknown: true };
  return { ...state, cwd: target };
}

function advance(moved, closes, opens) {
  const next = new Map();
  for (const { state, dest } of moved) {
    const stack = [...state.stack];
    for (let n = 0; n < opens; n += 1) stack.push(state.cwd);
    let cwd = dest.cwd;
    for (let n = 0; n < closes; n += 1) cwd = stack.pop() ?? cwd;
    const key = `${cwd}\0${dest.unknown}\0${stack.join("\0")}`;
    next.set(key, { cwd, unknown: dest.unknown, stack });
  }
  return [...next.values()];
}

function bashReading(segments, ctx) {
  const found = [];
  let states = [{ cwd: ctx.cwd, unknown: false, stack: [] }];
  const seen = [];
  for (const segment of segments) {
    ctx.tick();
    const opens = /^\(+/.exec(segment)?.[0].length ?? 0;
    const closes = trailingParens(segment);
    const lists = tokenizeReadings(segment, ctx.platform);
    const moved = [];
    for (const state of states) {
      for (const tokens of lists) {
        const reads = stripReadings(tokens, state.cwd).map((stripped) => ({
          stripped,
          call: gitCallOf(stripped, state, ctx),
        }));
        const understood = reads.some((read) => read.call !== null);
        for (const { stripped, call } of reads) {
          const body = stripped.tokens;
          if (body.length === 0) {
            moved.push({ state, dest: state });
            continue;
          }
          if (call !== null) {
            found.push(commitFrom(call, seen, ctx.bodies));
          } else if (
            programName(body[0]) !== "git" &&
            holdsNested(body, stripped.nested, understood)
          ) {
            found.push(nestedAsk());
          }
          moved.push({
            state,
            dest: destinationOf(body, stripped, state, ctx),
          });
        }
      }
    }
    states = advance(moved, closes, opens);
    if (states.length > MAX_STATES) {
      found.push(ask("this command moves between too many folders to follow."));
      states = states.slice(0, MAX_STATES);
    }
    if (states.length === 0) {
      states = [{ cwd: ctx.cwd, unknown: false, stack: [] }];
    }
    for (const tokens of lists) seen.push(...writable(tokens));
  }
  return { found, asks: [] };
}

function merge(lists) {
  const commits = [];
  const asks = [];
  const keys = new Set();
  const shapes = new Set();
  for (const list of lists) {
    const own = [];
    for (const item of [...list.found, ...list.asks]) {
      if (item.ask !== undefined) {
        asks.push(item.ask);
      } else if (item.skip !== true) {
        own.push(item.message);
        const key = `${item.folder}\0${item.message}`;
        if (!keys.has(key)) {
          keys.add(key);
          commits.push(item);
        }
      }
    }
    if (own.length > 0) shapes.add(JSON.stringify(own));
  }
  if (shapes.size > 1) {
    asks.push(
      `Commit message: this command reads as different messages depending on the shell. ${HOW}`,
    );
  }
  return { commits, asks: [...new Set(asks)] };
}

function bashCommits(raw, base) {
  if (raw.includes(MARK)) {
    return merge([
      {
        found: [ask(`this command holds a control character. ${HOW}`)],
        asks: [],
      },
    ]);
  }
  const { text: command, bodies } = extractHeredocMessages(raw);
  const ctx = { ...base, bodies };
  let readings;
  try {
    const [first, ...joined] = joinedReadings(command);
    readings = splitReadings(first);
    for (const text of joined) readings.push(...splitReadings(text));
  } catch (error) {
    if (!(error instanceof Undecidable)) throw error;
    return merge([
      { found: [ask(`this command is too tangled to read. ${HOW}`)], asks: [] },
    ]);
  }
  return merge(readings.map((segments) => bashReading(segments, ctx)));
}

function powershellReading(segments, ctx) {
  const found = [];
  let cwd = ctx.cwd;
  const seen = [];
  for (const segment of segments) {
    ctx.tick();
    const words = segment.words;
    if (words.length === 0) continue;
    const lead = programName(words[0].text);
    if (lead === "git" && words.some((word) => word.text === "--%")) {
      found.push(ask(`--% passes the rest of the line unread. ${HOW}`));
      continue;
    }
    if (lead === "git") {
      const call = readGit(words.slice(1), cwd, ctx.home, ctx.platform);
      if (call !== null) {
        found.push(commitFrom(call, seen, []));
        seen.push(...words.map((word) => word.text));
        continue;
      }
    }
    const texts = words.map((word) => word.text);
    const runner = RUNNERS.has(lead) || shellName(words[0].text) !== null;
    const nested =
      runner && texts.slice(1).some((text) => holdsGitCommit(text));
    const dynamicLead = words[0].dynamic && texts.slice(1).includes("commit");
    if (nested || dynamicLead || exactGitCommit(texts)) {
      found.push(nestedAsk());
    }
    if (POWERSHELL_CD.has(lead)) {
      const arg = words.slice(1).find((word) => !word.text.startsWith("-"));
      cwd =
        arg === undefined
          ? ctx.home
          : folderFrom(cwd, arg, ctx.home, ctx.platform);
    }
    seen.push(...writable(texts));
  }
  return { found, asks: [] };
}

function powershellCommits(command, ctx) {
  const split = splitPowerShell(command);
  if (!split.ok) {
    return merge([
      {
        found: [ask(`this PowerShell command cannot be read. ${HOW}`)],
        asks: [],
      },
    ]);
  }
  return merge([powershellReading(split.segments, ctx)]);
}

export function findCommits(
  command,
  { dialect, cwd, home = osHomedir(), platform = process.platform, tick },
) {
  const ctx = { cwd, home, platform, tick: tick ?? (() => {}) };
  const result =
    dialect === "powershell"
      ? powershellCommits(command, ctx)
      : bashCommits(command, ctx);
  if (result.commits.length > MAX_COMMITS) {
    return {
      commits: [],
      asks: [ask(`more than ${MAX_COMMITS} commits in one call. ${HOW}`).ask],
    };
  }
  return result;
}
