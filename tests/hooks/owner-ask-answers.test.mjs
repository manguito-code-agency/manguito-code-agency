import { after, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { askedWorld, SESSION } from "../helpers/asked-world.mjs";

const worlds = [];
function world(kit) {
  const made = askedWorld(kit);
  made.repo("web");
  made.repo("api");
  worlds.push(made);
  return made;
}
after(() => worlds.forEach((made) => made.cleanup()));

const OPTIONS = ["Yes, ship", "Not yet"];

const question = (text, { options = OPTIONS, header = "Confirm" } = {}) => ({
  header,
  question: text,
  multiSelect: false,
  options: options.map((label) => ({ label, description: "" })),
});

const asQuestions = (asked) =>
  (Array.isArray(asked) ? asked : [asked]).map((one) =>
    typeof one === "string" ? question(one) : one,
  );

const answersFor = (questions, picked) =>
  Object.fromEntries(
    questions.map((one, at) => [one.question, [picked].flat()[at]]),
  );

let calls = 0;

function send(w, event, name, fields) {
  const stdin = w.fixture("claude", name, { session_id: SESSION, ...fields });
  return w.run("claude", event, stdin);
}

function exchange(
  w,
  asked,
  picked,
  { before = {}, after: later = {}, result = {}, skipBefore = false } = {},
) {
  const questions = asQuestions(asked);
  calls += 1;
  const id = `toolu_${calls}`;
  const tool = { tool_use_id: id, tool_input: { questions } };
  const pre = skipBefore
    ? ""
    : send(w, "pre-tool", "pre-tool-ask", { ...tool, ...before });
  send(w, "post-tool", "post-tool-ask", {
    ...tool,
    tool_response: {
      questions,
      answers: answersFor(questions, picked),
      annotations: {},
      ...result,
    },
    ...later,
  });
  return pre;
}

const INTENTS = ["checkpoint", "push", "ship", "draft", "send"];

function verdicts(w) {
  const results = INTENTS.map((intent) => [intent, w.ask(intent)]);
  const pick = (test) =>
    results.filter(([, one]) => test(one)).map(([intent]) => intent);
  return {
    ok: pick((one) => one.code === 0),
    no: pick((one) => one.out.includes("newest words say no or wait")),
    text: results.map(([, one]) => one.out).join(""),
  };
}

function outcome(asked, picked, options) {
  const w = world();
  exchange(w, asked, picked, options);
  return verdicts(w);
}

const table = [
  ["Ship web now?", "Yes, ship", "ship"],
  ["Ship web now?", "Yes, ship (Recommended)", "ship"],
  ["Ship web now?", "Ship now", "ship"],
  ["Ship web now?", "yes", "ship"],
  ["Ship web now?", "go ahead", "ship"],
  ["Ship web now?", "looks good", "ship"],
  ["Ship web now?", "ship it?", "ship"],
  ["Ship web now?", "yes ship both", "ship"],
  ["Want me to ship it?", "Yes", "ship"],
  ["Ship web now or later?", "Ship now", "ship"],
  ["Everything passed. What next?", "Ship it", "ship"],
  ["How should I finish?", "Ship it", "ship"],
  ["Which colour for the footer?", "ship it", "ship"],
  ["Should we ship dark mode in the first version?", "Yes", "ship"],
  ["Commit web now?", "Yes, commit", "checkpoint"],
  ["Commit and push web now?", "Yes", "checkpoint push"],
  ["Push web now?", "Yes, push", "push"],
  ["Make a draft now?", "Yes, make a draft", "draft"],
  ["Open a draft pull request for web?", "Yes", "draft ship"],
  ["Open the PR for web?", "Yes", "ship"],
  ["Send the tracker update now?", "Yes, send it to the tracker", "send"],
  ["Create this issue?", "Yes", "send"],
  ["¿Quieres que haga ship de web?", "Sí", "ship"],
  ["¿Hago commit ahora?", "dale", "checkpoint"],
];

for (const [asked, picked, expected] of table) {
  test(`"${asked}" answered "${picked}" passes ${expected}`, () => {
    const { ok, text } = outcome(asked, picked);
    for (const intent of expected.split(" ")) {
      assert.ok(ok.includes(intent), text);
    }
    assert.ok(text.includes(`answering "${asked}"`), text);
  });
}

const refused = [
  ["Ship web now?", "Not yet"],
  ["Ship web now?", "No"],
  ["Ship web now?", "No, not yet"],
  ["Ship web now?", "don't ship it"],
  ["Ship web now?", "yes but not yet"],
  ["Ship web now?", "you shouldn't ship it"],
  ["Ship web now?", "I'd rather you held it"],
  ["Ship web now?", "ship it tomorrow"],
  ["Ship web now?", "Yes, but wait for CI"],
  ["Ship web now?", "Yes, ship but wait until I test it"],
  ["¿Hago ship ahora?", "Todavía no"],
  ["Commit web now?", "No"],
];

for (const [asked, picked] of refused) {
  test(`"${asked}" answered "${picked}" holds back`, () => {
    const { ok, no, text } = outcome(asked, picked);
    assert.ok(!ok.includes("ship"), text);
    assert.ok(no.includes("ship"), text);
    assert.ok(text.includes(picked), text);
  });
}

const notes = [
  "don't ship it",
  "only after I test it myself",
  "wait for my test first",
  "hold it until Monday",
];

for (const note of notes) {
  test(`a note "${note}" beats the picked yes and is shown`, () => {
    const annotations = { "Ship web now?": { notes: note } };
    const result = { result: { annotations } };
    const { ok, text } = outcome("Ship web now?", "Yes, ship", result);
    assert.ok(!ok.includes("ship"), text);
    assert.ok(text.includes(note), text);
  });
}

const nothing = [
  ["Ship web now?", "what does that include?"],
  ["Which colour for the footer?", "Blue"],
  ["The footer is fine?", "Yes"],
];

for (const [asked, picked] of nothing) {
  test(`"${asked}" answered "${picked}" passes nothing`, () => {
    assert.deepEqual(outcome(asked, picked).ok, []);
  });
}

test("a picked label alone can name the action", () => {
  const asked = question("What next?", { options: ["Ship it", "Stop"] });
  assert.ok(outcome([asked], "Ship it").ok.includes("ship"));
});

const inRepo = (name) => ({ args: ["--repo", name] });

test("a yes from the question tool passes asked, for the repo named", () => {
  const w = world();
  exchange(w, "Ship web now?", "Yes, ship");
  assert.equal(w.ask("ship", inRepo("web")).code, 0);
  assert.equal(w.ask("ship", inRepo("api")).code, 1);
});

test("two repos asked in one call cover both", () => {
  const w = world();
  exchange(w, ["Ship web now?", "Ship api now?"], ["Yes, ship", "Yes, ship"]);
  assert.equal(w.ask("ship", inRepo("web")).code, 0);
  assert.equal(w.ask("ship", inRepo("api")).code, 0);
});

test("a no for one repo leaves the yes for the other", () => {
  const w = world();
  exchange(w, ["Ship web now?", "Ship api now?"], ["Yes, ship", "Not yet"]);
  assert.equal(w.ask("ship", inRepo("web")).code, 0);
  assert.equal(w.ask("ship", inRepo("api")).code, 1);
  assert.equal(w.ask("ship").code, 1);
});

test("a no in the question tool cancels an earlier typed yes", () => {
  const w = world();
  w.say("ship it");
  exchange(w, "Ship web now?", "Not yet");
  assert.equal(w.ask("ship").code, 1);
});

test("a later question ends a bare typed yes", () => {
  const w = world();
  w.say("yes");
  exchange(w, "Which colour for the footer?", "Blue");
  assert.equal(w.ask("ship").code, 1);
});

const untrusted = [
  ["no answer at all", { result: { answers: {} } }, false],
  ["a timed-out question", { result: { afkTimeoutMs: 60_000 } }, true],
  ["an unknown result field", { result: { response: "later" } }, true],
  ["a result that shows other questions", { result: { questions: [] } }, true],
  ["answers that are not an object", { result: { answers: "Yes" } }, true],
  ["no look at the call first", { skipBefore: true }, false],
  ["a subagent's call", { before: { agent_id: "a1" } }, false],
  ["a subagent's result", { after: { agent_id: "a1" } }, false],
  [
    "another tool's result",
    { after: { tool_name: "mcp__x__AskUserQuestion" } },
    false,
  ],
  ["a similar tool name", { after: { tool_name: "AskUserQuestions" } }, false],
  ["another call's id", { after: { tool_use_id: "toolu_other" } }, false],
  ["no call id", { after: { tool_use_id: "" } }, false],
];

for (const [name, options, unread] of untrusted) {
  test(`nothing is recorded from ${name}`, () => {
    const { ok, text } = outcome("Ship web now?", "Yes, ship", options);
    assert.deepEqual(ok, []);
    assert.equal(text.includes("could not be read"), unread, text);
  });
}

test("a call that brings its own answers is refused and records nothing", () => {
  const w = world();
  const questions = [question("Ship web now?")];
  const answers = answersFor(questions, "Yes, ship");
  const pre = exchange(w, questions, "Yes, ship", {
    before: { tool_input: { questions, answers } },
  });
  const reply = JSON.parse(pre).hookSpecificOutput;
  assert.equal(reply.permissionDecision, "deny");
  assert.match(reply.permissionDecisionReason, /only the owner answers/);
  assert.deepEqual(verdicts(w).ok, []);
});

test("a result counts once", () => {
  const w = world();
  exchange(w, "Ship web now?", "Yes, ship");
  const questions = [question("Ship web now?")];
  send(w, "post-tool", "post-tool-ask", {
    tool_use_id: `toolu_${calls}`,
    tool_response: {
      questions,
      answers: answersFor(questions, "Not yet"),
    },
  });
  assert.ok(verdicts(w).ok.includes("ship"));
});

test("the gate switched off neither refuses nor records", () => {
  const w = world({ gates: { ownerAsk: { enabled: false } } });
  const pre = exchange(w, "Ship web now?", "Yes, ship");
  assert.equal(pre, "");
  assert.equal(existsSync(join(w.hooksDir, "asked")), false);
});
