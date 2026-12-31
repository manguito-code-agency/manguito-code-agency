import { after, test } from "node:test";
import assert from "node:assert/strict";
import {
  appendFileSync,
  mkdirSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { performance } from "node:perf_hooks";
import { join } from "node:path";
import { askedWorld, SESSION } from "../helpers/asked-world.mjs";
import { posixOnly } from "../helpers/platform.mjs";

const worlds = [];
function world() {
  const made = askedWorld();
  worlds.push(made);
  const config = join(made.home, "config");
  const project = join(config, "projects", "-ws");
  mkdirSync(project, { recursive: true });
  made.log = join(project, `${SESSION}.jsonl`);
  made.outside = join(made.home, "outside.jsonl");
  made.prompt = (prompt, promptId, path = made.log) =>
    made.run(
      "claude",
      "prompt",
      JSON.stringify({
        hook_event_name: "UserPromptSubmit",
        session_id: SESSION,
        cwd: made.workspace,
        transcript_path: path,
        prompt_id: promptId,
        prompt,
      }),
    );
  made.judge = (intent) =>
    made.ask(intent, { extraEnv: { CLAUDE_CONFIG_DIR: config } });
  return made;
}
after(() => worlds.forEach((made) => made.cleanup()));

const id = (n) => `00000000-aaaa-bbbb-cccc-${String(n).padStart(12, "0")}`;
const line = (row) => `${JSON.stringify(row)}\n`;

const typedRow = (promptId, content) => ({
  type: "user",
  promptId,
  origin: { kind: "human" },
  turnOrigin: "human",
  message: { role: "user", content },
});
const scheduledRows = (promptId, content) => [
  { type: "system", subtype: "scheduled_task_fire", content },
  {
    type: "user",
    isMeta: true,
    promptSource: "system",
    wakeupSource: "schedule_wakeup",
    scheduledTaskId: "task-1",
    promptId,
    message: { role: "user", content },
  },
];
const after_ = (promptId) => [
  { type: "assistant", message: { role: "assistant", content: "ok" } },
  { type: "user", promptId, message: { content: [{ type: "tool_result" }] } },
  { type: "user", promptId, isMeta: true, message: { content: "skill" } },
];

const write = (path, rows) => appendFileSync(path, rows.map(line).join(""));

const cases = [
  ["a typed yes counts", "ship it", (p, c) => [typedRow(p, c)], 0],
  ["a scheduled yes is dropped", "ship it", scheduledRows, 1],
  ["a scheduled bare yes is dropped", "yes", scheduledRows, 1],
  ["no row yet counts as before", "ship it", () => [], 0],
  [
    "a row that says nothing counts",
    "ship it",
    (p) => [{ type: "user", promptId: p }],
    0,
  ],
];

for (const [name, message, rows, code] of cases) {
  test(name, () => {
    const w = world();
    writeFileSync(w.log, "");
    w.prompt(message, id(1));
    write(w.log, [...rows(id(1), message), ...after_(id(1))]);
    const result = w.judge("ship");
    assert.equal(result.code, code, result.out);
  });
}

test("a scheduled no does not cancel the owner's yes", () => {
  const w = world();
  w.prompt("ship it", id(1));
  write(w.log, [typedRow(id(1), "ship it")]);
  w.prompt("don't ship", id(2));
  write(w.log, scheduledRows(id(2), "don't ship"));
  const { code, out } = w.judge("ship");
  assert.equal(code, 0, out);
  assert.ok(!out.includes("don't ship"), out);
});

const untrusted = [
  ["outside the projects folder", (w) => w.outside],
  ["missing", (w) => join(w.home, "gone.jsonl")],
  ["a folder", (w) => w.home],
];

for (const [name, pathOf] of untrusted) {
  test(`a transcript that is ${name} is not read`, () => {
    const w = world();
    writeFileSync(
      w.outside,
      scheduledRows(id(1), "ship it").map(line).join(""),
    );
    w.prompt("ship it", id(1), pathOf(w));
    assert.equal(w.judge("ship").code, 0);
  });
}

test(
  "a link out of the projects folder is not read",
  posixOnly("links"),
  () => {
    const w = world();
    writeFileSync(
      w.outside,
      scheduledRows(id(1), "ship it").map(line).join(""),
    );
    symlinkSync(w.outside, w.log);
    w.prompt("ship it", id(1));
    assert.equal(w.judge("ship").code, 0);
  },
);

const BIG = 50 * 1024 * 1024;

function fill(path, bytes) {
  const row = line({
    type: "assistant",
    message: { content: "x".repeat(900) },
  });
  const block = row.repeat(1000);
  for (let at = 0; at < bytes; at += block.length) appendFileSync(path, block);
}

test("a 50 MB transcript is read from the end", (t) => {
  const w = world();
  w.prompt("don't ship", id(1));
  w.prompt("ship it", id(2));
  write(w.log, scheduledRows(id(1), "don't ship"));
  fill(w.log, BIG);
  write(w.log, [...scheduledRows(id(2), "ship it"), ...after_(id(2))]);
  assert.ok(statSync(w.log).size >= BIG);
  const started = performance.now();
  const result = w.judge("ship");
  const took = Math.round(performance.now() - started);
  t.diagnostic(`asked on ${statSync(w.log).size} bytes: ${took} ms`);
  assert.equal(result.code, 1, result.out);
  assert.match(result.out, /nothing you wrote/);
});

test("a row near the end of a 50 MB transcript is found fast", (t) => {
  const w = world();
  w.prompt("ship it", id(3));
  writeFileSync(w.log, "");
  fill(w.log, BIG);
  write(w.log, [...scheduledRows(id(3), "ship it"), ...after_(id(3))]);
  const started = performance.now();
  assert.equal(w.judge("ship").code, 1);
  t.diagnostic(`recent row: ${Math.round(performance.now() - started)} ms`);
});
