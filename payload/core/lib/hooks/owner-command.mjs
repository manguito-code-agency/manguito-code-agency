import { shellName } from "./shell-flags.mjs";
import { programName } from "./wrappers.mjs";

export const PTY_LIBRARY =
  /\b(?:pty|openpty|forkpty|posix_openpt|ptmx|grantpt|pexpect|node-pty)\b|IO::Pty/i;
const TERMINAL_PROGRAMS = [
  ...["expect", "unbuffer", "socat", "tmux", "screen", "script", "winpty"],
  ...["zpty", "osascript", "zellij", "dtach", "faketty", "asciinema", "xterm"],
  ...["ghostty", "kitty", "alacritty", "wezterm", "foot", "gnome-terminal"],
  ...["konsole", "xfce4-terminal", "x-terminal-emulator", "tmate", "byobu"],
];
const SPAWNS_TERMINAL = new RegExp(
  String.raw`(?:system|popen|exec\w*|spawn\w*|run|call|check_output|Popen)\s*\(?\s*\[?\s*["'\`](?:${TERMINAL_PROGRAMS.join("|")})(?=["'\`\s])`,
);
const WRAPPING = new Set([
  ...["sudo", "doas", "setsid", "arch", "chronic", "systemd-run", "env"],
  ...["command", "exec", "nohup", "time", "nice", "timeout", "gtimeout"],
  ...["stdbuf", "caffeinate", "builtin"],
  ...["uv", "uvx", "poetry", "pipenv", "conda", "mise", "direnv", "bundle"],
  "launchctl",
]);
const RUNNERS = new Set([
  ...TERMINAL_PROGRAMS,
  ...["su", "runuser", "ssh", "watch", "at", "batch", "wt", "start"],
  ...["start-process", "saps", "trap", "alias", "&", "source", ".", "iex"],
  ...["invoke-expression", "invoke-command", "parallel", "flock", "crontab"],
]);
const STDIN_RUNNERS = new Set([
  ...["at", "batch", "iex", "invoke-expression", "socat", "crontab"],
]);
const CONTAINERS = new Set(["docker", "podman", "kubectl"]);
const CONTAINER_RUNS = new Set(["run", "exec"]);
const PACKAGE_RUNNERS = new Set(["npx", "npm", "pnpm", "yarn", "bunx"]);
const CALL_FLAGS = new Set(["-c", "--call"]);
const SHELL_READS = /^-[A-Za-z]*[cs]$/;
const RUNS_ON_OPEN =
  /\.(?:command|tool|sh)$|^(?:Terminal|iTerm|Ghostty|kitty|Alacritty|WezTerm)(?:\.app)?$/i;
const XARGS_VALUE_FLAGS = new Set(["-I", "-n", "-P", "-L", "-d", "-E", "-s"]);
const TEXT_RUNNER = /^(?:python[\d.]*|py|ruby|perl|node|bun|deno|php)$/;
const FIND_EXEC = /^-(?:exec|execdir|ok|okdir)$/;
const WORDS = /[\s"'`[\],{}]+/;
const ENDS = /[;|&()<>\n]+/g;
const END = ";";
const MANY_WORDS = /\s/;
const BRACED = /\$\{(\w+)\}/g;
const VARIABLE = /^\$(\w+)$/;
const VALUE_FLAGS = new Set(["--workspace", "--engine", "--repo", "--skill"]);
const PATH_ON = "--path=on";
const OWNER_HINT = /settings|path|permissions/i;
const LOUD = /^(?:permissions|notify|repos)|[$`\\*?]/;
const HELP = new Set(["--help", "-h"]);

function positionalAt(words, from) {
  let at = from;
  while (words[at]?.startsWith("-")) at += VALUE_FLAGS.has(words[at]) ? 2 : 1;
  return at;
}

const lastPathOn = (words) =>
  words.findLastIndex((word, at) => {
    const value = word.toLowerCase();
    return (
      value === PATH_ON ||
      (value === "--path" && words[at + 1]?.toLowerCase() === "on")
    );
  });

const OWNER_COMMANDS = {
  settings: (words, at) => {
    if (HELP.has(words[at + 1])) return false;
    const next = words[positionalAt(words, at + 1)]?.toLowerCase();
    return next === undefined || next === END || LOUD.test(next);
  },
  permissions: (words, at) =>
    words[positionalAt(words, at + 1)]?.toLowerCase() === "on",
  path: (words, at) =>
    words[positionalAt(words, at + 1)]?.toLowerCase() === "on",
  init: (words, at, pathOn) => pathOn > at,
};

function ownerFrom(words, from, pathOn) {
  const at = positionalAt(words, from);
  const command = words[at]?.toLowerCase() ?? "";
  if (!Object.hasOwn(OWNER_COMMANDS, command)) return false;
  return OWNER_COMMANDS[command](words, at, pathOn);
}

function wordsOf(texts) {
  return texts.flatMap((text) => {
    const words = text
      .replace(BRACED, "$$$1")
      .replace(ENDS, ` ${END} `)
      .split(WORDS)
      .filter((word) => word !== "");
    return MANY_WORDS.test(text) ? [...words, END] : words;
  });
}

function ownsWords(words, isKit, holds) {
  const pathOn = lastPathOn(words);
  return words.some((word, at) => {
    const cut = Math.max(word.lastIndexOf("="), word.indexOf(":")) + 1;
    const variable = word.match(VARIABLE)?.[1];
    const kit =
      isKit(word) ||
      isKit(word.slice(cut)) ||
      (variable !== undefined && holds(variable));
    return kit && ownerFrom(words, at + 1, pathOn);
  });
}

export function ownsCommand(texts, isKit, holds = () => false) {
  return ownsWords(wordsOf(texts), isKit, holds);
}

const argvWords = (words) =>
  words.flatMap((word) => (/\s/.test(word) ? [word] : wordsOf([word])));

function gitSettings(args) {
  return args
    .filter((_, at) => args[at - 1] === "-c")
    .map((value) => value.replaceAll("!", " "));
}

function textGroups(stage, words, fed) {
  const [first, ...args] = words;
  const name = first === undefined ? "" : programName(first);
  if (name === "git") return gitSettings(args).map((value) => [value]);
  const stdin = stage.words.includes("xargs") ? fed : [];
  return [
    [...stage.words, ...stdin],
    ...stage.bodies.map((body) => [body]),
    ...stage.redirects.map((redirect) => [redirect.target]),
  ];
}

function xargsCommand(args) {
  let at = 0;
  while (args[at]?.startsWith("-")) {
    at += XARGS_VALUE_FLAGS.has(args[at]) ? 2 : 1;
  }
  return args.slice(at);
}

const hasOperand = (args) => args.some((arg) => !arg.startsWith("-"));

function runsText(words, faked, isKit) {
  const [first, ...args] = words;
  if (first === undefined) return false;
  const name = programName(first);
  const runs = (rest) =>
    rest.length > 0 && (isKit(rest[0]) || runsText(rest, faked, isKit));
  if (RUNNERS.has(name)) return true;
  if (name === "git") return args.includes("-c");
  const starts = CONTAINERS.has(name)
    ? args.some((arg) => CONTAINER_RUNS.has(arg))
    : WRAPPING.has(name);
  if (starts) {
    return args.some(
      (arg, at) =>
        isKit(arg) ||
        (!WRAPPING.has(programName(arg)) &&
          runsText(args.slice(at), faked, isKit)),
    );
  }
  if (shellName(first) !== null) {
    return !hasOperand(args) || args.some((arg) => SHELL_READS.test(arg));
  }
  if (name === "find") {
    return args.some(
      (_, at) => FIND_EXEC.test(args[at - 1]) && runs(args.slice(at)),
    );
  }
  if (name === "xargs") return runs(xargsCommand(args));
  if (name === "open") return args.some((arg) => RUNS_ON_OPEN.test(arg));
  if (PACKAGE_RUNNERS.has(name)) {
    return (
      faked ||
      args.some((arg) => CALL_FLAGS.has(arg) || TERMINAL_PROGRAMS.includes(arg))
    );
  }
  return TEXT_RUNNER.test(name) && faked;
}

function readsStdin(words) {
  const [first, ...args] = words;
  if (first === undefined) return false;
  const name = programName(first);
  if (STDIN_RUNNERS.has(name)) return true;
  if (name === "tmux") return args.includes("load-buffer");
  if (name === "expect" || name === "osascript") return !hasOperand(args);
  if (shellName(first) !== null && name !== "su") {
    return !hasOperand(args) || args.includes("-s");
  }
  const behind = args.findIndex((arg) => !arg.startsWith("-"));
  return WRAPPING.has(name) && behind !== -1 && readsStdin(args.slice(behind));
}

export function runsOwnerCommand({
  stages,
  found,
  risky,
  isKit,
  holds,
  heldOwner,
}) {
  const texts = stages.flatMap((stage) => [
    ...stage.words,
    ...stage.bodies,
    ...stage.redirects.map((redirect) => redirect.target),
  ]);
  const held = stages.map((stage) => heldOwner(stage.words));
  if (!held.includes(true) && !texts.some((text) => OWNER_HINT.test(text))) {
    return false;
  }
  const fakes = (stage) =>
    risky ||
    [...stage.words, ...stage.bodies].some(
      (text) => PTY_LIBRARY.test(text) || SPAWNS_TERMINAL.test(text),
    );
  const takenLater = (at) =>
    found
      .slice(at + 1)
      .some(({ kind, words }) => kind !== "data" && readsStdin(words));
  const fed = [];
  return stages.some((stage, at) => {
    const { kind, words } = found[at];
    const mentions = (group) => ownsCommand(group, isKit, holds);
    const owns =
      held[at] ||
      (kind === "call"
        ? ownsWords(argvWords(words), isKit, holds)
        : textGroups(stage, words, fed).some(mentions));
    for (const word of stage.words.slice(1)) fed.push(word);
    if (!owns) return false;
    if (kind === "call") return true;
    if (kind === "unknown" && (risky || runsText(words, fakes(stage), isKit)))
      return true;
    return kind !== "shell" && takenLater(at);
  });
}
