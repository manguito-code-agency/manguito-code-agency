import { shellName } from "./shell-flags.mjs";
import { splitPlain, splitSegments } from "./shell.mjs";
import { namesKit, pipelines, tokensOf } from "./faked-terminal.mjs";
import { readSubstitutions } from "./substitutions.mjs";

const CHANGES = new Set(["add", "update", "remove"]);
const VALUE_FLAGS = new Set(["--workspace", "--engine", "--plugin-config"]);
const PLUGIN_FLAG = /^--(plugins|trust-plugin)(=|$)/;
const PRINTERS = new Set([
  "cat",
  "code",
  "cp",
  "echo",
  "gh",
  "git",
  "grep",
  "head",
  "less",
  "ls",
  "prettier",
  "printf",
  "rg",
  "sed",
  "tail",
]);
const LAUNCHERS = new Set(["bunx", "npm", "npx", "pnpm", "yarn"]);
const LAUNCHER_WORDS = new Set(["dlx", "exec", "run"]);
const LEADING = /^(?:then|do|else|if|while|!|\{)$|^\w+=/;
const FIND_RUNS = /^-(?:exec|execdir|ok|okdir)$/;
const INSTALL_SCRIPT = /(^|[\\/])install\.sh$/i;
const KIT_VARIABLE = /^\$MCA$/;
const BRACED = /\$\{(\w+)\}/g;
const KIT_DEFAULTED = /\$\{MCA:?[-?][^{}()$`\r\n]*\}/g;
const CONTINUATIONS = [/[\\`^]\r?\n/g, /\\\r?\n/g, /[`^]\r?\n/g];
const QUOTED = /'[^']*'|"(?:\\.|[^"\\])*"/g;
const GROUP = /(?<![$<>\\])\(/;
const MAX_NESTING = 3;

export const PLUGIN_COMMAND_ASK =
  "Guard: this command installs, updates or removes a plugin, which adds or takes away code that runs on this computer. That is the owner's choice: confirm it, or run it in your own terminal.";

const leaf = (token) => token.split(/[\\/]/).pop().toLowerCase();
const runsShell = (tokens) => tokens.some((token) => shellName(token) !== null);
const flagged = (tokens) => tokens.some((token) => PLUGIN_FLAG.test(token));
const readText = (text) => readSubstitutions(text, () => {});

function isPositional(tokens, at) {
  return !tokens[at].startsWith("-") && !VALUE_FLAGS.has(tokens[at - 1]);
}

function changesPlugins(tokens) {
  let named = false;
  let namedSinceWord = false;
  let namedSincePlugin = false;
  let verbNext = false;
  for (const [at, token] of tokens.entries()) {
    if (isPositional(tokens, at)) {
      const word = token.toLowerCase();
      if (verbNext && CHANGES.has(word)) return true;
      if (namedSinceWord && word === "plugins") return true;
      verbNext = namedSincePlugin && word === "plugin";
      namedSinceWord = false;
      if (word === "plugin") namedSincePlugin = false;
    }
    if (named && PLUGIN_FLAG.test(token)) return true;
    if (KIT_VARIABLE.test(token) || namesKit(token)) {
      named = namedSinceWord = namedSincePlugin = true;
    }
  }
  return false;
}

function onlyReads(part) {
  if (GROUP.test(part.replace(QUOTED, ""))) return false;
  const tokens = tokensOf(part).find((segment) => segment.length > 0);
  if (tokens === undefined) return true;
  const at = tokens.findIndex((token) => !LEADING.test(token));
  if (at === -1) return false;
  let name = leaf(tokens[at]);
  if (LAUNCHERS.has(name)) {
    const next = tokens
      .slice(at + 1)
      .find((token) => !token.startsWith("-") && !LAUNCHER_WORDS.has(token));
    name = leaf(next ?? "");
  }
  if (name === "find") return !tokens.some((token) => FIND_RUNS.test(token));
  return PRINTERS.has(name);
}

function livePieces(part, fed) {
  if (fed || !onlyReads(part)) return [part];
  return splitSegments(part).filter((piece) => !onlyReads(piece));
}

function liveSegments(text) {
  return pipelines(text).map((unit) => {
    const fed = tokensOf(unit).some(runsShell);
    return splitPlain(unit)
      .flatMap((part) => livePieces(part, fed))
      .flatMap(tokensOf);
  });
}

function runsInstaller(segments) {
  const words = segments.flat();
  const installer = words.some(
    (token) => INSTALL_SCRIPT.test(token) || namesKit(token),
  );
  const run = segments.some(
    (tokens) => runsShell(tokens) || INSTALL_SCRIPT.test(tokens[0] ?? ""),
  );
  return installer && run && flagged(words);
}

function spellings(text) {
  const named = [text, text.replace(KIT_DEFAULTED, "$$MCA")].flatMap((form) => {
    const plain = form.replace(BRACED, "$$$1");
    return [plain.replaceAll("\\", ""), plain.replaceAll("\\", "/")];
  });
  return [...new Set(named)];
}

function changesPluginsIn(text) {
  return spellings(text).some((variant) => {
    const units = liveSegments(variant);
    return (
      runsInstaller(units.flat()) ||
      units.some((segments) => segments.some(changesPlugins))
    );
  });
}

function everyCommandReads(text, depth, reads) {
  const { unquoted, bodies } = readText(text);
  return (
    depth < MAX_NESTING &&
    pipelines(unquoted).flatMap(splitPlain).every(reads) &&
    bodies.every((body) => everyCommandReads(body, depth + 1, reads))
  );
}

const piecesRead = (part) => splitSegments(part).every(onlyReads);

function textsToJudge(form, depth) {
  const { spoken, unquoted } = readText(form);
  if (!everyCommandReads(form, depth, onlyReads)) return [spoken];
  return everyCommandReads(form, depth, piecesRead)
    ? [unquoted]
    : [unquoted, spoken];
}

export function changesPluginsByCommand(command, depth = 0) {
  const joined = CONTINUATIONS.map((mark) => command.replace(mark, ""));
  return [...new Set([command, ...joined])].some((form) => {
    const { bodies } = readText(form);
    return (
      textsToJudge(form, depth).some(changesPluginsIn) ||
      (depth < MAX_NESTING &&
        bodies.some((body) => changesPluginsByCommand(body, depth + 1)))
    );
  });
}
