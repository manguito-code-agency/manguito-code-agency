import { after, test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  noteQuestion,
  recordAnswer,
} from "../../payload/core/lib/state/asked.mjs";
import { askedWorld, OTHER_SESSION, SESSION } from "../helpers/asked-world.mjs";

const worlds = [];
function world() {
  const made = askedWorld();
  worlds.push(made);
  return made;
}
after(() => worlds.forEach((made) => made.cleanup()));

const sentences = JSON.parse(
  readFileSync(
    new URL("../hooks/fixtures/asked/sentences.json", import.meta.url),
    "utf8",
  ),
);
const LONG = "The footer looks good and so does the header. ".repeat(40);
const inRepo = (name) => ({ args: ["--repo", name] });
const later = () => new Promise((done) => setTimeout(done, 1100));
const records = (w) =>
  readdirSync(join(w.hooksDir, "asked"))
    .map((name) => readFileSync(join(w.hooksDir, "asked", name), "utf8"))
    .join("");

let toolUses = 0;
function pick(w, question, answer, note = "", response = {}) {
  toolUses += 1;
  const call = {
    env: w.env,
    sessionId: SESSION,
    workspace: w.workspace,
    toolUseId: `toolu_${toolUses}`,
  };
  const questions = [{ question, header: "Q", options: [] }];
  noteQuestion({ ...call, questions });
  recordAnswer({
    ...call,
    response: {
      questions,
      answers: { [question]: answer },
      ...(note && { annotations: { [question]: { notes: note } } }),
      ...response,
    },
  });
}

for (const message of sentences.stays) {
  test(`quoted, and the earlier yes stands: ${JSON.stringify(message)}`, () => {
    const w = world();
    w.say("ship it");
    w.say(message);
    const { code, out } = w.ask("ship");
    assert.equal(code, 0, out);
    assert.ok(out.includes(`"${message}"`), out);
  });
}

for (const [question, answer, served] of sentences.answers) {
  test(`${question} ${answer}: serves ${served || "nothing"}`, () => {
    const w = world();
    pick(w, question, answer);
    const ok = ["checkpoint", "push", "ship"].filter(
      (intent) => w.ask(intent).code === 0,
    );
    assert.deepEqual(ok, served ? served.split(" ") : []);
  });
}

for (const [question, answer, note] of sentences.notes) {
  const long = (text) => text.replace("LONG", LONG);
  test(`an answer that ends in a no: ${answer} ${note.slice(-30)}`, () => {
    const w = world();
    pick(w, question, long(answer), long(note));
    assert.equal(w.ask("ship").code, 1);
  });
}

test("the end of a long question is kept", () => {
  const w = world();
  pick(w, `${LONG}Ship web now?`, "Yes");
  assert.equal(w.ask("ship").code, 0);
});

for (const message of sentences.lost) {
  test(`a no in dropped text still counts: ${JSON.stringify(message.slice(0, 40))}`, () => {
    const w = world();
    w.say("ship it");
    w.say(message);
    const { code, out } = w.ask("ship");
    assert.equal(code, 1, out);
  });
}

for (const message of sentences.hidden) {
  test(`never stored: ${message}`, () => {
    const w = world();
    w.say(message.replace("<fake>", "a1b2".repeat(9)));
    assert.match(records(w), /line withheld/);
    assert.doesNotMatch(records(w), /a1b2a1b2|hunter2|secreto1/);
  });
}

test("invisible characters are stripped", () => {
  const w = world();
  w.say("push it \u{E0069}\u{E006E}\u2028\u200b now");
  assert.match(records(w), /"push it {2}now"/);
});

test("a long message keeps the last part that names an action", () => {
  const w = world();
  w.say(`push it. ${"The menu has no icon. ".repeat(10)}`);
  assert.match(records(w), /"push it\."/);
});

for (const intent of ["park", "stop"]) {
  test(`${intent} --done leaves the record alone`, () => {
    const w = world();
    w.say("don't ship");
    const before = records(w);
    assert.equal(w.ask(intent, { args: ["--done"] }).code, 0);
    assert.equal(records(w), before);
  });
}

test("an unreadable newer answer ends an older yes", () => {
  const w = world();
  w.say("ship it");
  pick(w, "Ship web now?", "No", "", { surprise: true });
  w.say("fix the footer");
  assert.match(w.ask("ship").out, /could not be read/);
  w.say("ship it");
  assert.equal(w.ask("ship").code, 0);
});

for (const repo of ["Web", "./web/", "."]) {
  test(`--repo ${repo} does not hide "don't ship web"`, () => {
    const w = world();
    w.repo("web");
    w.say("ship it");
    w.say("don't ship web");
    assert.equal(w.ask("ship", inRepo(repo)).code, 1);
  });
}

test("a draft request is used up for ship by its draft", () => {
  const w = world();
  w.repo("web");
  w.say("open a draft pull request for web");
  assert.equal(w.ask("ship", inRepo("web")).code, 0);
  w.ask("draft", { args: ["--done", "--repo", "web"] });
  assert.match(w.ask("ship", inRepo("web")).out, /already used/);
});

test("a later draft does not bring back a used push yes", async () => {
  const w = world();
  const repo = w.repo("web");
  w.say("push web");
  await later();
  repo.push();
  await later();
  w.say("make a draft of web");
  w.ask("draft", { args: ["--done", "--repo", "web"] });
  w.say("push web");
  await later();
  repo.push();
  await later();
  w.ask("draft", { args: ["--done", "--repo", "web"] });
  assert.match(w.ask("ship", inRepo("web")).out, /already used/);
});

test("a fallback send keeps the older entries of the other chat", () => {
  const w = world();
  w.say("ship it", { session: OTHER_SESSION });
  const [name] = readdirSync(join(w.hooksDir, "asked"));
  const path = join(w.hooksDir, "asked", name);
  w.say("send it to Linear", { session: OTHER_SESSION });
  const env = { CLAUDE_CODE_SESSION_ID: "" };
  const now = Date.now();
  const record = JSON.parse(readFileSync(path, "utf8"));
  record.said[0].at -= 11 * 60_000;
  writeFileSync(path, JSON.stringify(record));
  assert.equal(w.ask("send", { extraEnv: env, now }).code, 0);
  assert.match(records(w), /"ship it"/);
});
