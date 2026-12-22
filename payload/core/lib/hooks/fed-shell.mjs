import { commandOperands, inlineCommands, shellName } from "./shell-flags.mjs";
import {
  redirectTargets,
  splitPlain,
  stripReadings,
  tokenizeFloor,
} from "./shell.mjs";
import { WRITER_NAMES, editsInPlace, programName } from "./wrappers.mjs";

const POSITIONAL = /\$(?:[@*0-9]|\{[#!]?[@*0-9])/;
const IMPLICIT_LOOP = /\bfor\s+[A-Za-z_]\w*\s*(?:;|\n|do\b)/;
const NO_EXEC = /^-[a-zA-Z]*n/;
const COMMAND_FLAG = /^-[a-zA-Z]*c/;
const OPERAND = /^[^-+]/;
const RUNNERS = new Set(["eval", "source", "."]);
const MAX_MARKS = 8;

const FED_SHELL =
  "Guard: xargs hands a shell input the guard cannot see, and the shell runs or writes with it. Confirm it by hand.";

function usesInput(text, marks) {
  return POSITIONAL.test(text) || marks.some((mark) => text.includes(mark));
}

function isWriter(word) {
  const name = programName(word);
  return (
    WRITER_NAMES.has(name) ||
    word === "-delete" ||
    RUNNERS.has(name) ||
    shellName(word) !== null
  );
}

function editsWithSed(tokens) {
  const sed = tokens.findIndex((word) => programName(word) === "sed");
  return sed !== -1 && editsInPlace(tokens.slice(sed + 1));
}

function segmentActsOnInput(segment, marks) {
  return tokenizeFloor(segment).some((tokens) => {
    const lead = stripReadings(tokens, ".", undefined, { floor: true })[0];
    const first = lead.tokens[0] ?? "";
    if (usesInput(first, marks)) return true;
    if (redirectTargets(tokens).some((target) => usesInput(target, marks))) {
      return true;
    }
    return tokens.some(isWriter) || editsWithSed(tokens);
  });
}

function scriptActsOnInput(script, marks) {
  if (!usesInput(script, marks) && !IMPLICIT_LOOP.test(script)) return false;
  return splitPlain(script).some((segment) =>
    segmentActsOnInput(segment, marks),
  );
}

function runsUnseenFile(args, marks) {
  if (args.some((arg) => NO_EXEC.test(arg))) return false;
  if (args.some((arg) => COMMAND_FLAG.test(arg))) return true;
  const operand = args.find((arg) => OPERAND.test(arg));
  return operand === undefined || marks.some((mark) => operand.includes(mark));
}

export function fedShellAsk(tokens, replaced = []) {
  const shell = tokens.length === 0 ? null : shellName(tokens[0]);
  if (shell === null) return null;
  const marks = [...new Set(replaced)];
  if (marks.length > MAX_MARKS) return FED_SHELL;
  const args = tokens.slice(1);
  const scripts = [
    ...commandOperands(args, shell).map((at) => args[at]),
    ...inlineCommands(args, shell).map((read) => read.text),
  ];
  const unseen =
    scripts.length === 0
      ? runsUnseenFile(args, marks)
      : scripts.some((script) => scriptActsOnInput(script, marks));
  return unseen ? FED_SHELL : null;
}
