import { basename } from "node:path";
import { GATED_SKILLS, consentRel } from "../state/program-consent.mjs";
import { expandGlob } from "./glob.mjs";
import { CMD_COMMANDS } from "./guard-cmd.mjs";
import { POWERSHELL_TABLES } from "./guard-powershell.mjs";
import {
  CONNECTOR_FILES,
  ENGINE_FILES,
  KIT_CLI_NAMES,
  KIT_FOLDERS,
  KIT_RECORDS,
} from "./kit-names.mjs";
import { relativePosix } from "./paths.mjs";
import { SHELL_TABLE } from "./shell-flags.mjs";
import { variableReadings } from "./variables.mjs";
import {
  DEST_WRITERS,
  PATH_WRITERS,
  WRAPPERS,
  programName,
} from "./wrappers.mjs";

const { removing, writing, asking } = POWERSHELL_TABLES;
const COMMAND_ONLY = new Set(["cmd", "fish", "script", "ssh", "su"]);
const NESTED_RUNNERS = [
  ...Object.keys(WRAPPERS).filter((name) => WRAPPERS[name].runsAnother),
  "source",
  "parallel",
];
const ERASERS = ["dd", "shred", "srm", "dropdb"];
const isCmdlet = (name) => name.includes("-") || name === "iex";
const RISKY_NAMES = new Set([
  ...PATH_WRITERS,
  ...ERASERS,
  ...NESTED_RUNNERS,
  ...Object.keys(SHELL_TABLE).filter((name) => !COMMAND_ONLY.has(name)),
  ...[...removing, ...writing, ...asking].filter(isCmdlet),
  "powershell",
  "pwsh",
  ...KIT_CLI_NAMES,
]);
const POWERSHELL_NAMES = new Set([
  ...removing,
  ...writing,
  ...asking,
  ...CMD_COMMANDS,
  "cmd",
]);
const INTERPRETERS =
  /^(?:(?:python|pypy)[0-9.]*|node|tsx|deno|bun|lua(?:jit|[0-9.]*)|ruby|perl|php|osascript|[gmn]?awk)$/;
const INLINE_FLAG = /^(?:-[a-zA-Z]*[ceEpr]|--eval|--print|eval)$/;
const GIT_CHANGES = new Set([
  "push",
  "reset",
  "clean",
  "checkout",
  "restore",
  "switch",
  "branch",
  "tag",
  "rebase",
  "stash",
  "reflog",
  "gc",
  "prune",
  "init",
  "clone",
  "worktree",
  "update-ref",
  "filter-branch",
  "filter-repo",
  "--amend",
]);
const ATTACHED_CODE = /^(?:-[a-zA-Z]{0,3}[ceEr]["']|--(?:eval|print)=)/;
const OTHER_PROGRAM = /^(?:-[mce]|--eval|--print)/;
const SPLIT_STRING = /^(?:-[a-zA-Z0]*S|--split-string)/;
const ENV_VALUE_FLAG = /^-[uCPa]$/;
const GIT_VALUE_FLAGS = new Set([
  "-c",
  "-C",
  "--git-dir",
  "--work-tree",
  "--namespace",
]);
const BUILT_WORD = /[$`{]/;
const DOWNLOADERS = new Set(["curl", "wget"]);
const RISKY_TEXT = [
  /\bdropdatabase\s*\(/i,
  /\bdrop\s+(?:database|schema|table)\b/i,
  /\]::/,
  /(?:^|\s)--?(?:delete|remove-[a-z-]+)\b/i,
  /\bsystem\s*\(/,
  /\bcmd(?:\.exe)?\s+\/{1,2}[ck]\b/i,
  /\balias\./i,
  /(?:^|\s)(?:rd|rmdir|del|erase)(?:\/[a-z])+(?=\s|$)/i,
  /(?:^|\s)\.[ \t]+\S*\.(?:sh|bash|zsh|env)(?=\s|$)/,
];
const ENCODED_TEXT = [
  /\$'(?![\s|;&)\]},:]|$)/,
  /\\(?:x[0-9a-f]|[0-7]{3}|u[0-9a-f]{4})/i,
];
const CONTINUATION = /[\\`^]\r?\n/g;
const KEPT_BREAK = /([\\`^])(\r?\n)/g;
const QUOTES = /\$(?=["'‘’“”])|["'‘’‚‛“”„^]/g;
const DOUBLE_SPAN = /"[^"\n]*"/g;
const SINGLE_SPAN = /'[^'\n]*'/g;
const SUBSTITUTION_SPAN = /\$\([^()\n]*\)/g;
const SPANS = [DOUBLE_SPAN, SINGLE_SPAN, SUBSTITUTION_SPAN, SUBSTITUTION_SPAN];
const WIDE_SPANS = [
  /\\["'`]/g,
  /"[^"]*"/g,
  /'[^']*'/g,
  /`[^`]*`/g,
  /\$\([^()]*\)/g,
  /\$\([^()]*\)/g,
];
const BRACED = /\{[^{}\s]*\}/g;
const PLAIN_VALUE = /(\w\+?=)(["'])([^"'$`;&|()<>\\\n]*)\2/g;
const INNER_ESCAPE = /(?<=[\w.-])\\(?=[\w.-])/g;
const WORD_CHAR = /\w/;
const NAMED_BEFORE = /[\w\]]/;
const WILD = /[*?[]/;
const CHARACTER_CLASS = /\[[^[\]]*\]/g;
const LITERAL_CHAR = /[a-z0-9]/;
const PART_BREAK = /[\s;&|()<>=,:{}/]+/;
const DOTGLOB = /dotglob|globdots|glob_dots/i;
const SEGMENT_BREAK = /[;&|\n]/;
const WORDS = /[^\s;&|()<>{}=,!:'"`[\]]+/g;
const PATH_WORDS = /[^\s;&|()<>=,:}\]]+/g;
const COMMAND_WORDS = /[;&|\n()]|[^\s;&|()<>]+/g;
const SEPARATOR = /^[;&|\n()]$/;
const STAYS_AT_START = new Set([
  ...Object.keys(WRAPPERS),
  "then",
  "do",
  "else",
  "elif",
  "if",
  "while",
  "until",
  "time",
  "coproc",
  "!",
  "{",
]);
const ASSIGNED = /^[A-Za-z_]\w*(?:\[[^\]]*\])?\+?=/;
const PREFIX_WORD = /^(?:-|\d)/;
const BUILT_NAME = /\$[\w{@*?!#$-]|^[\w.-]+`[^,.:]/;
const SUBSTITUTED_NAME = /(?:^|\w)\$$/;
const BRACED_NAME = /^[\w./~-]*\{([\w./~,-]*)\}[\w./~-]*$/;
const BRACE_LIST = /,|\.\./;
const SOURCED_OPERAND = /[/$~]|\.\w+$/;
const SUBSTITUTED_OPERAND = /^[-~/$.*]/;
const WILD_PATH = /^(?=.*[*?[])~?[\w.*?[\]-]*\/[\w./*?[\]-]*$/;
const WRITABLE_KIT_PARTS = new Set(["state", "memory"]);
const SHIFTING_PART =
  /^\.(?:a(?:g(?:e(?:n(?:ts?)?)?)?)?|c(?:l(?:a(?:u(?:de?)?)?)?)?|m(?:c(?:p[\w.]*)?)?)?[*?[{$`]/;
const READ_ONLY_CHILDREN = new Set([
  "core",
  "skills",
  "plugins",
  ".backup",
  ".removed",
  "settings.json",
  "settings.local.json",
]);
const GLOB_PARTS = /[*?[\]{}]+/;
const KIT_FILES = [
  ...KIT_RECORDS,
  ...CONNECTOR_FILES,
  ...ENGINE_FILES,
  ...GATED_SKILLS.map(consentRel),
].map((path) => basename(path));

function redirected(text, index) {
  let at = index - 1;
  while (text[at] === " " || text[at] === "\t") at -= 1;
  if (text[at] === "|" || text[at] === "&") at -= 1;
  return text[at] === ">" || text[at] === "<";
}

function holdsNoCommands(text, index) {
  let at = index - 1;
  if (text[at] === "=") {
    if (text[index + 1] === "`") return false;
    at -= text[at - 1] === "+" ? 2 : 1;
    return WORD_CHAR.test(text[at] ?? "");
  }
  if (!NAMED_BEFORE.test(text[at] ?? "")) return false;
  const end = at + 1;
  while (WORD_CHAR.test(text[at] ?? "")) at -= 1;
  return !STAYS_AT_START.has(text.slice(at + 1, end));
}

function commandRisk(text) {
  const mayMatchCases = /\bcase\b/.test(text);
  const opened = [];
  let wordAtStart = true;
  let atStart = true;
  let interpreting = false;
  let expectedOperand = null;
  let substituting = false;
  for (const { 0: word, index } of text.matchAll(COMMAND_WORDS)) {
    if (SEPARATOR.test(word)) {
      const sourced =
        expectedOperand === SOURCED_OPERAND && text[index - 1] === "<";
      if (word === "(" && sourced) return true;
      atStart = true;
      if (word === "(") {
        atStart = !holdsNoCommands(text, index);
        opened.push(!wordAtStart && text[index - 1] === "$");
      } else if (word === ")") {
        atStart = !opened.pop() || mayMatchCases;
      }
      interpreting = false;
      expectedOperand = null;
      substituting = false;
      continue;
    }
    if (expectedOperand?.test(word)) return true;
    expectedOperand = null;
    const name = programName(word);
    if (substituting && word.endsWith("`")) {
      substituting = false;
      expectedOperand = SUBSTITUTED_OPERAND;
    }
    if (interpreting && INLINE_FLAG.test(word)) return true;
    interpreting ||= INTERPRETERS.test(name);
    wordAtStart = atStart;
    if (!atStart || ASSIGNED.test(word) || redirected(text, index)) continue;
    if (COMMAND_ONLY.has(name)) return true;
    const last = word.slice(word.lastIndexOf("/") + 1);
    const built = word.startsWith("`") ? word : last;
    if (BUILT_NAME.test(built)) return true;
    if (BRACE_LIST.test(BRACED_NAME.exec(last)?.[1] ?? "")) return true;
    if (SUBSTITUTED_NAME.test(word) && text[index + word.length] === "(") {
      return true;
    }
    if (WILD_PATH.test(word) && !(word[0] === "/" && last === word.slice(1))) {
      return true;
    }
    if (word === ".") expectedOperand = SOURCED_OPERAND;
    else if (word.startsWith("`")) {
      if (word.length > 1 && word.endsWith("`"))
        expectedOperand = SUBSTITUTED_OPERAND;
      else substituting = true;
    }
    atStart = STAYS_AT_START.has(name) || PREFIX_WORD.test(word);
  }
  return false;
}

function* simpleCommands(text) {
  let words = [];
  let after = "";
  for (const { 0: word, index } of text.matchAll(COMMAND_WORDS)) {
    if (!SEPARATOR.test(word)) {
      if (!redirected(text, index)) words.push(word);
      continue;
    }
    if (word === "&" && (text[index - 1] === ">" || text[index + 1] === ">")) {
      continue;
    }
    yield { words, after };
    words = [];
    after = word;
  }
  yield { words, after };
}

function variableSubcommand(words) {
  let git = false;
  let value = false;
  for (const word of words) {
    if (value) value = false;
    else if (git && GIT_VALUE_FLAGS.has(word)) value = true;
    else if (git && !word.startsWith("-")) {
      if (BUILT_WORD.test(word)) return true;
      git = false;
    }
    git ||= programName(word) === "git";
  }
  return false;
}

function splitsString(words) {
  let env = false;
  let value = false;
  for (const word of words) {
    if (value) value = false;
    else if (env && SPLIT_STRING.test(word)) return true;
    else if (env && ENV_VALUE_FLAG.test(word)) value = true;
    else env &&= word.startsWith("-") || ASSIGNED.test(word);
    env ||= programName(word) === "env";
  }
  return false;
}

function readsProgramFromInput(args) {
  for (const arg of args) {
    if (arg === "-") return true;
    if (/^\d+$/.test(arg)) continue;
    if (OTHER_PROGRAM.test(arg) || !arg.startsWith("-")) return false;
  }
  return true;
}

function argumentRisk(text) {
  let fetched = false;
  for (const { words, after } of simpleCommands(text)) {
    if (variableSubcommand(words) || splitsString(words)) return true;
    fetched &&= after === "|";
    const names = words.map(programName);
    const at = names.findIndex((name) => INTERPRETERS.test(name));
    const leads = names
      .slice(0, Math.max(at, 0))
      .every((name) => STAYS_AT_START.has(name) || ASSIGNED.test(name));
    if (fetched && at >= 0 && leads) {
      if (readsProgramFromInput(words.slice(at + 1))) return true;
    }
    fetched ||= names.some((name) => DOWNLOADERS.has(name));
  }
  return false;
}

function attachedCodeRisk(text) {
  for (const { words } of simpleCommands(text)) {
    const at = words.findIndex((word) => INTERPRETERS.test(programName(word)));
    if (at >= 0 && words.slice(at + 1).some((w) => ATTACHED_CODE.test(w))) {
      return true;
    }
  }
  return false;
}

function unfilledWrite(text) {
  let writer = false;
  for (const { 0: word, index } of text.matchAll(COMMAND_WORDS)) {
    if (SEPARATOR.test(word)) writer = false;
    else if (word.includes("$") && (writer || redirected(text, index))) {
      return true;
    }
    writer ||= DEST_WRITERS.has(programName(word));
  }
  return false;
}

function nameRisk(text, dialect) {
  for (const segment of text.split(SEGMENT_BREAK)) {
    let git = false;
    let changes = false;
    for (const [word] of segment.matchAll(WORDS)) {
      const name = programName(word);
      if (RISKY_NAMES.has(name) || name.startsWith("mkfs")) return true;
      if (dialect === "powershell" && POWERSHELL_NAMES.has(name)) return true;
      git ||= name === "git";
      changes ||= GIT_CHANGES.has(word.toLowerCase());
      if (git && changes) return true;
    }
  }
  return false;
}

function globMatches(glob, name) {
  let at = 0;
  let star = -1;
  let taken = 0;
  let next = 0;
  while (next < name.length) {
    if (glob[at] === "*") {
      star = at;
      taken = next;
      at += 1;
    } else if (glob[at] === "?" || glob[at] === name[next]) {
      at += 1;
      next += 1;
    } else if (star === -1) {
      return false;
    } else {
      at = star + 1;
      taken += 1;
      next = taken;
    }
  }
  while (glob[at] === "*") at += 1;
  return at === glob.length;
}

function globReaches(glob, name, dotglob) {
  const hidden = name.startsWith(".") && !glob.startsWith(".");
  return (dotglob || !hidden) && globMatches(glob, name);
}

function wildParts(text) {
  const parts = new Set();
  for (const part of text.split(PART_BREAK)) {
    if (!WILD.test(part)) continue;
    const glob = part.replace(CHARACTER_CLASS, "?");
    if (LITERAL_CHAR.test(glob)) parts.add(glob);
  }
  return [...parts];
}

function reachesKitFolder(part) {
  const tail = Math.max(
    part.lastIndexOf("*"),
    part.lastIndexOf("?"),
    part.lastIndexOf("]"),
  );
  if (tail === -1 || BUILT_WORD.test(part)) return true;
  const ending = part.slice(tail + 1);
  return [...KIT_FOLDERS, ...CONNECTOR_FILES].some((path) =>
    basename(path).endsWith(ending),
  );
}

function kitRisk(text) {
  const dotglob = DOTGLOB.test(text);
  let named = false;
  let reaches = false;
  for (const [word] of text.matchAll(PATH_WORDS)) {
    let up = false;
    let child = false;
    const parts = word.toLowerCase().split("/");
    for (let at = 0; at < parts.length; at += 1) {
      const part = parts[at];
      const inside = parts[at + 1];
      const anyName = part === ".*" && !READ_ONLY_CHILDREN.has(inside);
      if (!anyName && SHIFTING_PART.test(part) && reachesKitFolder(part)) {
        return true;
      }
      up ||= part === "..";
      child ||= READ_ONLY_CHILDREN.has(part);
      reaches ||= child && (up || (at === 0 && parts.length > 1));
      const matched =
        dotglob &&
        WILD.test(part) &&
        LITERAL_CHAR.test(part) &&
        KIT_FOLDERS.some((folder) =>
          globMatches(part.replace(CHARACTER_CLASS, "?"), folder),
        );
      if (!matched && !KIT_FOLDERS.includes(part)) continue;
      named = true;
      if (!WRITABLE_KIT_PARTS.has(inside)) return true;
    }
  }
  return named && reaches;
}

function literalParts(glob) {
  return glob
    .toLowerCase()
    .split("/")
    .flatMap((part) => part.split(GLOB_PARTS))
    .filter((part) => part !== "" && part !== ".");
}

function listedParts(config) {
  const globs = Array.isArray(config.readOnlyPaths) ? config.readOnlyPaths : [];
  return globs
    .filter((glob) => typeof glob === "string")
    .flatMap((glob) => {
      const expanded = expandGlob(glob);
      return expanded.length > 0 ? expanded : [glob];
    })
    .map((glob) => literalParts(glob.normalize("NFC")))
    .filter(
      (parts) =>
        parts.length > 0 &&
        (!KIT_FOLDERS.includes(parts[0]) || WRITABLE_KIT_PARTS.has(parts[1])),
    );
}

function folderName(dir) {
  return basename(dir.replaceAll("\\", "/")).normalize("NFC").toLowerCase();
}

export function createRiskScan({
  config,
  engineDirs = [],
  homedir = "",
  workspace,
}) {
  const listed = listedParts(config);
  const engines = engineDirs.map(folderName);

  function pathRisk(view, cwd, inside) {
    const low = `${inside}/ ${view}`.normalize("NFC").toLowerCase();
    const from = cwd.normalize("NFC").toLowerCase();
    const starred = low.replace(BRACED, (list) =>
      BRACE_LIST.test(list) ? "*" : list,
    );
    const wild = wildParts(`${low} ${starred}`);
    const dotglob = DOTGLOB.test(view);
    const reached = (text, part) =>
      text.includes(part) ||
      wild.some((glob) => globReaches(glob, part, dotglob));
    return (
      kitRisk(`${inside} ${view}`) ||
      KIT_FILES.some((name) => low.includes(name)) ||
      listed.some((parts) => parts.every((part) => reached(low, part))) ||
      engines.some((name) => reached(`${from}/ ${low}`, name))
    );
  }

  function textRisk(command, cwd, dialect) {
    const joined = command.replace(CONTINUATION, "");
    const unquoted = joined.replace(QUOTES, "");
    const bare = unquoted.replaceAll("\\", "").replaceAll("`", "");
    const slashed = unquoted.replaceAll("\\", "/").replaceAll("`", "");
    const views = [bare, slashed];
    const inside = relativePosix(workspace, cwd) ?? "";
    const [blanked, wide] = [SPANS, WIDE_SPANS].map((spans) =>
      spans
        .reduce((text, span) => text.replace(span, "_"), command)
        .replace(QUOTES, "")
        .replaceAll("\\", ""),
    );
    const joinedValues = joined
      .replace(PLAIN_VALUE, (_, name, quote, value) => {
        return name + value.replace(/[ \t]+/g, "_");
      })
      .replace(QUOTES, "")
      .replaceAll("\\", "");
    return (
      ENCODED_TEXT.some((pattern) => pattern.test(command)) ||
      views.some(
        (view) =>
          RISKY_TEXT.some((pattern) => pattern.test(view)) ||
          nameRisk(view, dialect),
      ) ||
      nameRisk(blanked, dialect) ||
      nameRisk(wide, dialect) ||
      commandRisk(joinedValues) ||
      argumentRisk(unquoted.replaceAll("\\", "")) ||
      argumentRisk(blanked) ||
      attachedCodeRisk(joined) ||
      [
        slashed,
        unquoted
          .replace(INNER_ESCAPE, "")
          .replaceAll("\\", "/")
          .replaceAll("`", ""),
      ].some((view) => pathRisk(view, cwd, inside))
    );
  }

  return (command, cwd, dialect) => {
    const readings = variableReadings(command, homedir);
    if (readings === null && unfilledWrite(command)) return true;
    return [command, ...(readings ?? [])].some((reading) => {
      const kept = reading.replace(KEPT_BREAK, "$1 $2");
      const texts = kept === reading ? [reading] : [reading, kept];
      return texts.some((text) => textRisk(text, cwd, dialect));
    });
  };
}
