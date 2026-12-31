import { spawnSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { basename, dirname, join, posix, resolve } from "node:path";
import {
  cloneDrops,
  downloadTargets,
  dropTargets,
  readFind,
} from "./drop-targets.mjs";
import { fedShellAsk } from "./fed-shell.mjs";
import { cmdScripts } from "./guard-cmd.mjs";
import {
  ENCODED,
  ENCODED_FLAG,
  SCRIPT_FILE,
  createPowerShellChecker,
  scriptStart,
} from "./guard-powershell.mjs";
import {
  FLOOR_SHELLS,
  commandOperands,
  hasFunctions,
  inlineCommands,
  shellName,
} from "./shell-flags.mjs";
import { readRegularFile } from "./regular-file.mjs";
import {
  DEST_WRITERS,
  PATH_WRITERS,
  editsInPlace,
  programName,
} from "./wrappers.mjs";
import { normalizeMsysPath, slashedDrivePath } from "./msys-paths.mjs";
import {
  MAX_PATH_CHARS,
  NeedsConfirm,
  canonicalPath,
  createRealResolver,
  composed,
  isInside,
  oversizedPaths,
  wildcardBase,
} from "./paths.mjs";
import {
  MAX_COMMAND_LENGTH,
  UnreadableBody,
  extractHeredocs,
  withoutDataBodies,
  PLAIN_VALUES,
} from "./heredoc.mjs";
import {
  LEAVES,
  MAX_STATES,
  departure,
  forkReason,
  keepStates,
  mergeStates,
  partitionStates,
  shadowedLeaves,
  skippable,
  startsList,
  unwound,
} from "./folder-fork.mjs";
import { KIT_CLI_NAMES, namesKitItem } from "./kit-names.mjs";
import { createRiskScan } from "./unread-risk.mjs";
import { variableReadings } from "./variables.mjs";
import { createWideValues } from "./wide-values.mjs";
import { SHAPE, UNMATCHED, planStructure } from "./keywords.mjs";
import { readSubstitutions } from "./substitutions.mjs";
import { unbrace } from "./brace-expansion.mjs";
import { expandsDotfiles, patternList, spelledOut } from "./shell-patterns.mjs";
import {
  KEYWORD_SHAPE,
  Undecidable,
  joinedReadings,
  redirectTargets,
  separatorsOf,
  splitPlain,
  splitReadings,
  stripReadings,
  tokenizeFloor,
  tokenizeReadings,
  uncommentedReadings,
  trailingParens,
  withoutRedirects,
} from "./shell.mjs";

const DROP = /\bdrop\s+(?:database|schema)\b/i;
const POWERSHELLS = new Set(["powershell", "pwsh"]);
const REMOVE_ONLY = new Set(["rm", "rmdir", "unlink"]);
const GIT_VALUE_FLAGS = new Set([
  "-c",
  "--namespace",
  "--super-prefix",
  "--config-env",
]);
const INIT_VALUE_FLAGS = new Set([
  "-b",
  "--initial-branch",
  "--template",
  "--separate-git-dir",
  "--shared",
  "--object-format",
  "--ref-format",
]);
const KIT_CLI_TAIL = "/.agents/core/bin/mca.mjs";
const KIT_CLI_TAILS = [KIT_CLI_TAIL, "/.agents/core/bin/agency.mjs"];
const VIEWER_TAIL = "/.agents/plugins/frame-trace/bin/frame-trace.mjs";
const VIEWER_ASK =
  "Guard: this runs a frame-trace that is not the workspace's own plugin copy. Confirm it by hand.";
const KIT_CLI_PARTS_LIST = KIT_CLI_TAILS.map((tail) =>
  tail.slice(1).split("/"),
);
const UPWARD_PARTS = new Set(["", ".", ".."]);
const KIT_CLI_ASK =
  "Guard: this runs a kit CLI (mca.mjs) that is not the workspace's own kit copy. Confirm it by hand.";
const MAX_DEPTH = 3;
const SUBSTITUTION_STAGE = 1;
const FIND_STAGE = 2;
const TOO_DEEP =
  "Guard: shells nested this deeply cannot be checked safely. Confirm it by hand.";
const MAX_RAW_COMMAND_LENGTH = 262144;
const MAX_SEGMENTS = 2000;
const MAX_TOKENS = 2000;
const MAX_POWERSHELL_PARTS = 500;
const DEADLINE_MS = 1500;
const MIXED_LINE_ENDS = /\r(?!\n)|(?<!\r)\n/;
const PATH_TOO_LONG =
  "Guard: a path in this command is too long to check safely. Confirm it by hand.";
const FOLDERS_FORKED =
  "Guard: this command moves between folders in more ways than the guard can follow. Confirm it by hand.";
const MAX_CALLS = 3;
const SHADOWED_MOVE =
  "Guard: a shell function here is named like a folder command (cd, pushd, popd), so the guard cannot follow where the folder goes. Confirm it by hand.";
const SHADOWED_LEAVE =
  "Guard: a shell function here is named like a command that ends the shell (exit, return), so the guard cannot tell where the line stops. Confirm it by hand.";
const POSITIONAL = /\$(?:\{([0-9@*])\}|([0-9@*]))/g;
const UNFOLLOWED_POSITIONAL = /\$\{[0-9@*][^}]/;
const WHOLE_LIST = new Set(["$@", "$*", "${@}", "${*}"]);
const JOINED_LIST = new Set(["$*", "${*}"]);
const CDPATH_FREE = /^(?:[/\\]|[A-Za-z]:|\.{1,2}(?:[/\\]|$))/;
const LOST_FOLDER =
  "Guard: this command changes a kit file or folder by a relative path, and the guard cannot tell which folder it runs in. Confirm it by hand.";
const MISREAD_TEXT = new Set([
  FOLDERS_FORKED,
  KEYWORD_SHAPE,
  LOST_FOLDER,
  SHAPE,
  UNMATCHED,
]);
const TOO_COMPLEX =
  "too long or too complex to check safely. Confirm it by hand or split it up.";
const REARRANGED_ARGUMENTS =
  "Guard: a shell function here shifts or reshapes its arguments before running them, so the guard cannot tell what it runs. Confirm it by hand.";
const UNFINISHED =
  "Guard: the wildcards, brace lists or variables in this command are too much to check. Confirm it by hand.";
const UNREAD = new Set([`Guard: this command is ${TOO_COMPLEX}`, UNFINISHED]);
const PATTERN_MS = 400;
const EXTENDED_LIMIT = 2.6;
const PATTERNED = /[*?[{`$]/;
const BACKSLASHED_HOME = /^[A-Za-z]:\\/;
const DRIVE_HOME_VALUES = Object.freeze({
  ...PLAIN_VALUES,
  path: slashedDrivePath,
});
const WILD_INIT =
  "Guard: git init on a wildcard can turn a protected folder into a repository.";
const unnamedDrop = (folder) =>
  `Guard: this writes files the guard cannot name into a kit folder (${folder}). Confirm it by hand.`;
const UNREADABLE_HEREDOC =
  "Guard: a heredoc runs a command from its text ($( ), backticks or $[ ]) that the guard cannot read. Confirm it by hand, or quote the heredoc word (<<'EOF') if the text should stay as written.";
const FIND_NARROW =
  "Add a test such as -name so find only matches the files you mean.";
const TOO_MANY_FOUND =
  "Guard: this find command has too many start folders and actions to check. Confirm it by hand.";
const MAX_FIND_PAIRS = 200;
const FILE_REMOVERS = new Set(["rm"]);
const LINK_REMOVERS = new Set(["rm", "unlink"]);
const FOUND_INSIDE = ["settings.json", "kit.json"];
const ALWAYS_FOLDER = /^(?:\.{1,2}|~|\$HOME|\$\{HOME\})$|\/$/;
const MAX_FILLED_CHARS = MAX_COMMAND_LENGTH * 4;
const TOO_MUCH_EXPANSION =
  "Guard: this command's variables expand into more text than the guard can check. Confirm it by hand.";
const FLOOR_PHASES = { main: 1, plain: 2 };
const FULL_PHASES = { main: 2.2, plain: 2.4 };
const KEYWORD_PHASES = { main: 2.4, plain: 2.6 };

class TooComplex extends Error {}
class PatternsSpent extends Error {}

const POSIX_HOME = /^(?:~|\$HOME|\$\{HOME\})(?=\/|$)/;
const WINDOWS_HOME =
  /^(?:~|\$HOME|\$\{HOME\}|\$USERPROFILE|\$\{USERPROFILE\})(?=[\\/]|$)/;

function expandHome(token, home) {
  const names = /^[A-Za-z]:/.test(home) ? WINDOWS_HOME : POSIX_HOME;
  return token.replace(names, home);
}

function stripGlobTail(token) {
  const stripped = token.replace(/\/\.?\*$/, "");
  if (stripped !== token) return stripped === "" ? "/" : stripped;
  return /^\.?\*$/.test(token) ? "." : token;
}

function pathArguments(args) {
  const paths = [];
  let afterDashes = false;
  for (const arg of args) {
    if (arg === "--" && !afterDashes) afterDashes = true;
    else if (afterDashes || !arg.startsWith("-")) paths.push(arg);
  }
  return paths;
}

function foundPaths(start, onlyInside) {
  const folder = start.replace(/\/+$/, "");
  const inside = FOUND_INSIDE.map((name) => `${folder}/${name}`);
  return onlyInside && ALWAYS_FOLDER.test(start) ? inside : [start, ...inside];
}

function fillFound(words, path) {
  return words.map((word) => word.split("{}").join(path));
}

function filledSize(words, path) {
  return words.reduce(
    (size, word) =>
      size + word.length + (word.split("{}").length - 1) * path.length,
    0,
  );
}

function tooManyFound(starts, actions) {
  if (starts.length * actions.length > MAX_FIND_PAIRS) return true;
  let size = 0;
  for (const { words } of actions) {
    for (const start of starts) size += filledSize(words ?? [], start);
  }
  return size > MAX_FILLED_CHARS;
}

function currentBranch(dir) {
  let current = resolve(dir);
  for (;;) {
    const dotGit = join(current, ".git");
    if (existsSync(dotGit)) {
      try {
        let gitDir = dotGit;
        if (statSync(dotGit).isFile()) {
          const pointer = /^gitdir:\s*(.+)$/m.exec(
            readRegularFile(dotGit) ?? "",
          );
          if (!pointer) return null;
          gitDir = resolve(current, pointer[1].trim());
        }
        const head = /^ref:\s*refs\/heads\/(.+)$/m.exec(
          readRegularFile(join(gitDir, "HEAD")) ?? "",
        );
        return head ? head[1].trim() : null;
      } catch {
        return null;
      }
    }
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

function repositoryOf(dir) {
  let current = resolve(dir);
  for (;;) {
    if (
      existsSync(join(current, ".git")) ||
      existsSync(join(current, "HEAD"))
    ) {
      return current;
    }
    const parent = dirname(current);
    if (parent === current) return current;
    current = parent;
  }
}

function headBranch(cwd, deadline) {
  const run = spawnSync("git", ["-C", cwd, "symbolic-ref", "--short", "HEAD"], {
    encoding: "utf8",
    timeout: Math.max(1, Math.min(1000, deadline - Date.now())),
    stdio: ["ignore", "pipe", "ignore"],
    windowsHide: true,
  });
  if (run.error || run.signal) return { settled: false, name: null };
  const name = run.status === 0 ? run.stdout.trim() : "";
  return { settled: true, name: name === "" ? null : name };
}

function branchName(ref) {
  return ref.replace(/^refs\//, "").replace(/^heads\//, "");
}

function pushConfigRefs(setting) {
  const match = /^(remote\.[^=]*\.push|push\.[^=]*)=(.*)$/is.exec(setting);
  if (match === null || match[2] === "") return [];
  return match[1].toLowerCase().startsWith("push.") && !match[2].startsWith("+")
    ? []
    : [match[2]];
}

const DIR_MOVES = new Set(["cd", "pushd", "popd"]);
const STACK_MOVES = new Set(["pushd", "popd"]);
const MAX_DIRS = 16;
const PREVIOUS_FOLDER = new Set(["-", "$OLDPWD", "${OLDPWD}"]);
const NEGATED = /^[(\s]*!(?:[\s(]|$)/;
const OLDPWD_READS = /\$\{OLDPWD\}|\$OLDPWD/g;
const VARIABLE_SETTERS = new Set([
  "export",
  "declare",
  "typeset",
  "readonly",
  "local",
  "read",
  "printf",
  "unset",
  "eval",
  "mapfile",
  "readarray",
  "getopts",
  "let",
  "env",
]);

function unresolvedFolder(token) {
  return /^~|[$`*?[]/.test(token);
}

function mayResetPreviousFolder(segment) {
  if (segment.replaceAll(OLDPWD_READS, "").includes("OLDPWD")) return true;
  return tokenizeFloor(segment)[0].some((token) => VARIABLE_SETTERS.has(token));
}

function movedState(lead, args, state, native, options) {
  const { cdpath, tracked, previous } = options;
  const here = tracked && state.known ? state.cwd : null;
  const unknown = {
    cwd: state.cwd,
    known: false,
    dirs: state.dirs,
    old: null,
  };
  const operands = withoutRedirects(args).filter((token) => token !== "--");
  if (lead === "popd") {
    if (operands.length > 0 || state.dirs.length === 0) return unknown;
    return {
      cwd: state.dirs[state.dirs.length - 1],
      known: state.known,
      dirs: state.dirs.slice(0, -1),
      old: here,
    };
  }
  const target =
    lead === "cd"
      ? operands.find((token) => !token.startsWith("-") || token === "-")
      : operands[0];
  const odd = lead === "pushd" && /^[-+]/.test(target ?? "-");
  if (target === undefined || odd) return unknown;
  const dirs = lead === "pushd" ? [...state.dirs, state.cwd] : state.dirs;
  if (lead === "cd" && PREVIOUS_FOLDER.has(target)) {
    if (!tracked || !previous || state.old == null) return unknown;
    return { cwd: state.old, known: true, dirs, old: here };
  }
  if (target === "-") return unknown;
  const searched = cdpath && !CDPATH_FREE.test(native(target));
  if (dirs.length > MAX_DIRS || searched || unresolvedFolder(native(target))) {
    return { cwd: state.cwd, known: false, dirs, old: null };
  }
  return {
    cwd: resolve(state.cwd, native(target)),
    known: state.known,
    dirs,
    old: here,
  };
}

const ANCHORED = /^(?:[/~]|[a-z]:|\$home|\$\{home\})/;

function endsWithParts(parts, tail) {
  if (parts.length < tail.length) return false;
  const offset = parts.length - tail.length;
  return tail.every((part, index) => parts[offset + index] === part);
}

function couldBeKitCli(normal) {
  const parts = normal.split("/");
  while (parts.length > 1 && UPWARD_PARTS.has(parts[0])) parts.shift();
  return KIT_CLI_PARTS_LIST.some((kitParts) => {
    if (parts.length <= kitParts.length) return endsWithParts(kitParts, parts);
    return endsWithParts(parts, kitParts);
  });
}

function folderOf(state) {
  return {
    cwd: state.cwd,
    known: state.known,
    dirs: state.dirs,
    old: state.old ?? null,
    phantom: state.phantom === true,
    forkedBy: state.forkedBy,
  };
}

function stateKey(state) {
  return [
    state.cwd,
    state.known,
    state.dirs.join("\u0001"),
    state.stack.join("\u0000"),
    state.status ?? null,
    state.parked === true,
  ].join("\u0000");
}

function folderKey(folder) {
  return [folder.cwd, folder.known, folder.dirs.join("\u0001")].join("\u0000");
}

function withHere(destinations, state) {
  const here = folderOf(state);
  const key = folderKey(here);
  if (destinations.some((folder) => folderKey(folder) === key)) {
    return destinations;
  }
  return [here, ...destinations];
}

function cdDestinations(stripped, state, native, options) {
  const { forkRedirected, tracked, cdpath, after, previous, negated, before } =
    options;
  const here = folderOf(state);
  if (stripped.moves) return [{ ...here, known: false, old: null }];
  const lead = stripped.tokens[0];
  const follows = tracked ? DIR_MOVES.has(lead) : lead === "cd";
  if (!follows) return [here];
  const moved = movedState(lead, stripped.tokens.slice(1), state, native, {
    cdpath: tracked && cdpath,
    tracked,
    previous,
  });
  if (STACK_MOVES.has(lead)) {
    return stripped.redirected && !forkRedirected
      ? [here]
      : withHere([moved], state);
  }
  if (!stripped.redirected) {
    if (after === undefined) return [moved];
    const conditional = !negated && (after === "&&" || after === "||");
    const skipped = conditional && skippable(before, state);
    const stayed = skipped
      ? { ...here, status: null }
      : {
          ...here,
          status: conditional ? "failed" : null,
          phantom: true,
          failed: true,
          forkedBy: stripped.tokens.join(" ").slice(0, 80),
        };
    return [{ ...moved, status: conditional ? "ok" : null }, stayed];
  }
  return forkRedirected ? [here, moved] : [here];
}

function unconditional(destination) {
  if (destination.failed !== true) return destination;
  return {
    cwd: destination.cwd,
    known: destination.known,
    dirs: destination.dirs,
    old: destination.old,
  };
}

function substituteArguments(tokens, args, joined = false) {
  const out = [];
  for (const token of tokens) {
    if (joined && JOINED_LIST.has(token)) {
      out.push(args.join(" "));
      continue;
    }
    if (WHOLE_LIST.has(token)) {
      out.push(...args);
      continue;
    }
    const replaced = token.replace(POSITIONAL, (_, braced, bare) => {
      const key = braced ?? bare;
      if (key === "@" || key === "*") return args.join(" ");
      return args[Number(key) - 1] ?? "";
    });
    if (replaced !== "" || token === "") out.push(replaced);
  }
  return out;
}

function touchesArguments(tokens) {
  return tokens.some((token) => /\$(?:[0-9@*]|\{[0-9@*])/.test(token));
}

function withArguments(lists, args) {
  const found = new Map(
    lists.map((tokens) => [JSON.stringify(tokens), tokens]),
  );
  for (const tokens of lists) {
    for (const joined of [false, true]) {
      const replaced = substituteArguments(tokens, args, joined);
      found.set(JSON.stringify(replaced), replaced);
    }
  }
  return [...found.values()];
}

function rearrangesArguments(lists, scope) {
  if (lists.some((tokens) => tokens.includes("shift"))) scope.shifted = true;
  return lists.some(
    (tokens) =>
      tokens.some((token) => UNFOLLOWED_POSITIONAL.test(token)) ||
      (scope.shifted === true && touchesArguments(tokens)),
  );
}

const KEEPS_CONTENTS = new Set(["chmod", "chown", "chgrp", "touch"]);

export function createShellChecker(
  ctx,
  readOnlyReason,
  kitFolderReason,
  {
    deadlineMs = DEADLINE_MS,
    platform = process.platform,
    readHead = headBranch,
    patterns = null,
  } = {},
) {
  const config = ctx.config;
  const heard = { question: null, muted: false };

  function noted(verdict) {
    const real = verdict?.action === "ask" && !UNREAD.has(verdict.message);
    if (real && !heard.muted) heard.question ??= verdict;
    return verdict;
  }

  function result(action, message) {
    return noted({ action, message });
  }

  function uncheckable(reason) {
    return result("ask", `Guard: this command is ${reason}`);
  }

  function askOnConfirm(run) {
    try {
      return run();
    } catch (error) {
      if (error instanceof NeedsConfirm) return result("ask", error.message);
      throw error;
    }
  }

  function blocking(reason) {
    return reason ? result("block", reason) : null;
  }

  function onlyBlock(run) {
    const verdict = askOnConfirm(run);
    return verdict?.action === "block" ? verdict : null;
  }

  function strictest(items, check) {
    let asked = null;
    for (const item of items) {
      const verdict = askOnConfirm(() => check(item));
      if (verdict?.action === "block") return verdict;
      asked ??= verdict;
    }
    return asked;
  }

  const realNearest = createRealResolver();
  let limits = null;
  let plainSplit = false;
  let floor = false;
  let keywords = false;
  let heads = new Map();
  let disabledLeaves = new Set();
  let inPhantom = false;
  let dotfiles = false;
  let extended = false;
  let driveHome = false;
  let spent = 0;
  let unfinished = false;
  let cap = Infinity;
  let functionless = false;
  let stage = 0;
  let pending = new Set();
  let outOfTime = false;
  const holdsRisk = createRiskScan(ctx);

  function postponed(level) {
    if (level <= stage) return false;
    pending.add(level);
    return true;
  }

  function withPhantom(flag, run) {
    const outer = inPhantom;
    inPhantom = flag;
    try {
      return run();
    } finally {
      inPhantom = outer;
    }
  }

  function cachedHead(cwd) {
    if (!existsSync(cwd)) return null;
    const key = repositoryOf(cwd);
    if (heads.has(key)) return heads.get(key);
    const { settled, name } = readHead(cwd, limits.deadline);
    if (settled) heads.set(key, name);
    return name;
  }

  function tick() {
    if (Date.now() <= limits.deadline) return;
    outOfTime = true;
    throw new TooComplex();
  }

  function native(token) {
    return normalizeMsysPath(expandHome(token, ctx.homedir), platform);
  }

  function moveTo(cwd, token) {
    return resolve(cwd, native(token));
  }

  function absolute(cwd, token) {
    tick();
    if (token.length > MAX_PATH_CHARS) throw new NeedsConfirm(PATH_TOO_LONG);
    const abs = canonicalPath(resolve(cwd, native(token)), platform, {
      brackets: extended,
    });
    if (oversizedPaths([abs])) throw new NeedsConfirm(PATH_TOO_LONG);
    return abs;
  }

  const protectedBranches = config.protectedBranches ?? ["main", "master"];
  const noGitInit = (ctx.roots ?? [ctx.workspace]).flatMap((root) =>
    (config.noGitInit ?? []).map((entry) => realNearest(resolve(root, entry))),
  );

  function protectedDirs() {
    limits.dirs ??= ["/", ctx.homedir, ctx.workspace, ...ctx.repoDirs()].map(
      (dir) => realNearest(dir),
    );
    return limits.dirs;
  }

  function patterned(run, fallback = null) {
    if (!extended) return null;
    const from = Date.now();
    const meter = () => {
      if (spent + Date.now() - from >= PATTERN_MS) throw new PatternsSpent();
    };
    try {
      meter();
      return run(meter);
    } catch (error) {
      if (!(error instanceof PatternsSpent)) throw error;
      unfinished = true;
      outOfTime = true;
      return fallback;
    } finally {
      spent += Date.now() - from;
    }
  }

  function wildFile(abs, options = { dotfiles }) {
    return noted(
      patterned((meter) => patterns?.file(abs, { ...options, tick: meter })),
    );
  }

  function wildFolder(abs) {
    return noted(
      patterned((meter) => patterns?.folder(abs, { dotfiles, tick: meter })),
    );
  }

  function writeVerdict(cwd, path, keeps = false) {
    const abs = absolute(cwd, path);
    const wild = () => wildFile(abs, { dotfiles, keeps });
    return blocking(readOnlyReason(abs, { keeps })) ?? wild() ?? null;
  }

  function carried(path, found) {
    if (found === null || spelledOut(path, found.name)) return found;
    return found.launcher ? null : result("ask", found.message);
  }

  function kitFolder(abs, options) {
    return (
      kitFolderReason(abs, { ancestors: false, ...options }) ??
      wildFolder(abs)?.message
    );
  }

  function opened(readings) {
    const found = new Set(readings);
    for (const text of readings) {
      const spread = unbrace(text, tick);
      unfinished ||= spread.failed;
      found.add(spread.text);
    }
    return [...found].slice(readings.length);
  }

  function removalDenied(token, cwd) {
    const base = stripGlobTail(expandHome(token, ctx.homedir));
    const target = realNearest(absolute(cwd, base));
    const hit = protectedDirs().find((dir) => isInside(dir, target));
    return hit !== undefined;
  }

  function checkRemove(args, cwd) {
    const recursive = args.some(
      (arg) => /^-[a-zA-Z]*[rR]/.test(arg) || arg === "--recursive",
    );
    if (!recursive) return null;
    return strictest(pathArguments(args), (token) =>
      removalDenied(token, cwd)
        ? result(
            "block",
            `Guard: recursive delete of ${token} would remove the workspace, a repository root, the home folder or a parent of them.`,
          )
        : null,
    );
  }

  function checkPush(args, cwd, configRefs = []) {
    const positional = args.filter((arg) => !arg.startsWith("-"));
    const refs = [...positional.slice(1), ...configRefs];
    const force =
      refs.some((ref) => ref.startsWith("+")) ||
      args.some(
        (arg) =>
          arg === "--force" ||
          arg.startsWith("--force-with-lease") ||
          /^-[a-zA-Z]*f[a-zA-Z]*$/.test(arg),
      );
    const deleting =
      args.some((arg) => arg === "--delete" || arg === "-d") ||
      refs.some((ref) => ref.replace(/^\+/, "").startsWith(":"));
    if (!force && !deleting) return null;
    const wide = args.includes("--all") || args.includes("--mirror");
    const targets = refs.map((ref) =>
      branchName(ref.replace(/^\+/, "").split(":").pop()),
    );
    const aliased = targets.some((name) => name === "HEAD" || name === "@");
    const head = aliased ? cachedHead(cwd) : null;
    if (aliased && head === null) {
      return result(
        "ask",
        "Guard: a force push or delete of HEAD could not be resolved to a branch. Confirm it by hand.",
      );
    }
    const branch = refs.length === 0 ? currentBranch(cwd) : null;
    const hits = [
      ...targets.filter((name) => name !== "HEAD" && name !== "@"),
      head,
      branch,
    ].filter((name) => name && protectedBranches.includes(name));
    if (hits.length === 0 && !wide) return null;
    return result(
      "block",
      `Guard: force push or delete of a protected branch (${protectedBranches.join(", ")}) is blocked.`,
    );
  }

  function wildInit(target) {
    if (noGitInit.length === 0) return null;
    const found = patterned((meter) => {
      const listed = patternList(noGitInit.map((root) => ({ root })));
      return listed(target, { dotfiles, tick: meter });
    });
    return found ? result("block", WILD_INIT) : null;
  }

  function initTarget(args, cwd) {
    let afterDashes = false;
    for (let i = 0; i < args.length; i += 1) {
      const arg = args[i];
      if (!afterDashes && arg === "--") afterDashes = true;
      else if (!afterDashes && INIT_VALUE_FLAGS.has(arg)) i += 1;
      else if (afterDashes || !arg.startsWith("-"))
        return resolve(cwd, native(arg));
    }
    return cwd;
  }

  function checkGit(tokens, startCwd) {
    let cwd = startCwd;
    let i = 1;
    const configRefs = [];
    while (i < tokens.length) {
      const token = tokens[i];
      if (token === "-c" && i + 1 < tokens.length) {
        configRefs.push(...pushConfigRefs(tokens[i + 1]));
        i += 2;
      } else if (token === "-C" && i + 1 < tokens.length) {
        cwd = resolve(cwd, native(tokens[i + 1]));
        i += 2;
      } else if (
        GIT_VALUE_FLAGS.has(token) ||
        token === "--git-dir" ||
        token === "--work-tree"
      ) {
        i += 2;
      } else if (token.startsWith("-")) {
        i += 1;
      } else {
        break;
      }
    }
    const sub = tokens[i];
    const args = tokens.slice(i + 1);
    if (sub === "push") return checkPush(args, cwd, configRefs);
    if (sub === "clone") {
      const drops = cloneDrops(args);
      return drops === null ? null : checkDrops(drops, cwd);
    }
    if (sub === "reset" && args.includes("--hard")) {
      return result(
        "ask",
        "Guard: git reset --hard discards uncommitted work.",
      );
    }
    if (sub === "clean") {
      const force = args.some(
        (arg) => arg === "--force" || /^-[a-zA-Z]*f/.test(arg),
      );
      const wide = args.some((arg) => /^-[a-zA-Z]*[dx]/.test(arg));
      return force && wide
        ? result("ask", "Guard: git clean -fd removes untracked files.")
        : null;
    }
    if (sub === "init") {
      const target = realNearest(initTarget(args, cwd));
      return noGitInit.some((root) => composed(root) === composed(target))
        ? result(
            "block",
            "Guard: git init here would turn a protected folder into a repository.",
          )
        : wildInit(target);
    }
    return null;
  }

  function kitFolderSources(name, args) {
    if (REMOVE_ONLY.has(name)) return pathArguments(args);
    if (name === "mv") return pathArguments(args).slice(0, -1);
    return [];
  }

  function checkUnnamed(folders, cwd) {
    return strictest(folders, (folder) => {
      const inside = kitFolder(absolute(cwd, folder), { contents: true });
      return inside ? result("ask", unnamedDrop(folder)) : null;
    });
  }

  function checkReplaced(folders, cwd) {
    return strictest(folders, ({ path, forced }) => {
      const reason = kitFolderReason(absolute(cwd, path), {
        over: forced ? "always" : "missing",
      });
      return reason ? result("ask", reason) : null;
    });
  }

  function checkDrops(drops, cwd) {
    const written = strictest(drops.writes, (path) => writeVerdict(cwd, path));
    if (written?.action === "block") return written;
    return (
      written ??
      checkUnnamed(drops.unnamed, cwd) ??
      checkReplaced(drops.over ?? [], cwd)
    );
  }

  function checkSource(name, source, cwd) {
    const folder = wildcardBase(source);
    const contents = name === "mv" && folder === source;
    const base = blocking(kitFolderReason(absolute(cwd, folder), { contents }));
    return base ?? wildFolder(absolute(cwd, source)) ?? null;
  }

  function checkWrites(name, args, targets, cwd, known) {
    const sources = strictest(kitFolderSources(name, args), (source) =>
      checkSource(name, source, cwd),
    );
    if (sources?.action === "block") return sources;
    const drops = dropTargets(name, args);
    const paths = [...targets, ...(drops?.writes ?? [])];
    const kept = KEEPS_CONTENTS.has(name) ? pathArguments(args) : [];
    if (PATH_WRITERS.has(name) && kept.length === 0) {
      paths.push(...pathArguments(args));
    } else if (DEST_WRITERS.has(name))
      paths.push(...pathArguments(args).slice(-1));
    else if (name === "sed" && editsInPlace(args)) {
      paths.push(...pathArguments(args).slice(1));
    }
    const written = strictest(
      [
        ...paths.map((path) => ({ path, keeps: false })),
        ...kept.map((path) => ({ path, keeps: true })),
      ],
      ({ path, keeps }) => writeVerdict(cwd, path, keeps),
    );
    if (written?.action === "block") return written;
    const unnamed =
      checkUnnamed(drops?.unnamed ?? [], cwd) ??
      strictest(drops?.patterns ?? [], (path) =>
        carried(path, wildFile(absolute(cwd, path))),
      ) ??
      checkReplaced(drops?.over ?? [], cwd);
    if (unnamed?.action === "block") return unnamed;
    const lost =
      keywords &&
      !known &&
      !inPhantom &&
      [...paths, ...kept].some((path) => namesKitItem(native(path)));
    const asked = sources ?? written ?? unnamed;
    return asked ?? (lost ? result("ask", LOST_FOLDER) : null);
  }

  function checkNestedPowerShell(name, args, cwd, depth) {
    const program = name.toLowerCase().replace(/\.exe$/, "");
    if (!POWERSHELLS.has(program)) return null;
    if (args.some((arg) => ENCODED_FLAG.test(arg))) {
      return result("ask", ENCODED);
    }
    const start = scriptStart(
      args.map((text) => ({ text, quoted: false, dynamic: false })),
    );
    if (start === -2) return result("ask", SCRIPT_FILE);
    if (start === -1 || start >= args.length) return null;
    if (depth >= MAX_DEPTH) return result("ask", TOO_DEEP);
    return checkPowerShell(args.slice(start).join(" "), cwd, depth + 1);
  }

  function shellOf(name, tokens) {
    if (tokens.length === 0) return null;
    if (floor) return FLOOR_SHELLS.has(name) ? name : null;
    return shellName(tokens[0]);
  }

  function checkKitCli(name, args, cwd, known = true) {
    if (floor || inPhantom || name !== "node") return null;
    const own = absolute(ctx.workspace, KIT_CLI_TAIL.slice(1));
    const viewer = absolute(ctx.workspace, VIEWER_TAIL.slice(1));
    for (const arg of args) {
      const normal = posix.normalize(arg.replaceAll("\\", "/")).toLowerCase();
      if (`/${normal}`.endsWith(VIEWER_TAIL)) {
        const sure = known || ANCHORED.test(normal);
        if (sure && absolute(cwd, arg) === viewer) continue;
        return result("ask", VIEWER_ASK);
      }
      if (!KIT_CLI_NAMES.has(posix.basename(normal))) continue;
      if (!known && !ANCHORED.test(normal)) {
        if (couldBeKitCli(normal)) return result("ask", KIT_CLI_ASK);
        continue;
      }
      const resolved = absolute(cwd, arg);
      const resolvedLower = resolved.replaceAll("\\", "/").toLowerCase();
      const named = KIT_CLI_TAILS.some(
        (tail) =>
          normal.endsWith(tail.slice(1)) || resolvedLower.endsWith(tail),
      );
      if (named && resolved !== own) return result("ask", KIT_CLI_ASK);
    }
    return null;
  }

  function checkDownloads(name, args, cwd) {
    const saved = downloadTargets(name, withoutRedirects(args));
    return strictest(saved ?? [], (file) =>
      onlyBlock(() => writeVerdict(cwd, file)),
    );
  }

  function removesFound(words, cwd, removers) {
    return stripReadings(words, cwd, moveTo, { keywords, tick }).some(
      ({ tokens }) => removers.has(programName(tokens[0] ?? "")),
    );
  }

  function findCommands(starts, action, cwd) {
    const { words, filtered, typed, filesOnly, links } = action;
    const asWritten = words === null ? [] : [{ tokens: words }];
    if (filtered) return asWritten;
    const removals = starts.map((start) => ({
      tokens: ["rm", "-rf", "--", start],
      hint: FIND_NARROW,
    }));
    if (words === null) return removals;
    if (!words.some((word) => word.includes("{}"))) return asWritten;
    const movesFiles = filesOnly && programName(words[0] ?? "") === "mv";
    const filled = starts
      .flatMap((start) => foundPaths(start, movesFiles))
      .map((path) => ({ tokens: fillFound(words, path) }));
    if (!typed) return filled;
    const removers = links ? LINK_REMOVERS : FILE_REMOVERS;
    const removed = removesFound(words, cwd, removers) ? removals : [];
    return [...asWritten, ...removed, ...filled];
  }

  function checkFound(tokens, origin, depth, scope) {
    const readings = stripReadings(tokens, origin.cwd, moveTo, {
      keywords,
      tick,
    });
    return strictest(readings, (reading) => {
      tick();
      const stripped = { ...reading, known: origin.known };
      return onlyBlock(() => checkSegment(stripped, depth, scope));
    });
  }

  function checkFind(args, origin, depth, scope) {
    if (depth >= MAX_DEPTH) return null;
    const { starts, actions } = readFind(withoutRedirects(args));
    if (tooManyFound(starts, actions)) return result("ask", TOO_MANY_FOUND);
    for (const action of actions) {
      for (const run of findCommands(starts, action, origin.cwd)) {
        const found = checkFound(run.tokens, origin, depth + 1, scope);
        if (found === null) continue;
        if (run.hint === undefined) return found;
        return result(found.action, `${found.message} ${run.hint}`);
      }
    }
    return null;
  }

  function runChecks(name, tokens, args, cwd, depth, known) {
    if (name === "rm") return checkRemove(args, cwd);
    const saved = floor ? null : checkDownloads(name, args, cwd);
    if (saved) return saved;
    const kitCli = checkKitCli(name, args, cwd, known);
    if (kitCli) return kitCli;
    if (name === "git") return checkGit(tokens, cwd);
    const nested = checkNestedPowerShell(name, args, cwd, depth);
    if (nested) return nested;
    const runsCmd =
      !floor && tokens.length > 0 && programName(tokens[0]) === "cmd";
    if (runsCmd && !cmdScripts(args).next().done) {
      if (depth >= MAX_DEPTH) return result("ask", TOO_DEEP);
      return strictest(cmdScripts(args), (script) =>
        powershell.checkCmd(
          script,
          { cwd, known: true, stack: [] },
          { opens: false },
          depth,
        ),
      );
    }
    const shell = shellOf(name, tokens);
    if (shell === null) return null;
    const scripts = [
      ...commandOperands(args, shell, { floor }).map((at) => args[at]),
      ...(floor ? [] : inlineCommands(args, shell).map((read) => read.text)),
    ];
    if (scripts.length === 0) return null;
    if (depth >= MAX_DEPTH) return result("ask", TOO_DEEP);
    return strictest(scripts, (script) =>
      checkInShell(shell, script, cwd, depth + 1, known),
    );
  }

  function checkInShell(shell, script, cwd, depth, known) {
    const outer = functionless;
    functionless = !hasFunctions(shell);
    try {
      return check(script, cwd, depth, known);
    } finally {
      functionless = outer;
    }
  }

  function checkWrapped({ nested, asks, cwd, known }, depth, scope) {
    let asked = asks.length > 0 ? result("ask", asks[0]) : null;
    for (const line of nested) {
      const verdict =
        depth >= MAX_DEPTH
          ? result("ask", TOO_DEEP)
          : askOnConfirm(() => check(line, cwd, depth + 1, known, scope));
      if (verdict?.action === "block") return verdict;
      asked ??= verdict;
    }
    return asked;
  }

  function segmentNames(lead) {
    const name = programName(lead);
    const plain = basename(lead);
    return floor && plain !== name ? [name, plain] : [name];
  }

  function redirectForms(tokens) {
    const bare = floor ? tokens : withoutRedirects(tokens);
    return bare.length === tokens.length ? [tokens] : [tokens, bare];
  }

  function checkCommand(tokens, targets, stripped, depth, scope) {
    const { cwd, known } = stripped;
    const args = tokens.slice(1);
    let asked = null;
    for (const name of segmentNames(tokens.length === 0 ? "" : tokens[0])) {
      const written = checkWrites(name, args, targets, cwd, known);
      if (written?.action === "block") return written;
      const ran = askOnConfirm(() =>
        runChecks(name, tokens, args, cwd, depth, known),
      );
      if (ran?.action === "block") return ran;
      asked ??= written ?? ran;
      if (name === "find" && !floor && !postponed(FIND_STAGE)) {
        const found = checkFind(args, stripped, depth, scope);
        if (found !== null) return found;
      }
    }
    return asked;
  }

  function checkSegment(stripped, depth, scope) {
    const { tokens } = stripped;
    const forms = redirectForms(tokens);
    const targets = [...forms.flatMap(redirectTargets), ...stripped.writes];
    let asked = null;
    for (const form of forms) {
      const verdict = checkCommand(form, targets, stripped, depth, scope);
      if (verdict?.action === "block") return verdict;
      asked ??= verdict;
    }
    const wrapped = checkWrapped(stripped, depth, scope);
    if (wrapped?.action === "block") return wrapped;
    return asked ?? wrapped ?? checkFed(stripped);
  }

  function judgeSubstitution(body, state, depth, scope) {
    const key = `${state.known}\0${state.cwd}\0${body}`;
    if (limits.substituted.has(key)) return limits.substituted.get(key);
    const { segments, tokens } = limits;
    const verdict = check(body, state.cwd, depth + 1, state.known, scope);
    limits.segments = segments;
    limits.tokens = tokens;
    limits.substituted.set(key, verdict);
    return verdict;
  }

  function checkSubstitutions(segment, states, depth, scope) {
    const { bodies } = readSubstitutions(segment, tick, {
      unescape: extended,
    });
    const quoted = scope.quoted;
    const data =
      quoted?.literal.has(segment.trim()) && !quoted.code.includes(segment);
    if (bodies.length === 0 || data || postponed(SUBSTITUTION_STAGE))
      return null;
    if (depth >= MAX_DEPTH) return result("ask", TOO_DEEP);
    let asked = null;
    for (const state of states) {
      for (const body of bodies) {
        tick();
        const found = withPhantom(state.phantom === true, () =>
          askOnConfirm(() => judgeSubstitution(body, state, depth, scope)),
        );
        if (found?.action === "block") return forked(found, state);
        asked ??= found;
      }
    }
    return asked;
  }

  function checkFed({ fed, tokens, replace }) {
    const message = fed === true && !floor && fedShellAsk(tokens, replace);
    return message ? result("ask", message) : null;
  }

  function check(command, startCwd, depth = 0, known = true, outer = null) {
    const run = (text) => checkOne(text, startCwd, depth, known, outer);
    const joined = joinedReadings(command);
    const before = { segments: limits.segments, tokens: limits.tokens };
    let verdict = joined.length === 1 ? run(command) : strictest(joined, run);
    if (verdict?.action === "block" || plainSplit) return verdict;
    const braced = extended ? opened(joined) : [];
    const spread = judgeApart(braced, run, before);
    if (spread?.action === "block") return spread;
    verdict ??= spread;
    const resolved = checkResolved([...joined, ...braced], run);
    return resolved?.action === "block" ? resolved : (verdict ?? resolved);
  }

  function judgeApart(texts, run, from = limits) {
    const { segments, tokens } = from;
    const after = { segments: limits.segments, tokens: limits.tokens };
    const verdict = strictest(texts, (text) => {
      limits.segments = segments;
      limits.tokens = tokens;
      return fitting(() => run(text));
    });
    Object.assign(limits, after);
    return verdict;
  }

  function fitting(run) {
    try {
      return run();
    } catch (error) {
      if (!extended) throw error;
      if (error instanceof NeedsConfirm) return result("ask", error.message);
      if (!(error instanceof TooComplex)) throw error;
      unfinished = true;
      return null;
    }
  }

  function heredocValues() {
    if (extended) return createWideValues();
    return driveHome ? DRIVE_HOME_VALUES : undefined;
  }

  function recognised(command, startCwd, dialect) {
    if (!command.includes("<<") || !BACKSLASHED_HOME.test(ctx.homedir)) {
      return false;
    }
    driveHome = true;
    try {
      return reading(command, startCwd, dialect, PASSES) === null;
    } finally {
      driveHome = false;
    }
  }

  function widerReadings(text) {
    const values = createWideValues();
    const found = variableReadings(text, ctx.homedir, tick, values);
    unfinished ||= values.overflowed();
    return found;
  }

  function checkResolved(readings, run) {
    const found = new Set();
    for (const text of readings) {
      const expanded = variableReadings(text, ctx.homedir, tick);
      if (expanded === null && !extended) {
        return result("ask", TOO_MUCH_EXPANSION);
      }
      const wider = extended ? widerReadings(text) : [];
      for (const reading of [...(expanded ?? []), ...wider]) found.add(reading);
    }
    const ordered = extended
      ? [...found].sort((one, other) => one.length - other.length)
      : found;
    return judgeApart(ordered, run);
  }

  function checkOne(command, startCwd, depth, known, outer) {
    if (DROP.test(command)) {
      return result(
        "block",
        "Guard: DROP DATABASE and DROP SCHEMA are blocked.",
      );
    }
    if (plainSplit) {
      return checkSegments(
        splitPlain(command),
        startCwd,
        depth,
        false,
        known,
        outer,
        floor ? undefined : readSubstitutions(command, tick),
      );
    }
    if (depth > 0) return checkText(command, startCwd, depth, known, outer);
    const checkVariant = (variant) =>
      checkText(variant, startCwd, depth, known, outer);
    const before = { segments: limits.segments, tokens: limits.tokens };
    let verdict = null;
    let failure = null;
    try {
      verdict = checkHeredocs(command, checkVariant);
    } catch (error) {
      if (!(error instanceof TooComplex)) throw error;
      failure = error;
    }
    if (failure === null && !MISREAD_TEXT.has(verdict?.message)) return verdict;
    const aside = withoutDataBodies(command, tick);
    if (aside !== null) {
      const { segments, tokens, setAside } = limits;
      Object.assign(limits, before, { setAside: true });
      const own = aside.sure
        ? guarded(failure === null, () => checkAside(aside, checkVariant))
        : guarded(true, () => checkUnsure(aside, checkVariant));
      if (own.settled) return own.verdict;
      if (failure === null) {
        Object.assign(limits, { segments, tokens, setAside });
      } else if (!aside.sure) return uncheckable(TOO_COMPLEX);
    }
    if (failure !== null) throw failure;
    return verdict;
  }

  function blockedAside(shell, checkVariant) {
    const own = checkVariant(shell);
    if (own?.action === "block") return { blocked: own };
    const resolved = checkResolved([shell], checkVariant);
    if (resolved?.action === "block") return { blocked: resolved };
    return { asked: own ?? resolved };
  }

  function guarded(catches, run) {
    try {
      return run();
    } catch (error) {
      const expected =
        error instanceof TooComplex || error instanceof NeedsConfirm;
      if (!catches || !expected) throw error;
      return { settled: false };
    }
  }

  function checkUnsure({ shell }, checkVariant) {
    const { blocked } = blockedAside(shell, checkVariant);
    return { settled: blocked !== undefined, verdict: blocked };
  }

  function checkAside({ shell, unset }, checkVariant) {
    const { blocked, asked } = blockedAside(shell, checkVariant);
    if (blocked !== undefined) return { settled: true, verdict: blocked };
    const emptied =
      unset === null
        ? []
        : [
            judgeApart([unset], checkVariant),
            checkResolved([unset], checkVariant),
          ];
    const settled = emptied.every((found) => found === null);
    return { settled, verdict: asked };
  }

  function checkHeredocs(command, checkVariant) {
    let variants;
    try {
      variants = extractHeredocs(command, tick, {
        home: ctx.homedir,
        values: heredocValues(),
      });
    } catch (error) {
      if (!(error instanceof UnreadableBody)) throw error;
      const verdict = strictest(error.variants, checkVariant);
      if (verdict?.action === "block") return verdict;
      throw new NeedsConfirm(UNREADABLE_HEREDOC);
    }
    if (variants === null) throw new TooComplex();
    const verdict = strictest(variants, checkVariant);
    const unread = command.includes("<<") && command.includes("\r");
    if (verdict === null && unread) limits.unreadHeredoc = true;
    return verdict;
  }

  function checkText(prepared, startCwd, depth, known, outer) {
    if (depth === 0 && prepared.length > MAX_COMMAND_LENGTH) {
      throw new TooComplex();
    }
    const quoted = floor ? undefined : readSubstitutions(prepared, tick);
    const checkReading = (segments) =>
      checkSegments(segments, startCwd, depth, true, known, outer, quoted);
    let found;
    try {
      found = splitReadings(prepared);
    } catch (error) {
      if (!(error instanceof Undecidable)) throw error;
      const verdict = strictest(error.readings, checkReading);
      if (verdict?.action === "block") return verdict;
      throw new TooComplex();
    }
    return strictest(found, checkReading);
  }

  function checkSegments(
    segments,
    startCwd,
    depth,
    forkRedirected,
    known,
    outer,
    quoted,
  ) {
    const start = [
      {
        cwd: startCwd,
        stack: [],
        known,
        dirs: [],
        old: null,
        status: null,
        phantom: inPhantom,
      },
    ];
    const scope =
      outer === null
        ? { funcs: new Map(), calls: 0, quoted }
        : { funcs: outer.funcs, calls: outer.calls, quoted };
    return runSegments(segments, start, depth, forkRedirected, scope).verdict;
  }

  function defineFunction(definition, states, depth, forkRedirected, scope) {
    const inner = {
      funcs: scope.funcs,
      calls: scope.calls + 1,
      inFunction: true,
      quoted: scope.quoted,
    };
    if (inner.calls > MAX_CALLS) return result("ask", TOO_DEEP);
    const dry = runSegments(
      definition.body,
      states,
      depth,
      forkRedirected,
      inner,
    );
    scope.funcs.set(definition.name, definition);
    if (dry.verdict?.action === "block") return dry.verdict;
    if (DIR_MOVES.has(definition.name)) return result("ask", SHADOWED_MOVE);
    if (LEAVES.has(definition.name)) return result("ask", SHADOWED_LEAVE);
    return dry.verdict;
  }

  function callFunction(definition, state, depth, forkRedirected, scope, args) {
    if (scope.calls >= MAX_CALLS) {
      return {
        verdict: result("ask", TOO_DEEP),
        destinations: [{ ...folderOf(state), known: false }],
      };
    }
    const inner = {
      funcs: scope.funcs,
      calls: scope.calls + 1,
      args,
      inFunction: true,
      quoted: scope.quoted,
    };
    const ran = runSegments(
      definition.body,
      [{ ...state, stack: [] }],
      depth,
      forkRedirected,
      inner,
    );
    return {
      verdict: ran.verdict,
      destinations: definition.subshell
        ? [folderOf(state)]
        : ran.states.map(folderOf),
    };
  }

  function runSegments(segments, startStates, depth, forkRedirected, scope) {
    let states = startStates;
    let listStart = startStates;
    limits.segments += segments.length;
    if (limits.segments > MAX_SEGMENTS) throw new TooComplex();
    const plan =
      floor || !keywords
        ? null
        : planStructure(
            segments,
            (text) => tokenizeFloor(text, platform)[0],
            scope.funcs,
          );
    let asked = plan?.asks.length > 0 ? result("ask", plan.asks[0]) : null;
    const cdpath =
      Boolean(ctx.env?.CDPATH) ||
      segments.some((segment) => segment.includes("CDPATH"));
    const separators = keywords ? separatorsOf(segments) : undefined;
    const previous = !segments.some(mayResetPreviousFolder);
    for (let at = 0; at < segments.length; at += 1) {
      tick();
      if (plan?.skip[at]) {
        const definition = plan.defs.get(at);
        if (definition === undefined) continue;
        const defined = defineFunction(
          definition,
          states,
          depth,
          forkRedirected,
          scope,
        );
        if (defined?.action === "block") return { verdict: defined, states };
        asked ??= defined;
        continue;
      }
      if (plan?.blind[at]) {
        states = states.map((state) => ({ ...state, known: false, old: null }));
      }
      const before =
        separators === undefined || at === 0 ? "" : (separators[at - 1] ?? "");
      const arrived = states;
      if (startsList(before)) listStart = arrived;
      const parted = partitionStates(states, before);
      const segment = segments[at];
      const opens = /^\(+/.exec(segment)?.[0].length ?? 0;
      const closes = trailingParens(segment);
      const held = parted.held.map((state) => unwound(state, opens, closes));
      states = parted.live;
      const next = new Map();
      const floorNext = new Map();
      if (!floor) {
        const inner = checkSubstitutions(segment, states, depth, scope);
        if (inner?.action === "block") return { verdict: inner, states };
        asked ??= inner ?? null;
      }
      const floorLists = tokenizeFloor(segment, platform);
      const baseLists = floor
        ? floorLists
        : [
            ...tokenizeReadings(segment, platform),
            ...uncommentedReadings(segment, platform),
          ];
      const lists =
        scope.args === undefined
          ? baseLists
          : withArguments(baseLists, scope.args);
      if (scope.args !== undefined && !floor) {
        const rearranged = rearrangesArguments(baseLists, scope);
        if (rearranged) asked ??= result("ask", REARRANGED_ARGUMENTS);
      }
      const names = new Set(scope.funcs.keys());
      const candidates = states.flatMap((state) =>
        lists.flatMap((tokens, index) =>
          stripReadings(tokens, state.cwd, moveTo, {
            floor,
            keywords,
            names,
            open: opens + state.stack.length,
            tick,
          }).map((stripped) => ({
            state,
            stripped,
            raw: tokens,
            floorOnly: index < floorLists.length && stripped.floor,
          })),
        ),
      );
      let widest = 0;
      const verdict = strictest(
        candidates,
        ({ state, stripped, raw, floorOnly }) => {
          const stack = [...state.stack];
          const pushes = opens + (stripped.opens ?? 0);
          const pops = closes + (stripped.closed ?? 0);
          for (let n = 0; n < pushes; n += 1) stack.push(state.cwd);
          widest = Math.max(widest, stripped.tokens.length);
          if (limits.tokens + widest > MAX_TOKENS) throw new TooComplex();
          let found = withPhantom(state.phantom === true, () =>
            askOnConfirm(() =>
              checkSegment({ ...stripped, known: state.known }, depth, scope),
            ),
          );
          if (found?.action === "block") return forked(found, state);
          const definition = floor
            ? undefined
            : scope.funcs.get(stripped.tokens[0]);
          let destinations;
          if (definition === undefined) {
            destinations = cdDestinations(stripped, state, native, {
              forkRedirected,
              tracked: keywords,
              cdpath,
              previous,
              negated: NEGATED.test(segment),
              before,
              after: separators?.[at],
            });
          } else {
            const called = callFunction(
              definition,
              state,
              depth,
              forkRedirected,
              scope,
              stripped.tokens.slice(1),
            );
            if (called.verdict?.action === "block") {
              return forked(called.verdict, state);
            }
            found ??= called.verdict;
            destinations = called.destinations;
          }
          if (plan?.fork[at]) {
            destinations = withHere(destinations.map(unconditional), state);
          }
          for (const word of shadowedLeaves(stripped.tokens)) {
            disabledLeaves.add(word);
          }
          const leaving = departure({
            before,
            status: state.status,
            disabled: disabledLeaves,
            tokens: raw,
            after: separators?.[at],
            nested: pushes > 0,
            inFunction: scope.inFunction === true && !functionless,
          });
          const parks = leaving === "return" && state.stack.length === 0;
          if (leaving === "exit" || (leaving === "return" && !parks)) {
            destinations = [];
          }
          for (const destination of destinations) {
            const frames = [...stack];
            let cwd = destination.cwd;
            for (let n = 0; n < pops; n += 1) cwd = frames.pop() ?? cwd;
            const status = destination.status ?? null;
            const phantom =
              state.phantom === true || destination.phantom === true;
            const entry = {
              cwd,
              stack: frames,
              known: destination.known,
              dirs: destination.dirs,
              old: pops > 0 ? null : (destination.old ?? null),
              status,
              phantom,
              forkedBy: destination.forkedBy ?? state.forkedBy,
              parked: parks,
            };
            const key = stateKey(entry);
            const prior = next.get(key);
            if (prior !== undefined) {
              if (prior.old !== entry.old) entry.old = null;
              entry.phantom = prior.phantom && entry.phantom;
            }
            next.set(key, entry);
            if (floorOnly) floorNext.set(key, entry);
          }
          return found;
        },
      );
      if (verdict?.action === "block") return { verdict, states };
      asked ??= verdict;
      limits.tokens += widest;
      if (next.size + held.length > MAX_STATES) {
        if (floorNext.size + held.length > MAX_STATES) throw new TooComplex();
        asked ??= result("ask", FOLDERS_FORKED);
        states = [...floorNext.values(), ...held];
      } else {
        states = [...next.values(), ...held];
      }
      if (separators?.[at] === "&") {
        states = mergeStates(states, listStart, stateKey);
        if (states.length > MAX_STATES) {
          asked ??= result("ask", FOLDERS_FORKED);
          states = keepStates(states);
        }
      }
      if (states.length === 0) states = arrived;
    }
    return { verdict: asked, states };
  }

  function forked(found, state) {
    if (state.phantom !== true || state.forkedBy === undefined) return found;
    return result("block", forkReason(found.message, state.forkedBy));
  }

  function checkPlainSplit(command, startCwd, dialect, deadline) {
    limits = { deadline, segments: 0, tokens: 0, substituted: new Map() };
    plainSplit = true;
    heard.muted = true;
    try {
      const verdict =
        dialect === "powershell"
          ? checkPowerShell(command, startCwd)
          : check(command, startCwd);
      return verdict?.action === "block" ? verdict : null;
    } catch {
      return null;
    } finally {
      plainSplit = false;
      heard.muted = false;
    }
  }

  const powershell = createPowerShellChecker({
    ctx,
    result,
    readOnlyReason,
    absolute,
    removalDenied,
    kitFolderReason,
    checkDrops,
    checkGit,
    checkKitCli,
    checkDownloads,
    wildFile,
    findHint: FIND_NARROW,
    tick,
    settle: askOnConfirm,
    withPhantom,
    floor: () => floor,
    keywords: () => keywords,
    bash: check,
    bashIn: checkInShell,
    count(segments) {
      limits.segments += segments.length;
      limits.tokens += segments.reduce(
        (total, segment) => total + segment.words.length,
        0,
      );
      if (Math.max(limits.segments, limits.tokens) > MAX_POWERSHELL_PARTS) {
        throw new TooComplex();
      }
    },
  });

  const checkPowerShell = powershell.check;

  function judge(command, startCwd, dialect, started, phases) {
    limits = {
      deadline: Math.min(started + phases.main * deadlineMs, cap),
      segments: 0,
      tokens: 0,
      substituted: new Map(),
      setAside: false,
      unreadHeredoc: false,
    };
    const plainBlock = () =>
      command.length <= MAX_COMMAND_LENGTH
        ? checkPlainSplit(
            command,
            startCwd,
            dialect,
            Math.min(started + phases.plain * deadlineMs, cap),
          )
        : null;
    try {
      if (dialect === "powershell") {
        if (command.length > MAX_COMMAND_LENGTH) throw new TooComplex();
        return checkPowerShell(command, startCwd);
      }
      if (command.length > MAX_RAW_COMMAND_LENGTH) throw new TooComplex();
      let verdict = check(command, startCwd);
      if (verdict === null && limits.unreadHeredoc) {
        if (MIXED_LINE_ENDS.test(command)) throw new TooComplex();
        verdict = check(command.replaceAll("\r\n", "\n"), startCwd);
      }
      if (!limits.setAside || verdict?.action === "block") return verdict;
      return plainBlock() ?? verdict;
    } catch (error) {
      const plain = plainBlock();
      if (plain !== null) return plain;
      if (error instanceof NeedsConfirm) return result("ask", error.message);
      return uncheckable(
        error instanceof TooComplex
          ? TOO_COMPLEX
          : "not checkable safely. Confirm it by hand.",
      );
    }
  }

  const PASSES = [
    { floor: true, keywords: false, phases: FLOOR_PHASES },
    { floor: false, keywords: false, phases: FULL_PHASES },
    { floor: false, keywords: true, phases: KEYWORD_PHASES },
  ];

  function runPasses(command, startCwd, dialect, started, passes, before) {
    let verdict = before;
    for (const pass of passes) {
      floor = pass.floor;
      keywords = pass.keywords;
      const found = judge(command, startCwd, dialect, started, pass.phases);
      if (found?.action === "block") return found;
      verdict = found ?? verdict;
    }
    return verdict;
  }

  function reading(command, startCwd, dialect, passes) {
    const started = Date.now();
    disabledLeaves = new Set();
    stage = 0;
    pending = new Set();
    const input = [command, startCwd, dialect, started];
    let verdict = runPasses(...input, passes, null);
    for (const next of [SUBSTITUTION_STAGE, FIND_STAGE]) {
      if (verdict?.action === "block") break;
      if (!pending.has(next)) continue;
      stage = next;
      verdict = runPasses(...input, PASSES.slice(1), verdict);
    }
    return verdict;
  }

  function settled(verdict, command, startCwd, dialect) {
    if (!UNREAD.has(verdict?.message) || verdict.action !== "ask") {
      return verdict;
    }
    if (outOfTime || command.length > MAX_COMMAND_LENGTH) return verdict;
    try {
      return holdsRisk(command, startCwd, dialect) ? verdict : heard.question;
    } catch {
      return verdict;
    }
  }

  function decide(command, startCwd, dialect) {
    const started = Date.now();
    extended = false;
    spent = 0;
    unfinished = false;
    cap = Infinity;
    dotfiles = expandsDotfiles(command);
    heads = new Map();
    try {
      let plain = reading(command, startCwd, dialect, PASSES);
      if (plain?.action === "block") return plain;
      cap = started + EXTENDED_LIMIT * deadlineMs;
      if (plain !== null && recognised(command, startCwd, dialect)) {
        if (heard.question?.message === plain.message) heard.question = null;
        plain = null;
      }
      if (!PATTERNED.test(command)) return plain;
      extended = true;
      const wider = reading(command, startCwd, dialect, PASSES.slice(1));
      if (wider?.action === "block") return wider;
      return plain ?? wider ?? (unfinished ? result("ask", UNFINISHED) : null);
    } finally {
      floor = false;
      keywords = false;
      functionless = false;
      stage = 0;
    }
  }

  return (command, startCwd, dialect = "bash") => {
    heard.question = null;
    outOfTime = false;
    const verdict = decide(command, startCwd, dialect);
    return settled(verdict, command, startCwd, dialect);
  };
}
