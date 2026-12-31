import { after, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseOut } from "../helpers/hooks-fixture.mjs";
import {
  HEADER,
  OPEN,
  cleanWorlds,
  finishedAgent,
  own,
  prompt,
  setAge,
  stop,
  world,
} from "../helpers/checklist-world.mjs";

after(cleanWorlds);

const unowned = (options = {}) => world({ owned: false, ...options });
const code = (w, repo = "alpha") => join(w.workspace, repo, "src", "a.js");
const planOf = (w, topic) =>
  join(w.workspace, ".agents/state/plans", `${topic}.md`);
const verdict = (w) => parseOut(stop(w))?.decision ?? "pass";
const reminded = (w) => (prompt(w) === "" ? "pass" : "remind");

function use(w, tool_name, tool_input, extra = {}) {
  const stdin = w.fixture("claude", "pre-tool-write", {
    tool_name,
    tool_input,
    ...extra,
  });
  w.run("claude", "pre-tool", stdin);
}

function write(w, path, extra) {
  use(w, "Write", { file_path: path, content: "x" }, extra);
}

function pile(w) {
  const dir = join(w.workspace, ".agents/state/see-ya");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "2026-01-01-0900-feature-x.md"),
    "---\ntitle: X\nchecklist: .agents/state/human-plan/feature-x/CHECKLIST.md\n---\n",
  );
}

function takeFromPile(pick) {
  return (w) => {
    pile(w);
    const command = `node .agents/core/bin/mca.mjs see-ya take ${pick}`;
    use(w, "Bash", { command });
    write(w, code(w));
  };
}

const claims = [
  [
    "it wrote the checklist",
    (w) => [w.checklist, code(w)].forEach((path) => write(w, path)),
    "remind",
  ],
  [
    "its subagent wrote the checklist and the code",
    (w) =>
      [w.checklist, code(w)].forEach((path) =>
        write(w, path, { agent_id: "sub-1" }),
      ),
    "remind",
  ],
  [
    "it wrote the topic's plan",
    (w) => [planOf(w, "feature-x"), code(w)].forEach((path) => write(w, path)),
    "remind",
  ],
  ["it took the topic off the pile by number", takeFromPile("1"), "remind"],
  [
    "it took the topic off the pile by name",
    takeFromPile("feature-x"),
    "remind",
  ],
  ["the pile has no such entry", takeFromPile("9"), "pass"],
  ["it only changed code", (w) => write(w, code(w)), "pass"],
  [
    "it only read the checklist",
    (w) => {
      use(w, "Read", { file_path: w.checklist });
      write(w, code(w));
    },
    "pass",
  ],
  [
    "another chat did all the writing",
    (w) =>
      [w.checklist, code(w)].forEach((path) =>
        write(w, path, { session_id: "sess-other" }),
      ),
    "pass",
  ],
  [
    "another chat changed the code of its topic",
    (w) => {
      write(w, w.checklist);
      write(w, code(w), { session_id: "sess-other" });
    },
    "pass",
  ],
  [
    "the hook has no session id",
    (w) =>
      [w.checklist, code(w)].forEach((path) =>
        write(w, path, { session_id: "" }),
      ),
    "pass",
  ],
];

for (const [name, act, want] of claims) {
  test(`${name} -> ${want}`, () => {
    const w = unowned();
    act(w);
    assert.equal(stop(w), "");
    assert.equal(reminded(w), want);
  });
}

test("a chat that owns none of five busy topics hears nothing", () => {
  const w = unowned();
  for (const topic of ["one", "two", "three", "four", "five"]) {
    const dir = join(w.workspace, ".agents/state/human-plan", topic);
    mkdirSync(dir);
    writeFileSync(
      join(dir, "CHECKLIST.md"),
      `Done: 7 of 7\n${HEADER}${OPEN}\n`,
    );
    setAge(join(dir, "CHECKLIST.md"), 60_000);
    write(w, join(dir, "CHECKLIST.md"), { session_id: "sess-other" });
  }
  write(w, code(w), { session_id: "sess-other" });
  assert.equal(stop(w), "");
  assert.equal(prompt(w), "");
});

function twoRepos({ text = "", readme = "", ignored = false }) {
  const w = unowned({ text: `${text}\n\n${HEADER}${OPEN}\n` });
  execFileSync("git", ["init", "-q", join(w.workspace, "beta")]);
  mkdirSync(join(w.workspace, "beta", "src"));
  writeFileSync(join(w.checklist, "..", "README.md"), readme);
  if (ignored) {
    appendFileSync(join(w.workspace, "beta/.git/info/exclude"), "src/\n");
  }
  own(w, { topics: ["feature-x"], files: { [code(w, "beta")]: 1000 } });
  return w;
}

const scopes = [
  ["names no repo", {}, "remind"],
  ["names that repo", { text: "Repo: `beta`" }, "remind"],
  ["names that repo in its README", { readme: "Work in beta/." }, "remind"],
  ["names another repo", { text: "Repo: alpha" }, "pass"],
  ["only has the repo name inside a word", { text: "alphabet" }, "remind"],
  ["meets an ignored file", { ignored: true }, "pass"],
];

for (const [name, options, want] of scopes) {
  test(`a change in a repo, when the topic ${name} -> ${want}`, () => {
    assert.equal(reminded(twoRepos(options)), want);
  });
}

const running = (type) => ({
  background_tasks: [{ id: "t1", type, status: "running" }],
});

function unrecorded() {
  const w = world({});
  finishedAgent(w);
  return w;
}

const inFlight = [
  ["subagent", ""],
  ["workflow", ""],
  ["shell", "block"],
  ["monitor", "block"],
];

for (const [type, want] of inFlight) {
  test(`a running ${type} task ${want === "" ? "holds" : "does not hold"} the check back`, () => {
    const w = unrecorded();
    const out = parseOut(stop(w, running(type)));
    assert.equal(out?.decision ?? "", want);
  });
}

test("a running agent silences the next prompt; its end is checked once", () => {
  const w = world({});
  assert.equal(stop(w, running("subagent")), "");
  assert.equal(prompt(w), "");
  assert.equal(verdict(w), "block");
  assert.equal(stop(w, { stop_hook_active: true }), "");
  assert.match(
    parseOut(prompt(w)).hookSpecificOutput.additionalContext,
    /feature-x/,
  );
});

const afterAgents = [
  ["without saving the checklist", 60_000, "block"],
  ["after saving the checklist", -1000, "pass"],
];

for (const [name, age, want] of afterAgents) {
  test(`an agent that finishes ${name} -> ${want}`, () => {
    const w = world({ fileAge: 5 * 86_400_000 });
    assert.equal(stop(w, running("subagent")), "");
    setAge(w.checklist, age);
    assert.equal(verdict(w), want);
  });
}
