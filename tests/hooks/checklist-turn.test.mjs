import { after, test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { parseOut } from "../helpers/hooks-fixture.mjs";
import {
  AGENT,
  DAY_MS,
  HEADER,
  cleanWorlds,
  stop,
  world,
} from "../helpers/checklist-world.mjs";
import {
  human,
  toolCall,
  toolResult,
  writeTranscript,
} from "../helpers/transcript-turn.mjs";

after(cleanWorlds);

function each(rows, title, body) {
  for (const row of rows) test(title(row), () => body(row));
}

const ASK = [toolCall("q1", "AskUserQuestion"), toolResult("q1")];

function quiet(options = {}) {
  return world({ fileAge: 5 * DAY_MS, ...options });
}

function verdict(w) {
  const out = parseOut(stop(w));
  return out?.decision ?? (out ? "warn" : "pass");
}

function statusTable(statuses) {
  const rows = statuses.map((s, i) => `| ${i + 1} | Step | lead | ${s} |`);
  return `${HEADER}${rows.join("\n")}\n`;
}

const turnCases = [
  ["an owner skip", [human("skip the test")], "block"],
  ["an uppercase status word", [human("SHIP it")], "block"],
  ["a word inside punctuation", [human("ok, approved.")], "block"],
  ["a longer word", [human("the shipment arrives")], "pass"],
  ["skipping", [human("I am skipping lunch")], "pass"],
  ["no status word", [human("keep going")], "pass"],
  ["a finished subagent", [human("go"), ...AGENT], "block"],
  [
    "a subagent that errored",
    [
      human("go"),
      toolCall("a1", "Agent"),
      toolResult("a1", { is_error: true }),
    ],
    "pass",
  ],
  [
    "a finished Task call",
    [human("go"), toolCall("a1", "Task"), toolResult("a1")],
    "block",
  ],
  ["an answered question", [human("go"), ...ASK], "block"],
  [
    "another tool's result",
    [human("go"), toolCall("b1", "Bash"), toolResult("b1")],
    "pass",
  ],
  ["a result before the owner message", [...AGENT, human("go")], "pass"],
  [
    "a sidechain result",
    [
      human("go"),
      toolCall("a1", "Agent"),
      { ...toolResult("a1"), isSidechain: true },
    ],
    "pass",
  ],
];

each(
  turnCases,
  ([name, , want]) => `unsaved checklist, ${name} -> ${want}`,
  ([name, entries, want]) => {
    const w = quiet();
    writeTranscript(w.transcript, entries);
    assert.equal(verdict(w), want, name);
  },
);

each(
  turnCases.filter(([, , want]) => want === "block"),
  ([name]) => `checklist saved during the turn, ${name} -> pass`,
  ([, entries]) => {
    const w = quiet({ checklistAge: 100 });
    writeTranscript(w.transcript, entries);
    assert.equal(verdict(w), "pass");
  },
);

const ownerWords = [
  ["replace the blue with green", "pass"],
  ["drop the shadow", "pass"],
  ["make the line stop at the edge", "pass"],
  ["done with the header, a bit smaller", "pass"],
  ["pause the animation", "pass"],
  ["drop it", "block"],
  ["Stop.", "block"],
  ["done", "block"],
  ["replace this step", "block"],
  ["pause here", "block"],
  ["skip the test", "block"],
];

each(
  ownerWords,
  ([text, want]) => `unsaved checklist, the owner said "${text}" -> ${want}`,
  ([text, want]) => {
    const w = quiet();
    writeTranscript(w.transcript, [human(text)]);
    assert.equal(verdict(w), want);
  },
);

test("the block names the topic, the reason and the status words", () => {
  const w = quiet();
  writeTranscript(w.transcript, [human("skip the test and ship"), ...AGENT]);
  const { reason } = parseOut(stop(w));
  assert.match(reason, /feature-x \(.*human-plan\/feature-x\/CHECKLIST\.md\)/);
  assert.match(reason, /a subagent finished and the owner said skip, ship/);
  assert.match(
    reason,
    /skipped \(why, who said\), replaced \(by what\), stopped \(what it left\) or done \(proof\)/,
  );
  assert.match(reason, /MCA_SKIP_CHECKLIST=1/);
});

test("a continuation, a subagent and the skip variable never trigger", () => {
  const w = quiet();
  writeTranscript(w.transcript, [human("skip it")]);
  assert.equal(stop(w, { stop_hook_active: true }), "");
  assert.equal(stop(w, { agent_id: "sub-1" }), "");
  assert.equal(
    w.run("claude", "stop", w.fixture("claude", "stop"), {
      MCA_SKIP_CHECKLIST: "1",
    }),
    "",
  );
});

test("an unreadable transcript never holds the stop", () => {
  for (const w of [quiet(), world({ fileAge: 1000 })]) {
    writeFileSync(w.transcript, "not json at all\n{broken");
    assert.equal(verdict(w), "pass");
  }
});

test("a topic with every row closed is not named by a status word", () => {
  const w = quiet({ rows: ["| 1 | Build | lead | done (proof) |"] });
  writeTranscript(w.transcript, [human("ship it")]);
  assert.equal(verdict(w), "pass");
});

test("antigravity warns on a status word and queues the message", () => {
  const w = quiet();
  writeTranscript(w.transcript, [human("pause here")]);
  const out = parseOut(
    w.run("antigravity", "stop", w.fixture("antigravity", "stop")),
  );
  assert.deepEqual(out, { decision: "allow" });
  const next = parseOut(
    w.run("antigravity", "prompt", w.fixture("antigravity", "pre-invocation")),
  );
  assert.match(
    next.injectSteps[0].systemMessage.systemMessage,
    /not updated this turn/,
  );
});

const consistencyCases = [
  [
    "a Done count below the closed rows",
    `Updated: today | Done: 3 of 5\n\n${statusTable(["done", "done", "done", "done", "todo"])}`,
    /Done: 3 of 5.*4 of 5 done.*Write Done: 4 of 5/,
  ],
  [
    "a Done total that is not the row count",
    `Done: 1 of 9\n\n${statusTable(["done", "todo"])}`,
    /Write Done: 1 of 2/,
  ],
  [
    "a stopped row counted as closed",
    `Done: 1 of 1\n\n${statusTable(["stopped (left a branch)"])}`,
    /Write Done: 0 of 1/,
  ],
  [
    "a waiting row counted as done",
    `Done: 2 of 2\n\n${statusTable(["done", "waiting (your test)"])}`,
    /Write Done: 1 of 2, 1 waiting for you\./,
  ],
  [
    "a wrong waiting number",
    `Done: 1 of 2, 2 waiting for you\n\n${statusTable(["done", "waiting (x)"])}`,
    /1 of 2 done, 1 waiting\)\. Write Done: 1 of 2, 1 waiting for you/,
  ],
  [
    "a waiting row under a released heading",
    `## Released\n\n${statusTable(["done", "waiting (x)"])}`,
    /rows 2 are still open/,
  ],
  [
    "open rows under a released heading",
    `## Phase 1 (released)\n\n${statusTable(["done", "todo", "stopped (x)"])}`,
    /rows 2, 3 are still open under "Phase 1 \(released\)", which says released or shipped/,
  ],
  [
    "open rows under a line saying shipped",
    `## Phase 2\n\nThis was shipped in 0.2.\n\n${statusTable(["running"])}`,
    /rows 1 are still open under "Phase 2"/,
  ],
];

each(
  consistencyCases,
  ([name]) => `warns on ${name}`,
  ([, text, pattern]) => {
    const w = quiet({ text });
    const out = parseOut(stop(w));
    assert.equal(out.decision, undefined);
    assert.match(out.systemMessage, /Checklist counts or rows do not match:/);
    assert.match(out.systemMessage, pattern);
  },
);

const consistentCases = [
  [
    "a waiting count of its own",
    `Done: 2 of 8, 1 waiting for you\n\n${statusTable(["done", "done", "waiting (x)", "todo", "todo", "todo", "todo", "todo"])}`,
  ],
  [
    "an older Done line that leaves waiting out",
    `Done: 1 of 2\n\n${statusTable(["done", "waiting (x)"])}`,
  ],
  [
    "a matching Done count",
    `Done: 4 of 5\n\n${statusTable(["done", "skipped (x, owner)", "replaced (by 7)", "cancelled", "stopped (x)"])}`,
  ],
  [
    "a Done line over a section without rows",
    "Done: 9 of 9\n\n## Notes\n\ntext\n",
  ],
  [
    "a longer word in the heading",
    `## The shipment\n\n${statusTable(["todo"])}`,
  ],
  [
    "open rows in an unreleased section",
    `## Phase 2\n\n${statusTable(["todo"])}`,
  ],
  [
    "closed rows in a released section",
    `## Released\n\n${statusTable(["done", "skipped (x)"])}`,
  ],
];

each(
  consistentCases,
  ([name]) => `no warning for ${name}`,
  ([, text]) => {
    const w = quiet({ text, checklistAge: 100 });
    assert.equal(verdict(w), "pass");
  },
);

test("consistency runs on a checklist older than the window", () => {
  const w = quiet({
    text: `## Phase 1 released\n\n${statusTable(["todo"])}`,
    checklistAge: 30 * DAY_MS,
  });
  assert.match(parseOut(stop(w)).systemMessage, /still open/);
});

test("an unrecorded step and a consistency issue share one block", () => {
  const w = world({
    text: `Done: 5 of 5\n\n${statusTable(["running"])}`,
  });
  writeTranscript(w.transcript, [human("go"), ...AGENT]);
  const { decision, reason } = parseOut(stop(w));
  assert.equal(decision, "block");
  assert.match(reason, /Checklist not updated/);
  assert.match(reason, /Checklist counts or rows do not match:/);
});

test("a 1 MB checklist and transcript stay inside the deadline", () => {
  const rows = Array.from(
    { length: 24_000 },
    (_, i) => `| ${i} | Step | lead | running |`,
  );
  const w = quiet({ text: `Done: 0 of 1\n\n${HEADER}${rows.join("\n")}\n` });
  const filler = Array.from({ length: 6000 }, (_, i) =>
    toolCall(`t${i}`, "Bash"),
  );
  writeTranscript(w.transcript, [human("skip it"), ...filler, ...AGENT]);
  const started = Date.now();
  const out = parseOut(stop(w));
  assert.equal(out.decision, "block");
  assert.ok(Date.now() - started < 3000);
});
