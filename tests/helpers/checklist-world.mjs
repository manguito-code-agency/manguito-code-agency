import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  mkdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { noteSession } from "../../payload/core/lib/hooks/gates/checklist-session.mjs";
import { makeHookWorld } from "./hooks-fixture.mjs";
import {
  human,
  toolCall,
  toolResult,
  writeTranscript,
} from "./transcript-turn.mjs";

const worlds = [];
export const DAY_MS = 86_400_000;
export const OPEN = "| 1 | Build | lead | running |";
export const DONE = "| 1 | Build | lead | done (tests pass) |";
export const HEADER =
  "| # | Step | Owner | Status |\n| --- | --- | --- | --- |\n";

export function setAge(path, ageMs) {
  const then = new Date(Date.now() - ageMs);
  utimesSync(path, then, then);
}

export const SESSION = "sess-c1";
const ANTIGRAVITY_SESSION = "conv-a1";

export function own(w, { session = SESSION, topics = [], files = {} }) {
  const entries = [
    ...topics.map((topic) => ({ topic })),
    ...Object.entries(files).map(([file, age]) => ({
      file,
      at: Date.now() - age,
    })),
  ];
  noteSession(session, entries, w.env);
}

export function world({
  kit,
  rows = [OPEN],
  text = null,
  checklistAge = 60_000,
  fileAge = 1000,
  owned = true,
}) {
  const made = makeHookWorld({ kit });
  worlds.push(made);
  const repo = join(made.workspace, "alpha");
  rmSync(join(repo, ".git"), { recursive: true });
  execFileSync("git", ["init", "-q", repo]);
  appendFileSync(join(repo, ".git", "info", "exclude"), "ignored.txt\n");
  const topicDir = join(made.workspace, ".agents/state/human-plan/feature-x");
  mkdirSync(topicDir, { recursive: true });
  made.checklist = join(topicDir, "CHECKLIST.md");
  writeFileSync(made.checklist, text ?? `${HEADER}${rows.join("\n")}\n`);
  setAge(made.checklist, checklistAge);
  made.changed = join(repo, "src", "a.js");
  writeFileSync(made.changed, "x");
  setAge(made.changed, fileAge);
  for (const session of owned ? [SESSION, ANTIGRAVITY_SESSION] : []) {
    own(made, {
      session,
      topics: ["feature-x"],
      files: { [made.changed]: fileAge },
    });
  }
  return made;
}

export const AGENT = [toolCall("a1", "Agent"), toolResult("a1")];

export function finishedAgent(w, ageMs = 5000) {
  writeTranscript(w.transcript, [human("go", ageMs), ...AGENT]);
}

export function cleanWorlds() {
  worlds.forEach((made) => made.cleanup());
}

export function stop(w, extra) {
  return w.run("claude", "stop", w.fixture("claude", "stop", extra));
}

export function prompt(w, extra) {
  return w.run("claude", "prompt", w.fixture("claude", "prompt", extra));
}
