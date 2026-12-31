import { join } from "node:path";
import { commandArgument } from "../output/shell-word.mjs";
import { agentNote, listed } from "../../payload/core/lib/agent-session.mjs";
import {
  GATED_SKILLS,
  PROGRAM_FACTS,
  consentState,
  isGatedSkill,
  writeConsent,
} from "../../payload/core/lib/state/program-consent.mjs";

export function parseAllowScripts(value) {
  if (value === undefined) return [];
  const names = value
    .split(",")
    .map((name) => name.trim())
    .filter((name) => name !== "");
  const unknown = names.filter((name) => !isGatedSkill(name));
  if (names.length === 0 || unknown.length > 0) {
    const bad = unknown.length > 0 ? unknown.join(", ") : value;
    throw Object.assign(
      new Error(
        `--allow-scripts takes skills from: ${GATED_SKILLS.join(", ")} (got ${bad})`,
      ),
      { usage: true },
    );
  }
  return [...new Set(names)];
}

const questionFor = (skills) =>
  skills.length === 1
    ? `Turn on ${skills[0]}'s helper scripts?`
    : `Turn on the helper scripts of ${listed(skills)}?`;

export function unansweredSkills(ws, skills, { engineDirs } = {}) {
  return [...new Set(skills)].filter(
    (skill) =>
      isGatedSkill(skill) &&
      consentState(ws, skill, { engineDirs }) === "missing",
  );
}

export async function askProgramConsents(
  ws,
  skills,
  { allow = [], yes = false, ownTerminal = false, ask, print, engineDirs },
) {
  for (const skill of new Set(skills.filter(isGatedSkill))) {
    const refused = consentState(ws, skill, { engineDirs }) === "refused";
    if (refused && allow.includes(skill)) {
      print(
        `${skill}: already refused; run mca.mjs consent ${skill} allow in your own terminal to change it`,
      );
    }
  }
  const answers = new Map();
  const open = [];
  for (const skill of unansweredSkills(ws, skills, { engineDirs })) {
    if (allow.includes(skill)) answers.set(skill, { answer: "allowed" });
    else if (ownTerminal) open.push(skill);
  }
  if (open.length === 0) return answers;
  if (yes) {
    for (const skill of open) {
      answers.set(skill, { answer: "allowed", byYes: true });
    }
    return answers;
  }
  for (const skill of open) print(PROGRAM_FACTS[skill]);
  const agreed = await ask(questionFor(open), {
    kind: "helpers",
    skills: open,
  });
  const answer = agreed ? "allowed" : "refused";
  for (const skill of open) answers.set(skill, { answer });
  return answers;
}

export function programConsents(ws, context) {
  const answers = new Map();
  const seen = new Set();
  const ensure = async (names) => {
    const fresh = names.filter((name) => !seen.has(name));
    if (fresh.length === 0) return;
    for (const name of fresh) seen.add(name);
    const found = await askProgramConsents(ws, fresh, context);
    for (const [skill, answer] of found) answers.set(skill, answer);
  };
  return { ...context, answers, ensure };
}

export function collectProgramConsent(ws, entries, context) {
  const names = entries
    .filter((entry) => entry.program?.length > 0)
    .map((entry) => entry.name);
  return askProgramConsents(ws, names, context);
}

function undoLine(ws, skill, platform) {
  const quote = (text) => commandArgument(text, platform, { always: true });
  const core = quote(join(ws, ".agents", "core", "bin", "mca.mjs"));
  const at = quote(ws);
  return `to undo: node ${core.word} consent ${skill} refuse --workspace ${at.word}, then mca update${core.note}${at.note}`;
}

export function recordProgramConsent(
  ws,
  skill,
  consent,
  { print, engineDirs, platform },
) {
  const { answer, byYes } = consent;
  if (writeConsent(ws, answer, skill, { engineDirs }) === null) {
    print(
      `${skill}: could not record the answer (.agents or .agents/state is a link or not a folder, or the engine has no lock key)`,
    );
    return;
  }
  const how = byYes ? ` by --yes; ${undoLine(ws, skill, platform)}` : "";
  print(`${skill}: helper scripts ${answer}${how}`);
}

export function finishLines({
  workspace,
  skills,
  shim,
  all,
  engine,
  platform,
  markers = [],
}) {
  if (skills.length === 0) return [];
  const quote = (text) => commandArgument(text, platform, { always: true });
  const at = quote(shim);
  const list = quote(skills.join(","));
  const ws = workspace === null ? null : quote(workspace);
  const home = engine === null ? null : quote(engine);
  const command = [
    "node",
    at.word,
    "update",
    "--scripts-only",
    "--allow-scripts",
    list.word,
    ...(all ? ["--all"] : []),
    ...(ws === null ? [] : ["--workspace", ws.word]),
    ...(home === null ? [] : ["--engine", home.word]),
  ].join(" ");
  const notes = [at, ws, home].map((part) => part?.note ?? "").join("");
  return [
    `Not installed yet: the helper scripts of ${listed(skills)}.`,
    ...skills.map((skill) => PROGRAM_FACTS[skill]),
    ...(markers.length > 0 ? [agentNote(markers)] : []),
    "Skipping it is fine; everything else works. To turn them on, paste this in your own terminal:",
    `  ${command}${notes}`,
  ];
}
