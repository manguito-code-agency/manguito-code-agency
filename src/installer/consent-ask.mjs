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

export async function askProgramConsent(
  ws,
  skill,
  { allow = [], yes = false, ownTerminal = false, ask, print, engineDirs },
) {
  if (!isGatedSkill(skill)) return null;
  const state = consentState(ws, skill, { engineDirs });
  if (state === "refused" && allow.includes(skill)) {
    print(
      `${skill}: already refused; run mca.mjs consent ${skill} allow in your own terminal to change it`,
    );
  }
  if (state !== "missing") return null;
  if (allow.includes(skill)) return "allowed";
  if (yes || !ownTerminal) return null;
  print(PROGRAM_FACTS[skill]);
  const on = await ask(`Turn on ${skill}'s helper scripts?`);
  return on ? "allowed" : "refused";
}

export function recordProgramConsent(ws, skill, answer, print, engineDirs) {
  if (answer === null) return;
  if (writeConsent(ws, answer, skill, { engineDirs }) === null) {
    print(
      `${skill}: could not record the answer (.agents or .agents/state is a link or not a folder, or the engine has no lock key)`,
    );
    return;
  }
  print(`${skill}: helper scripts ${answer}`);
}

export async function resolveProgramConsent(ws, skill, context) {
  const answer = await askProgramConsent(ws, skill, context);
  recordProgramConsent(ws, skill, answer, context.print, context.engineDirs);
}

export async function collectProgramConsent(ws, entries, context) {
  const answers = new Map();
  for (const entry of entries) {
    if (!(entry.program?.length > 0)) continue;
    const answer = await askProgramConsent(ws, entry.name, context);
    if (answer !== null) answers.set(entry.name, answer);
  }
  return answers;
}
