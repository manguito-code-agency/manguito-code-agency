import { GENERATOR_TABLES } from "./tables.mjs";
import { bareRedirectShapes, generateCommands } from "./generate.mjs";
import { variableLines } from "./generate-variables.mjs";
import { HARNESS_PATHS, createJudge, expandPlaceholders } from "./judge.mjs";
import { currentRoot, makeGuardWorld } from "./world.mjs";

const POWERSHELL_PATH = "claude-powershell";
const RANK = { pass: 0, ask: 1, deny: 2 };
const UNREAD_FORMS = [
  ...GENERATOR_TABLES.gluedForms,
  ...bareRedirectShapes(GENERATOR_TABLES),
];

export function wrappedInner(command) {
  const form = UNREAD_FORMS.find(
    ({ open, close }) =>
      command.startsWith(open) &&
      command.endsWith(close) &&
      command.length > open.length + close.length,
  );
  if (form === undefined) return null;
  return command.slice(form.open.length, command.length - form.close.length);
}

export function isWeaker(before, after) {
  return RANK[after] < RANK[before];
}

function tally(transitions, entry) {
  const key = `${entry.harnessPath} ${entry.before}->${entry.after}`;
  transitions[key] = (transitions[key] ?? 0) + 1;
}

function referenceVerdict({ judgeBase, harnessPath, command, inner }) {
  const whole = judgeBase(harnessPath, command);
  if (whole !== "ask" || inner === null || harnessPath === POWERSHELL_PATH) {
    return whole;
  }
  return judgeBase(harnessPath, inner) === "pass" ? "pass" : whole;
}

export function replay({ commands, judgeBase, judgeCurrent, world }) {
  const weaker = [];
  const stronger = [];
  const transitions = {};
  for (const raw of commands) {
    const command = expandPlaceholders(raw, world);
    const wrapped = wrappedInner(raw);
    const inner = wrapped === null ? null : expandPlaceholders(wrapped, world);
    for (const harnessPath of HARNESS_PATHS) {
      const before = referenceVerdict({
        judgeBase,
        harnessPath,
        command,
        inner,
      });
      const after = judgeCurrent(harnessPath, command);
      const entry = { command: raw, harnessPath, before, after };
      tally(transitions, entry);
      if (isWeaker(before, after)) weaker.push(entry);
      else if (RANK[after] > RANK[before]) stronger.push(entry);
    }
  }
  return { weaker, stronger, transitions };
}

export async function runDifferential({
  baseRoot,
  corpus,
  generate = 0,
  seed = 1,
  root = currentRoot,
}) {
  const world = makeGuardWorld();
  try {
    const judgeBase = await createJudge(baseRoot, world);
    const judgeCurrent = await createJudge(root, world);
    const generated = [
      ...generateCommands({ seed, count: generate }),
      ...variableLines({ seed, count: generate }),
    ];
    const commands = [...new Set([...corpus, ...generated])];
    return {
      commands: commands.length,
      generated: generated.length,
      paths: HARNESS_PATHS.length,
      ...replay({ commands, judgeBase, judgeCurrent, world }),
    };
  } finally {
    world.cleanup();
  }
}
