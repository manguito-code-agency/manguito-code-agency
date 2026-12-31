import { commandUnits } from "./command-units.mjs";
import { KIT_PROGRAMS, KIT_SCRIPTS } from "./kit-names.mjs";
import { ownsCommand, runsOwnerCommand } from "./owner-command.mjs";
import { isGatedSkill } from "../state/program-consent.mjs";
import { commandOperands, shellName } from "./shell-flags.mjs";
import { ASSIGNMENT, parseWrapper, programName } from "./wrappers.mjs";

const PACKAGE = "manguito-code-agency";
const INSTALLER = "install.sh";
const KIT_VARIABLE = "MCA";
const VERB = /^(?:init|update|--yes|-y)(?:\.\w+)?$/;
const ANSWERS = new Set(["allow", "refuse", "clear"]);
const HARMLESS_OPTIONS = /^(?:\$env:)?NODE_OPTIONS=--max-old-space-size=\d+$/i;
const UNSET_PATTERN = /^-[a-z]*m|[$`*?[{]/i;
const AWK_PROGRAMS = new Set(["awk", "gawk", "mawk", "nawk"]);
const AWK_VALUE_FLAG = new Set(["-F", "-v"]);
const AWK_ACTS = /system|getline|[|>@]|ENVIRON/;
const SHELL_EXPANSION = /\$(?!(?:NF|NR)\b)[{(a-z_]|`/i;
const XARGS_FLAG = /^-(?:[0rt]+|n\d+)$/;
const XARGS_READERS = new Set([
  "cat",
  "egrep",
  "fgrep",
  "grep",
  "head",
  "ls",
  "stat",
  "tail",
  "wc",
]);
const PARTS = /[\s"'`[\],;|&()<>{}]+/;
const PATH_LIKE = /^(?:[./~]|[a-z]:\/)/i;
const PACKAGE_RUNNERS = new Set(["npx", "npm", "pnpm", "bunx", "yarn"]);
const KEYWORDS = new Set([
  "then",
  "do",
  "else",
  "elif",
  "if",
  "while",
  "until",
  "!",
  "{",
  "}",
  "fi",
  "done",
]);
const ASSIGNING = /^(?:\$env:)?[A-Za-z_]\w*=/i;
const HARMLESS_WRAPPERS = new Set([
  "env",
  "command",
  "exec",
  "nohup",
  "time",
  "nice",
  "timeout",
  "gtimeout",
  "stdbuf",
  "caffeinate",
  "builtin",
]);
const CLEARS_ENVIRONMENT = {
  env: /^(?:-|-[0v]*i.*|--ignore-env.*)$/,
  exec: /^-[al]*c/,
};
const MAX_WRAPPERS = 16;
const NODE_FLAG =
  /^(?:--no-warnings|--no-deprecation|--max-old-space-size=\d+)$/;
const RUNNER_FLAG =
  /^(?:-y|-q|--yes|--quiet|--silent|--prefer-offline|--prefer-online|--offline|--no-install|--no|--ignore-scripts|--package=.*)$/;
const RUNNER_VALUE_FLAG = new Set(["-p", "--package"]);
const RUNNER_VERBS = {
  npm: new Set(["exec", "x"]),
  pnpm: new Set(["dlx", "exec"]),
  yarn: new Set(["dlx", "exec"]),
};
const FOLDER_FLAG = new Set(["-C", "--dir"]);
const SHELL_FLAG = /^-[A-Za-z]+$/;
const POWERSHELL_FLAG = /^-(?:noprofile|nologo|noninteractive|nop)$/i;
const POWERSHELL_COMMAND = /^-(?:c|command)$/i;
const DATA = new Set([
  ...[
    "echo",
    "printf",
    "cat",
    "type",
    "yes",
    "true",
    "false",
    ":",
    "test",
    "[",
  ],
  ...["grep", "egrep", "fgrep", "rg", "findstr", "head", "tail", "sed", "sort"],
  ...["uniq", "wc", "cut", "tr", "nl", "fold", "column", "jq", "diff", "less"],
  ...["more", "tee", "ls", "dir", "pwd", "stat", "readlink", "realpath"],
  ...["dirname", "basename", "which", "where", "man", "shellcheck", "find"],
  ...["cd", "pushd", "popd", "set-location", "push-location", "pop-location"],
  ...["mkdir", "rm", "cp", "mv", "ln", "touch", "chmod", "git", "gh", "curl"],
  ...["wget", "export", "unset", "set", "setlocal", "exit", "return", "sleep"],
  ...["wait", "date", "select-object", "select-string", "out-string"],
  ...["out-file", "out-host", "tee-object", "measure-object", "remove-item"],
  ...["write-host", "write-output", "get-content", "test-path"],
]);
const ENVIRONMENT_BUILTINS = new Set(["export", "unset", "set", "remove-item"]);
const COPIES = new Set(["tee", "cp", "mv", "ln", "out-file", "tee-object"]);
const FETCHES = new Set(["curl", "wget"]);
const OUTPUT_FLAG = /^(?:-[A-Za-z]*[oO]|--output(?:=.*)?|--remote-name)$/;
const WRITE_REDIRECTS = new Set([">", ">>", ">|", "&>", "&>>"]);
const DEVICE = /^(?:\/dev\/(?:tty|pts\/|ptmx)|con(?:in|out)\$$)/i;
const BARE_EXPANSION = /^(?:\$\{?\w+\}?|\$\(.*\)|`.*`)$/s;
const MARKER =
  /CLAUDE_CODE_(?:CHILD_SESSION|SESSION_ID)|ANTIGRAVITY_(?:AGENT|CONVERSATION_ID)/i;
const LOADER =
  /^(?:\$env:NODE_OPTIONS(?:$|\+?=.)|(?:NODE_OPTIONS|BASH_ENV|LD_PRELOAD|DYLD_\w+)\+?=.)/i;
const FAKED_TTY = /isTTY/;
const VARIABLE = /\$(?:\{(\w+)\}|(\w+))/g;
const MAX_INNER = 4;
const MAX_UNITS = 20000;
const FD_NUMBER = /^[\d-]+$/;
const SUBSTITUTED = /^(?:\$\(|`)/;

export function leafName(token) {
  return token.slice(token.lastIndexOf("/") + 1).toLowerCase();
}

function packageName(token) {
  const hash = token.indexOf("#");
  let spec = hash === -1 ? token : token.slice(0, hash);
  let end = spec.length;
  while (end > 0 && spec[end - 1] === "/") end -= 1;
  spec = leafName(spec.slice(0, end));
  const version = spec.indexOf("@", 1);
  if (version !== -1) spec = spec.slice(0, version);
  return spec.endsWith(".git") ? spec.slice(0, -4) : spec;
}

function namesProgram(token) {
  const name = programName(token);
  return KIT_PROGRAMS.has(name) || KIT_SCRIPTS.some((s) => name.endsWith(s));
}

function namesTarget(token, throughRunner) {
  if (namesProgram(token)) return true;
  if (packageName(token) !== PACKAGE) return false;
  return throughRunner || !PATH_LIKE.test(token);
}

function addParts(parts, text) {
  for (const piece of text.split(PARTS)) {
    if (piece === "") continue;
    parts.push(piece);
    if (/[:=]/.test(piece)) {
      for (const half of piece.split(/[:=]/)) parts.push(half);
    }
  }
}

function partsOf(texts) {
  const parts = [];
  for (const text of texts) {
    addParts(parts, text);
    if (text.includes("/")) addParts(parts, text.replaceAll("/", ""));
  }
  return parts;
}

function textsOf(stage) {
  return [
    ...stage.words,
    ...stage.bodies,
    ...stage.redirects.map((redirect) => redirect.target),
  ];
}

function runnerTarget(name, args) {
  let at = 0;
  const verbs = RUNNER_VERBS[name];
  if (verbs !== undefined) {
    while (FOLDER_FLAG.has(args[at])) at += 2;
    while (RUNNER_FLAG.test(args[at] ?? "")) at += 1;
    if (!verbs.has(args[at])) return null;
    at += 1;
  }
  while (at < args.length) {
    if (RUNNER_VALUE_FLAG.has(args[at])) at += 2;
    else if (RUNNER_FLAG.test(args[at]) || args[at] === "--") at += 1;
    else return args[at];
  }
  return null;
}

function shellStage(shell, args, fedInstaller) {
  const operands = commandOperands(args, shell);
  if (operands.length > 0) {
    const [at] = operands;
    const plain = args.slice(0, at).every((arg) => SHELL_FLAG.test(arg));
    return plain && at === args.length - 1 ? { inner: args[at] } : "unknown";
  }
  let at = 0;
  let checks = false;
  while (SHELL_FLAG.test(args[at] ?? "") && !args[at].includes("s")) {
    if (args[at].includes("n")) checks = true;
    at += args[at].endsWith("o") ? 2 : 1;
  }
  if (checks) return "data";
  const file = args[at];
  if (file !== undefined && leafName(file) === INSTALLER) return "call";
  const piped = file === undefined || file === "-s";
  return piped && fedInstaller ? "call" : "unknown";
}

function interpreterStage(name, args) {
  if (name === "cmd") {
    const at = args.findIndex((arg) => /^\/c$/i.test(arg));
    const plain = args.slice(0, at).every((arg) => /^\/[dsq]$/i.test(arg));
    if (at === -1 || !plain) return "unknown";
    return { inner: args.slice(at + 1).join(" ") };
  }
  const at = args.findIndex((arg) => POWERSHELL_COMMAND.test(arg));
  const plain = args.slice(0, at).every((arg) => POWERSHELL_FLAG.test(arg));
  if (at === -1 || !plain) return "unknown";
  return { inner: args.slice(at + 1).join(" ") };
}

function dataStage(name, args) {
  if (name === "find" && args.some((arg) => /^-(?:exec|ok)/.test(arg))) {
    return "unknown";
  }
  const configures = (arg, at) => args[at - 1] === "-c" && /\s/.test(arg);
  if (name === "git" && args.some(configures)) {
    return "unknown";
  }
  return "data";
}

function searchingAwk(args) {
  let at = 0;
  while (args[at]?.startsWith("-") && args[at] !== "--") {
    const flag = args[at].slice(0, 2);
    if (!AWK_VALUE_FLAG.has(flag)) return false;
    at += args[at] === flag ? 2 : 1;
  }
  if (args[at] === "--") at += 1;
  if (args.some((arg) => SHELL_EXPANSION.test(arg))) return false;
  return args[at] !== undefined && !AWK_ACTS.test(args[at]);
}

function readingXargs(args) {
  let at = 0;
  while (XARGS_FLAG.test(args[at] ?? "") || args[at] === "-n") {
    at += args[at] === "-n" ? 2 : 1;
  }
  return XARGS_READERS.has(args[at]);
}

function programStage(words, known) {
  const [first, ...args] = words;
  if (first === `$${KIT_VARIABLE}` || first === `\${${KIT_VARIABLE}}`) {
    return "call";
  }
  if (first.startsWith("$") && known.vars.has(first.replace(/[${}]/g, ""))) {
    return "call";
  }
  const name = programName(first);
  if (KIT_PROGRAMS.has(name) || name === INSTALLER) return "call";
  if (name === "node") {
    const file = args.find((arg) => !NODE_FLAG.test(arg));
    if (file === "-v" || file === "--version") return "data";
    if (file === undefined) return "unknown";
    const held = known.vars.has(file.replace(/[${}]/g, ""));
    return held || namesProgram(file) ? "call" : "unknown";
  }
  if (PACKAGE_RUNNERS.has(name)) {
    const target = runnerTarget(name, args);
    return target !== null && namesTarget(target, true) ? "call" : "unknown";
  }
  if (name === "eval") return { inner: args.join(" ") };
  if (["cmd", "powershell", "pwsh"].includes(name)) {
    return interpreterStage(name, args);
  }
  const shell = shellName(first);
  if (shell !== null && !["su", "runuser", "script"].includes(shell)) {
    return shellStage(shell, args, known.fedInstaller);
  }
  if (AWK_PROGRAMS.has(name) && searchingAwk(args)) return "data";
  if (name === "xargs" && readingXargs(args)) return "data";
  return DATA.has(name) ? dataStage(name, args) : "unknown";
}

function classify(stage, known) {
  let words = stage.words;
  let at = 0;
  while (
    at < words.length &&
    (KEYWORDS.has(words[at]) || ASSIGNING.test(words[at]))
  ) {
    at += 1;
  }
  words = words.slice(at);
  const out = { kind: "data", words, wrapped: false, clears: false };
  for (let step = 0; step < MAX_WRAPPERS && words.length > 0; step += 1) {
    const name = programName(words[0]);
    if (!HARMLESS_WRAPPERS.has(name)) break;
    const spelled =
      name === "gtimeout" ? ["timeout", ...words.slice(1)] : words;
    const parsed = parseWrapper(spelled, ".", (_, folder) => folder);
    if (parsed === null) break;
    const options = words.slice(1, words.length - parsed.rest.length);
    out.wrapped = true;
    out.clears ||= options.some((word) => CLEARS_ENVIRONMENT[name]?.test(word));
    if (
      parsed.unknown ||
      parsed.asks.length > 0 ||
      parsed.nested.length > 0 ||
      parsed.writes.length > 0
    ) {
      return { ...out, kind: "unknown", words };
    }
    words = parsed.rest;
    while (words.length > 0 && ASSIGNMENT.test(words[0])) {
      words = words.slice(1);
    }
  }
  out.words = words;
  if (words.length === 0) return out;
  const found = programStage(words, known);
  if (typeof found === "string") return { ...out, kind: found };
  return { ...out, kind: "shell", inner: found.inner };
}

function assignmentsOf(stage) {
  const [first] = stage.words;
  if (first === undefined) return [];
  const builtin = ["export", "alias", "set", "local", "declare"].includes(
    first,
  );
  const alias = first === "alias";
  const found = [];
  for (const word of builtin ? stage.words.slice(1) : stage.words) {
    if (!ASSIGNING.test(word)) {
      if (builtin || !KEYWORDS.has(word)) break;
      continue;
    }
    const equals = word.indexOf("=");
    const name = word.slice(0, equals).replace(/^\$env:/i, "");
    found.push({ name, value: word.slice(equals + 1), alias });
  }
  return found;
}

function loads(text) {
  return LOADER.test(text) && !HARMLESS_OPTIONS.test(text);
}

function unsetsByPattern(name, args) {
  const drops = name === "unset" || (name === "export" && args.includes("-n"));
  return drops && args.some((arg) => UNSET_PATTERN.test(arg));
}

function riskyStage(stage, found) {
  const targets = stage.redirects.map((redirect) => redirect.target);
  const assigned = assignmentsOf(stage);
  const reads = stage.redirects.some(
    ({ op, target }) => op.startsWith("<") && BARE_EXPANSION.test(target),
  );
  const [first] = found.words;
  const name = first === undefined ? "" : programName(first);
  const inspected =
    found.kind !== "data" ||
    found.wrapped ||
    ENVIRONMENT_BUILTINS.has(name) ||
    (name === "printf" && found.words[1] === "-v");
  const words = inspected ? stage.words : [];
  return (
    found.clears ||
    reads ||
    unsetsByPattern(name, found.words.slice(1)) ||
    targets.some((target) => DEVICE.test(target)) ||
    assigned.some(({ value }) => DEVICE.test(value)) ||
    assigned.some(({ name: key, value }) => {
      return value !== "" && loads(`${key}=${value}`);
    }) ||
    assigned.some(({ name: key }) => MARKER.test(key)) ||
    words.some(
      (word) =>
        MARKER.test(word) ||
        FAKED_TTY.test(word) ||
        (loads(word) && name !== "unset") ||
        DEVICE.test(word),
    )
  );
}

function writtenBy(stage, found) {
  if (found.kind !== "data") return [];
  const written = stage.redirects
    .filter(({ op }) => WRITE_REDIRECTS.has(op))
    .map((redirect) => redirect.target);
  const [first, ...args] = found.words;
  if (first === undefined) return written;
  const name = programName(first);
  if (COPIES.has(name)) {
    written.push(...args.slice(-1));
    if (name === "tee") written.push(...args);
  }
  if (FETCHES.has(name)) {
    const at = args.findIndex((arg) => OUTPUT_FLAG.test(arg));
    if (at !== -1) written.push(...args.slice(at));
  }
  return written;
}

function fileKey(word) {
  const name = leafName(word);
  return name === "null" ||
    name === "." ||
    name === ".." ||
    FD_NUMBER.test(name)
    ? ""
    : name;
}

function variablesIn(texts) {
  const names = [];
  for (const text of texts) {
    for (const match of text.matchAll(VARIABLE)) {
      names.push(match[1] ?? match[2]);
    }
  }
  return names;
}

function answersIn(parts) {
  const at = parts.indexOf("consent");
  if (at === -1) return false;
  const after = parts.includes("xargs") ? parts : parts.slice(at + 1);
  return after.some((part) => ANSWERS.has(part));
}

function runsVariable({ words }) {
  const [first, ...args] = words;
  if (first === undefined) return false;
  if (first.startsWith("$")) return true;
  return programName(first) === "node" && args[0]?.startsWith("$") === true;
}

function judgeUnit(unit, state) {
  const texts = unit.stages.flatMap(textsOf);
  const parts = partsOf(texts);
  const throughRunner = parts.some((part) =>
    PACKAGE_RUNNERS.has(programName(part)),
  );
  const installer =
    state.context && parts.some((part) => leafName(part) === INSTALLER);
  const stored =
    state.written.size > 0 &&
    parts.some((part) => state.written.has(fileKey(part)));
  const used = variablesIn(texts);
  const held = used.flatMap((name) => state.vars.get(name) ?? []);
  const answers =
    answersIn(parts.map((part) => part.toLowerCase())) ||
    held.some((value) => value.answers);
  const gated =
    answers &&
    parts.some((part) => isGatedSkill(part)) &&
    unit.stages.some(runsVariable);
  const named =
    gated ||
    installer ||
    stored ||
    held.length > 0 ||
    used.includes(KIT_VARIABLE) ||
    parts.some((part) => namesTarget(part, throughRunner));

  let fedInstaller = false;
  const found = unit.stages.map((stage) => {
    const result = classify(stage, {
      vars: state.vars,
      fedInstaller,
    });
    const texts = partsOf(textsOf(stage));
    fedInstaller ||= texts.some((part) => leafName(part) === INSTALLER);
    return result;
  });
  const onlyData = found.every((one) => one.kind === "data");
  const verb = installer
    ? !onlyData
    : parts.some((part) => VERB.test(part)) ||
      held.some((value) => value.verb) ||
      (stored && !onlyData);
  const loose = !onlyData && held.some((value) => value.loose);
  const plain =
    !loose &&
    found.every((one) => one.kind !== "unknown") &&
    unit.stages.every((stage) => !stage.live);
  const inner = found.filter((one) => one.kind === "shell").map((o) => o.inner);
  const risky = unit.stages.some((stage, at) => riskyStage(stage, found[at]));
  const writes = named
    ? unit.stages.flatMap((stage, at) => writtenBy(stage, found[at]))
    : [];
  const assigned = unit.stages
    .flatMap(assignmentsOf)
    .filter(({ value }) => !SUBSTITUTED.test(value));
  const answering =
    named &&
    answers &&
    found.some((one) => one.kind !== "data" && one.kind !== "shell");
  const owning = runsOwnerCommand({
    stages: unit.stages,
    found,
    risky,
    isKit: (word) => namesTarget(word, throughRunner),
    holds: (name) => name === KIT_VARIABLE || state.vars.has(name),
    heldOwner: (texts) =>
      variablesIn(texts).some((name) => state.vars.get(name)?.owner),
  });
  return {
    named,
    owning,
    verb,
    answers,
    answering,
    plain,
    inner,
    risky,
    writes,
    assigned,
  };
}

function heldValue(value, vars) {
  const parts = partsOf([value]);
  const runner = parts.some((part) => PACKAGE_RUNNERS.has(programName(part)));
  if (!parts.some((part) => namesTarget(part, runner))) return null;
  const { units, broken } = commandUnits(value);
  const loose =
    broken ||
    units.some((unit) =>
      unit.stages.some(
        (stage) =>
          classify(stage, { vars, fedInstaller: false }).kind === "unknown",
      ),
    );
  return {
    loose,
    verb: parts.some((part) => VERB.test(part)),
    answers: answersIn(parts),
    owner: ownsCommand([value], (word) => namesTarget(word, runner)),
  };
}

export function meetsUnplainKit(command) {
  const state = {
    context: command.toLowerCase().includes(PACKAGE),
    vars: new Map(),
    written: new Set(),
  };
  const first = commandUnits(command);
  const queue = first.units.map((unit) => ({ unit, depth: 0 }));
  let broken = first.broken;
  let answerable = false;
  let risky = false;
  let unread = false;
  const enqueue = (text, depth) => {
    if (depth > MAX_INNER || queue.length > MAX_UNITS) {
      unread = true;
      return;
    }
    const next = commandUnits(text);
    broken ||= next.broken;
    for (const unit of next.units) queue.push({ unit, depth });
  };

  for (let at = 0; at < queue.length; at += 1) {
    const { unit, depth } = queue[at];
    const judged = judgeUnit(unit, state);
    risky ||= judged.risky;
    if (judged.answering || judged.owning) return true;
    if (judged.named && judged.verb && !judged.plain) return true;
    answerable ||= judged.named && (judged.verb || judged.answers);
    for (const target of judged.writes) {
      const key = fileKey(target);
      if (key !== "") state.written.add(key);
    }
    for (const { name, value, alias } of judged.assigned) {
      const held = heldValue(value, state.vars);
      if (held === null) continue;
      state.vars.set(name, held);
      risky ||= alias && held.loose;
    }
    for (const text of judged.inner) enqueue(text, depth + 1);
  }
  return answerable && (risky || broken || unread);
}
