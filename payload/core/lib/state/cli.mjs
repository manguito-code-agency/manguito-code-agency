import { parseArgs } from "node:util";
import { resolveWorkspace } from "../compiler/workspace.mjs";
import { createInterface } from "node:readline/promises";
import { agentMarkers, agentNote } from "../agent-session.mjs";
import {
  GATED_SKILLS,
  PROGRAM_FACTS,
  clearConsent,
  consentEngines,
  consentState,
  isGatedSkill,
  writeConsent,
} from "./program-consent.mjs";
import { loadKitSafe } from "../hooks/config.mjs";
import {
  askedVerdict,
  canonicalWorkspace,
  INTENTS,
  markDone,
} from "./asked.mjs";
import { formatParked, listParked } from "./parked.mjs";
import { resolveRepo, UsageError } from "../git/check.mjs";
import { isBranchName } from "../git/repo.mjs";
import { ContentError } from "./reviewed-content.mjs";
import { ACTIONS, reviewed } from "./reviewed.mjs";
import { formatPile, listPile, takeEntry } from "./see-ya.mjs";

export const usage = `mca.mjs consent <${GATED_SKILLS.join("|")}> [allow|refuse|clear] [--workspace <dir>]`;

const ANSWER_BY_ACTION = { allow: "allowed", refuse: "refused" };
const noticeFor = (skill) => [
  PROGRAM_FACTS[skill],
  "Agents may run it in this workspace only while the answer is allowed.",
];

async function askTyped(question) {
  const lines = createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  try {
    return await lines.question(question);
  } finally {
    lines.close();
  }
}

function enginesFrom(deps) {
  return deps.engineDirs ?? consentEngines(deps.env, deps.homedir);
}

async function runConsentWrite(action, workspace, skill, deps) {
  const write = deps.write ?? ((text) => process.stdout.write(text));
  const writeErr = deps.writeErr ?? ((text) => process.stderr.write(text));
  const isTty =
    deps.isTty ?? (() => Boolean(process.stdin.isTTY && process.stdout.isTTY));
  const ask = deps.ask ?? askTyped;
  const markers = agentMarkers(deps.env ?? process.env);
  if (markers.length > 0) {
    writeErr(
      `Refused: the consent answer is written only from your own terminal. ${agentNote(markers)}\n`,
    );
    return 1;
  }
  if (!isTty()) {
    writeErr(
      "Refused: the consent answer is written only from your own terminal (stdin and stdout must be a TTY).\n",
    );
    return 1;
  }
  write(`${noticeFor(skill).join("\n")}\n`);
  const reply = await ask(`Type yes to ${action} it for ${workspace}: `);
  if (reply.trim() !== "yes") {
    writeErr("Nothing changed: the answer was not yes.\n");
    return 1;
  }
  const engines = { engineDirs: enginesFrom(deps) };
  const done =
    action === "clear"
      ? clearConsent(workspace, skill)
      : writeConsent(workspace, ANSWER_BY_ACTION[action], skill, engines) !==
        null;
  if (!done) {
    writeErr(
      "Refused: .agents, .agents/state or the consent file is a link or not a regular file, or no engine lock key was found (run mca init, or set MCA_ENGINE_HOME).\n",
    );
    return 1;
  }
  write(`${consentState(workspace, skill, engines)}\n`);
  if (action === "allow") {
    write(`Run mca update to install ${skill}'s program.\n`);
  }
  return 0;
}

export function runConsentCommand(argv, deps = {}) {
  const write = deps.write ?? ((text) => process.stdout.write(text));
  const writeErr = deps.writeErr ?? ((text) => process.stderr.write(text));
  const cwd = deps.cwd ?? process.cwd();
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { workspace: { type: "string" } },
  });
  const [program, action] = positionals;
  const writing = positionals.length === 2;
  const known =
    action === "clear" || Object.hasOwn(ANSWER_BY_ACTION, action ?? "");
  if (!isGatedSkill(program) || positionals.length > 2 || (writing && !known)) {
    writeErr(`Usage: ${usage}\n`);
    return 2;
  }
  const workspace = resolveWorkspace({ workspace: values.workspace, cwd });
  if (writing) return runConsentWrite(action, workspace, program, deps);
  const engines = { engineDirs: enginesFrom(deps) };
  write(`${consentState(workspace, program, engines)}\n`);
  return 0;
}

export const seeYaUsage =
  "mca.mjs see-ya list|take <number|slug> [--workspace <dir>]";

export function runSeeYaCommand(argv, deps = {}) {
  const write = deps.write ?? ((text) => process.stdout.write(text));
  const writeErr = deps.writeErr ?? ((text) => process.stderr.write(text));
  const cwd = deps.cwd ?? process.cwd();
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { workspace: { type: "string" } },
  });
  const [action, pick] = positionals;
  const valid =
    (action === "list" && positionals.length === 1) ||
    (action === "take" && positionals.length === 2);
  if (!valid) {
    writeErr(`Usage: ${seeYaUsage}\n`);
    return 2;
  }
  const workspace = resolveWorkspace({ workspace: values.workspace, cwd });
  if (action === "list") {
    write(formatPile(listPile(workspace)));
    return 0;
  }
  const target = takeEntry(workspace, pick);
  if (target === null) {
    writeErr("No pile entry matches that number or slug.\n");
    return 1;
  }
  write(`${target}\n`);
  return 0;
}

export const parkUsage = "mca.mjs park list [--workspace <dir>]";

export function runParkCommand(argv, deps = {}) {
  const write = deps.write ?? ((text) => process.stdout.write(text));
  const writeErr = deps.writeErr ?? ((text) => process.stderr.write(text));
  const cwd = deps.cwd ?? process.cwd();
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { workspace: { type: "string" } },
  });
  if (positionals.length !== 1 || positionals[0] !== "list") {
    writeErr(`Usage: ${parkUsage}\n`);
    return 2;
  }
  const workspace = resolveWorkspace({ workspace: values.workspace, cwd });
  write(formatParked(listParked(workspace, loadKitSafe(workspace))));
  return 0;
}

export const askedUsage = `mca.mjs asked <${INTENTS.join("|")}> [--repo <name>] [--done] [--json] [--workspace <dir>]`;

export function runAskedCommand(argv, deps = {}) {
  const write = deps.write ?? ((text) => process.stdout.write(text));
  const writeErr = deps.writeErr ?? ((text) => process.stderr.write(text));
  const cwd = deps.cwd ?? process.cwd();
  const env = deps.env ?? process.env;
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      workspace: { type: "string" },
      repo: { type: "string" },
      json: { type: "boolean" },
      done: { type: "boolean" },
    },
  });
  const [intent] = positionals;
  if (positionals.length !== 1 || !INTENTS.includes(intent)) {
    writeErr(`Usage: ${askedUsage}\n`);
    return 2;
  }
  const workspace = canonicalWorkspace(
    resolveWorkspace({ workspace: values.workspace, cwd }),
  );
  const run = values.done ? markDone : askedVerdict;
  const result = run(intent, {
    env,
    workspace,
    kit: loadKitSafe(workspace),
    repo: values.repo ?? null,
    now: deps.now ?? Date.now(),
  });
  if (values.json) {
    write(`${JSON.stringify(result)}\n`);
  } else {
    write(`${result.verdict} asked: ${result.detail}\n`);
  }
  return result.verdict === "refuse" ? 1 : 0;
}

export const reviewedUsage = `mca.mjs reviewed <${ACTIONS.join("|")}> <repo> [--snapshot <id>] [--open <count>] [--committed] [--base <branch>] [--workspace <dir>]`;

export function runReviewedCommand(argv, deps = {}) {
  const write = deps.write ?? ((text) => process.stdout.write(text));
  const writeErr = deps.writeErr ?? ((text) => process.stderr.write(text));
  const cwd = deps.cwd ?? process.cwd();
  const usageError = () => {
    writeErr(`Usage: ${reviewedUsage}\n`);
    return 2;
  };
  try {
    const { positionals, values } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        workspace: { type: "string" },
        base: { type: "string" },
        open: { type: "string" },
        snapshot: { type: "string" },
        committed: { type: "boolean" },
      },
    });
    const [action, target] = positionals;
    const open = values.open ?? null;
    const snapshot = values.snapshot ?? null;
    const base = values.base ?? null;
    const valid =
      positionals.length === 2 &&
      ACTIONS.includes(action) &&
      (open === null || /^\d{1,4}$/.test(open)) &&
      (snapshot === null || /^[0-9a-f]{8}$/.test(snapshot)) &&
      (base === null || isBranchName(base));
    if (!valid) return usageError();
    const workspace = resolveWorkspace({ workspace: values.workspace, cwd });
    const repo = resolveRepo(workspace, target, cwd);
    const result = reviewed(action, {
      env: deps.env ?? process.env,
      repo: repo.dir,
      key: repo.key,
      kit: loadKitSafe(workspace),
      base,
      open: open === null ? null : Number(open),
      snapshot,
      committed: values.committed === true,
      now: deps.now ?? Date.now(),
    });
    write(`${result.lines.join("\n")}\n`);
    return result.ok ? 0 : 1;
  } catch (error) {
    if (error instanceof ContentError) {
      write(`refuse reviewed: cannot read the repo: ${error.message}\n`);
      return 1;
    }
    if (error instanceof UsageError) {
      writeErr(`${error.message}\n`);
      return usageError();
    }
    if (String(error.code).startsWith("ERR_PARSE_ARGS")) return usageError();
    throw error;
  }
}
