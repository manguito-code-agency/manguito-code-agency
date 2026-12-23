import { leafName, meetsUnplainKit } from "./plain-call.mjs";
import { shellName } from "./shell-flags.mjs";
import { separatorsOf, splitPlain } from "./shell.mjs";
import { ASSIGNMENT, parseWrapper } from "./wrappers.mjs";

const QUOTES = /["'`]/g;
const SEPARATORS = /[;|&()<>{}\n\r]+/;
const BLANKS = /[\s[\],]+/;
const PREFIXES = new Set([
  "env",
  "sudo",
  "command",
  "exec",
  "nohup",
  "time",
  "nice",
  "builtin",
  "then",
  "do",
  "else",
  "if",
  "while",
  "!",
  "{",
]);
const MAX_WRAPPERS = 16;
const FED = /[|<$`]/;
const SHELL_FILE = /\.(?:ba|da|k|z)?sh$/i;
const ANSWERS = new Set(["allow", "refuse", "clear"]);
const INSTALLER_SCRIPT = "install.sh";
const INSTALLER_VERB = /^(?:update|--yes|-y)(?:\.\w+)?$/;
const PTY_PROGRAMS = new Set([
  "expect",
  "unbuffer",
  "socat",
  "zpty",
  "winpty",
  "tmux",
  "screen",
  "su",
  "runuser",
  "osascript",
  "start",
  "start-process",
]);
const PTY_FLAGGED = new Map([
  ["ssh", /^-(?=[a-z0-9]*t)[a-z0-9]+$/i],
  ["docker", /^(?:-(?=[a-z]*t)[a-z]+|--tty)$/i],
  ["podman", /^(?:-(?=[a-z]*t)[a-z]+|--tty)$/i],
  ["kubectl", /^(?:-(?=[a-z]*t)[a-z]+|--tty)$/i],
]);
const INSTALLER_ARGUMENT =
  /^(?:update|--yes|-y|--workspace|--harness)(?:[.=]|$)/;
const CONTAINERS = new Set(["docker", "podman", "kubectl"]);
const ACCOUNT_SWITCHES = new Set(["su", "runuser"]);
const LOCAL_HOST = /(?:^|@)(?:localhost|127\.0\.0\.1|::1)$/i;
const COMMAND_OPENERS = new Set(["-c", "/c", "-exec", "eval", "xargs"]);
const PTY_LIBRARY = /\b(?:pty|openpty|forkpty|pexpect|node-pty)\b|IO::Pty/i;
const PTY_LANGUAGE = /^(?:python[\d.]*|py|ruby|perl|node)(?:\.exe)?$/;
const TERMINAL_DEVICE = /^(?:\/dev\/(?:tty|pts\/|ptmx)|con(?:in|out)\$$)/i;
const KIT_PROGRAMS = new Set(["mca", "mca.mjs", "agency.mjs"]);
const KIT_SCRIPT_TAILS = ["mca.mjs", "agency.mjs"];
const KIT_HINT = /mca|agency|install\.sh|consent/i;
const WINDOWS_SUFFIX = /\.(?:bat|cmd|exe|ps1)$/;

export const FAKED_TERMINAL_ASK =
  "Guard: this command answers a skill's program question or fakes the terminal that answer needs. The answer is the owner's: run it in your own terminal, not through the agent.";

function leaf(token) {
  return token.split(/[\\/]/).pop().toLowerCase();
}

function endsInKitScript(token) {
  const lower = token.toLowerCase();
  return KIT_SCRIPT_TAILS.some((tail) => lower.endsWith(tail));
}

export function namesKit(token) {
  return (
    KIT_PROGRAMS.has(leaf(token).replace(WINDOWS_SUFFIX, "")) ||
    endsInKitScript(leaf(token)) ||
    token.toLowerCase().includes("manguito-code-agency")
  );
}

function answersConsent(tokens) {
  const cli = tokens.findIndex(endsInKitScript);
  if (cli === -1) return false;
  const after = tokens.slice(cli + 1).map((token) => token.toLowerCase());
  const consent = after.indexOf("consent");
  return consent !== -1 && after.slice(consent + 1).some((t) => ANSWERS.has(t));
}

export function tokensOf(text) {
  return text
    .replace(QUOTES, "")
    .split(SEPARATORS)
    .map((segment) => segment.split(BLANKS).filter((token) => token !== ""));
}

function commandAt(tokens) {
  return tokens.findIndex(
    (token) => !PREFIXES.has(token) && !token.includes("="),
  );
}

function behindWrappers(tokens, matches) {
  let words = tokens;
  for (let step = 0; step < MAX_WRAPPERS && words.length > 0; step += 1) {
    const at = commandAt(words);
    if (at !== -1 && matches(leaf(words[at]), words.slice(at + 1))) return true;
    const parsed = parseWrapper(words, ".", (_, folder) => folder);
    if (parsed !== null) words = parsed.rest;
    else if (PREFIXES.has(words[0]) || ASSIGNMENT.test(words[0])) {
      words = words.slice(1);
    } else return false;
  }
  return false;
}

const wrapsScript = (tokens) =>
  behindWrappers(tokens, (name) => name === "script");

export function pipelines(text) {
  const segments = splitPlain(text);
  const after = separatorsOf(segments);
  const units = [];
  let unit = "";
  segments.forEach((segment, at) => {
    unit += segment;
    if (after[at] === "|") {
      unit += " | ";
      return;
    }
    units.push(unit);
    unit = "";
  });
  return unit === "" ? units : [...units, unit];
}

function runsShell(token) {
  if (leaf(token) === "script") return false;
  return shellName(token) !== null || SHELL_FILE.test(token);
}

function scriptReachesKit(text) {
  const namedIn = (part) => tokensOf(part).some(reachesKit);
  let whole = null;
  const namedAnywhere = () => (whole ??= namedIn(text));
  return pipelines(text).some((unit) => {
    const segments = tokensOf(unit);
    if (!segments.some(wrapsScript)) return false;
    const unseen =
      FED.test(unit) || segments.some((tokens) => tokens.some(runsShell));
    return unseen ? namedAnywhere() : namedIn(unit);
  });
}

function runsInstaller(tokens) {
  return (
    tokens.some((token) => leaf(token) === INSTALLER_SCRIPT) &&
    tokens.some((token) => INSTALLER_VERB.test(token))
  );
}

function reachesKit(tokens) {
  return tokens.some(namesKit) || runsInstaller(tokens);
}

function flagFinder(tokens) {
  const last = new Map();
  return (name, at) => {
    const flag = PTY_FLAGGED.get(name);
    if (flag === undefined) return false;
    if (!last.has(name)) {
      last.set(
        name,
        tokens.findLastIndex((token) => flag.test(token)),
      );
    }
    return last.get(name) > at;
  };
}

function runsPty(tokens) {
  const flaggedAfter = flagFinder(tokens);
  const named = (name, at) => {
    const program = name.replace(WINDOWS_SUFFIX, "");
    return PTY_PROGRAMS.has(program) || flaggedAfter(program, at);
  };
  return (
    behindWrappers(tokens, (name, rest) =>
      named(name, tokens.length - rest.length - 1),
    ) ||
    tokens.some(
      (token, at) =>
        COMMAND_OPENERS.has(tokens[at - 1]) && named(leaf(token), at),
    )
  );
}

function barelyInstalls(tokens) {
  return tokens.some(
    (token, at) =>
      leafName(token) === INSTALLER_SCRIPT &&
      (at + 1 === tokens.length || INSTALLER_ARGUMENT.test(tokens[at + 1])),
  );
}

function runsElsewhere(segments) {
  const words = segments.flat();
  const local = words.some((word) => LOCAL_HOST.test(word));
  return words.some((word, at) => {
    const name = leaf(word);
    if (CONTAINERS.has(name)) return true;
    if (name === "ssh") return !local;
    if (!ACCOUNT_SWITCHES.has(name)) return false;
    let next = at + 1;
    while (words[next]?.startsWith("-")) next += 1;
    return words[next] !== undefined && !words[next].startsWith("$");
  });
}

function fakesAroundInstaller(text) {
  const units = pipelines(text).map(tokensOf);
  const installs = units.some(
    (segments) => segments.some(barelyInstalls) && !runsElsewhere(segments),
  );
  if (!installs) return false;
  const segments = units.flat();
  const words = segments.flat();
  const viaLibrary =
    PTY_LIBRARY.test(text) &&
    words.some((word) => PTY_LANGUAGE.test(leaf(word)));
  return (
    viaLibrary ||
    words.some((word) => TERMINAL_DEVICE.test(word)) ||
    segments.some((tokens) => runsPty(tokens) || wrapsScript(tokens))
  );
}

function fakesInSegment(tokens) {
  if (!reachesKit(tokens)) return false;
  const flagged = tokens.some((token) =>
    token.toLowerCase().startsWith("--allow-scripts"),
  );
  return flagged || answersConsent(tokens);
}

export function fakesOwnerTerminal(command) {
  const bare = command.replaceAll("\\", "");
  if (!KIT_HINT.test(bare.replace(QUOTES, ""))) return false;
  if (meetsUnplainKit(command)) return true;
  for (const text of new Set([bare, command.replaceAll("\\", "/")])) {
    if (
      scriptReachesKit(text) ||
      fakesAroundInstaller(text) ||
      tokensOf(text).some(fakesInSegment)
    ) {
      return true;
    }
  }
  return false;
}
