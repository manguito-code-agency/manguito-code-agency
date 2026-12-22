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
const KIT_PROGRAMS = new Set(["mca", "mca.mjs", "agency.mjs"]);
const KIT_SCRIPT_TAILS = ["mca.mjs", "agency.mjs"];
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

function runsScript(tokens) {
  const index = tokens.findIndex(
    (token) => !PREFIXES.has(token) && !token.includes("="),
  );
  return index !== -1 && leaf(tokens[index]) === "script";
}

function wrapsScript(tokens) {
  let words = tokens;
  for (let step = 0; step < MAX_WRAPPERS && words.length > 0; step += 1) {
    if (runsScript(words)) return true;
    const parsed = parseWrapper(words, ".", (_, folder) => folder);
    if (parsed !== null) words = parsed.rest;
    else if (PREFIXES.has(words[0]) || ASSIGNMENT.test(words[0])) {
      words = words.slice(1);
    } else return false;
  }
  return false;
}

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
  const namedIn = (part) =>
    tokensOf(part).some((tokens) => tokens.some(namesKit));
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

function fakesInSegment(tokens) {
  if (!tokens.some(namesKit)) return false;
  const flagged = tokens.some((token) =>
    token.toLowerCase().startsWith("--allow-scripts"),
  );
  return flagged || answersConsent(tokens);
}

export function fakesOwnerTerminal(command) {
  for (const text of [
    command.replaceAll("\\", ""),
    command.replaceAll("\\", "/"),
  ]) {
    if (scriptReachesKit(text) || tokensOf(text).some(fakesInSegment)) {
      return true;
    }
  }
  return false;
}
