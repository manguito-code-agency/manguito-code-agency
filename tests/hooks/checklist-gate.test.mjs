import { after, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { readSession } from "../../payload/core/lib/hooks/gates/checklist-session.mjs";
import { staleChecklists } from "../../payload/core/lib/hooks/gates/checklist.mjs";
import { parseOut } from "../helpers/hooks-fixture.mjs";
import {
  DAY_MS,
  DONE,
  HEADER,
  OPEN,
  SESSION,
  cleanWorlds,
  finishedAgent,
  own,
  prompt,
  setAge,
  stop,
  world,
} from "../helpers/checklist-world.mjs";
import { posixOnly } from "../helpers/platform.mjs";
import { human, writeTranscript } from "../helpers/transcript-turn.mjs";

after(cleanWorlds);

const unrecorded = (options = {}) => {
  const w = world(options);
  finishedAgent(w);
  return w;
};

const reminder = (w) =>
  parseOut(prompt(w))?.hookSpecificOutput.additionalContext ?? "";

test("an unrecorded step blocks the stop once with the topic and path", () => {
  const w = unrecorded();
  const held = parseOut(stop(w));
  assert.equal(held.decision, "block");
  assert.match(held.reason, /feature-x/);
  assert.match(held.reason, /human-plan\/feature-x\/CHECKLIST\.md/);
  assert.match(held.reason, /Updated line/);
  assert.equal(stop(w, { stop_hook_active: true }), "");
});

test("every unrecorded topic is named", () => {
  const w = unrecorded();
  const second = join(w.workspace, ".agents/state/human-plan/feature-y");
  mkdirSync(second);
  writeFileSync(join(second, "CHECKLIST.md"), `${HEADER}${OPEN}\n`);
  setAge(join(second, "CHECKLIST.md"), 60_000);
  own(w, { topics: ["feature-y"] });
  const held = parseOut(stop(w));
  assert.match(held.reason, /feature-x/);
  assert.match(held.reason, /feature-y/);
});

function table(header, rows) {
  const cells = header.split("|").length - 2;
  const rule = `|${" --- |".repeat(cells)}`;
  return `${header}\n${rule}\n${rows.join("\n")}\n`;
}

const MIXED = [
  ...Array.from(
    { length: 13 },
    (_, i) => `| ${i + 1} | Step | lead | done (proof) |`,
  ),
  ...Array.from(
    { length: 9 },
    (_, i) => `| ${i + 14} | Step | lead | waiting (on phase 1 test) |`,
  ),
];
const BOARD =
  "| # | Decision | Default |\n| --- | --- | --- |\n| 1 | Pick | none |\n";

const quietCases = [
  ["done plus waiting rows", { rows: MIXED }],
  ["waiting only", { rows: ["| 1 | Build | lead | waiting (on review) |"] }],
  ["an emoji done", { rows: ["| 1 | Build | lead | \u2705 done |"] }],
  ["skipped", { rows: ["| 1 | Build | lead | skipped |"] }],
  ["cancelled", { rows: ["| 1 | Build | lead | cancelled (dropped scope) |"] }],
  ["n/a", { rows: ["| 1 | Build | lead | n/a |"] }],
  [
    "a second numbered table has no status column",
    { text: `${HEADER}${DONE}\n\n${BOARD}` },
  ],
  [
    "the status column is not last and closed",
    { text: table("| # | Status | Step |", ["| 1 | done | Build |"]) },
  ],
  [
    "an escaped pipe stays inside its cell",
    { text: `${HEADER}| 1 | Build a\\|b | lead | done |\n` },
  ],

  ["all rows done", { rows: [DONE] }],
  ["checklist newer than every change", { checklistAge: 100, fileAge: 5000 }],
  ["checklist outside the recency window", { checklistAge: 11 * DAY_MS }],
  [
    "gate switched off in kit.json",
    { kit: { gates: { checklist: { enabled: false } } } },
  ],
];

for (const [name, options] of quietCases) {
  test(`no block when ${name}`, () => {
    const w = world(options);
    assert.equal(stop(w), "");
    assert.equal(prompt(w), "");
  });
}

const openCases = [
  [
    "an emoji running",
    { rows: ["| 1 | Build | lead | \uD83D\uDD04 running |"] },
  ],
  ["failed", { rows: ["| 1 | Build | lead | failed (tests) |"] }],
  ["todo", { rows: ["| 1 | Build | lead | todo |"] }],
  ["an unknown status", { rows: ["| 1 | Build | lead | blocked |"] }],
  ["an empty status", { rows: ["| 1 | Build | lead |  |"] }],
  ["one open row among done and waiting", { rows: [...MIXED, OPEN] }],
  [
    "the status column is not last",
    { text: table("| # | Status | Step |", ["| 1 | running | Build |"]) },
  ],
  [
    "an escaped pipe before the status cell",
    { text: `${HEADER}| 1 | Build a\\|b | lead | running |\n` },
  ],
  [
    "an open table after a closed one",
    { text: `${HEADER}${DONE}\n\n${HEADER}${OPEN}\n` },
  ],
];

for (const [name, options] of openCases) {
  test(`reminds when ${name}`, () => {
    assert.match(reminder(world(options)), /feature-x/);
  });
}

test("changed files alone remind at the prompt and never hold the stop", () => {
  const w = world({});
  assert.equal(stop(w), "");
  assert.match(reminder(w), /Checklist out of date: feature-x/);
});

test("after a finished step five tweaks in a row never block", () => {
  const w = world({ checklistAge: 100, fileAge: 5000 });
  finishedAgent(w);
  assert.equal(stop(w), "");
  for (const turn of [1, 2, 3, 4, 5]) {
    own(w, { files: { [w.changed]: -turn * 1000 } });
    writeTranscript(w.transcript, [human(`a bit smaller ${turn}`, 0)]);
    assert.match(reminder(w), /feature-x/);
    assert.equal(stop(w), "", `tweak ${turn}`);
  }
});

const chats = [
  ["the chat that owns the checklist", {}, "block"],
  ["another chat", { session_id: "sess-other" }, "pass"],
];

for (const [name, extra, want] of chats) {
  test(`a finished subagent with an unrecorded step in ${name} -> ${want}`, () => {
    const w = unrecorded();
    assert.equal(parseOut(stop(w, extra))?.decision ?? "pass", want);
  });
}

function severalTopics(changeAge) {
  const w = world({ checklistAge: 60_000, fileAge: changeAge });
  const newer = join(w.workspace, ".agents/state/human-plan/feature-y");
  mkdirSync(newer);
  writeFileSync(join(newer, "CHECKLIST.md"), `${HEADER}${OPEN}\n`);
  setAge(join(newer, "CHECKLIST.md"), 20_000);
  own(w, { topics: ["feature-y"] });
  const ctx = {
    config: {},
    workspace: w.workspace,
    repoDirs: () => [join(w.workspace, "alpha")],
  };
  return staleChecklists(ctx, readSession(SESSION, w.env)).map(
    (topic) => topic.name,
  );
}

test("a change newer than every topic marks all of them stale", () => {
  assert.deepEqual(severalTopics(1000).sort(), ["feature-x", "feature-y"]);
});

test("a change between two topics marks only the older one stale", () => {
  assert.deepEqual(severalTopics(40_000), ["feature-x"]);
});

test("a change older than every topic marks none stale", () => {
  assert.deepEqual(severalTopics(5000_000), []);
});

test(
  "the checklist hook runs no program named in the repo's settings",
  posixOnly("shell monitor"),
  () => {
    const w = world({});
    const repo = join(w.workspace, "alpha");
    const marker = join(w.workspace, "ran");
    const program = join(w.workspace, "monitor.sh");
    writeFileSync(program, `#!/bin/sh\ntouch '${marker}'\n`, { mode: 0o755 });
    execFileSync("git", ["-C", repo, "config", "core.fsmonitor", program]);
    assert.match(reminder(w), /feature-x/);
    assert.equal(existsSync(marker), false);
  },
);

test("the block message ends with the opt-out line", () => {
  const lines = parseOut(stop(unrecorded())).reason.split("\n");
  assert.match(lines.at(-1), /gates\.checklist\.enabled.*MCA_SKIP_CHECKLIST=1/);
});

test("an expired deadline fails open and a normal one finds the topic", () => {
  const w = world({});
  const ctx = {
    config: {},
    workspace: w.workspace,
    repoDirs: () => [join(w.workspace, "alpha")],
  };
  const log = readSession(SESSION, w.env);
  assert.deepEqual(staleChecklists(ctx, log, { deadlineMs: -1 }), []);
  assert.equal(staleChecklists(ctx, log).length, 1);
});

test(
  "a topic folder that is a link out of the workspace is not read",
  posixOnly("symlink"),
  () => {
    const w = world({});
    const ctx = {
      config: {},
      workspace: w.workspace,
      repoDirs: () => [join(w.workspace, "alpha")],
    };
    const topic = join(w.workspace, ".agents/state/human-plan/feature-x");
    const away = `${w.workspace}-away`;
    const log = readSession(SESSION, w.env);
    assert.equal(staleChecklists(ctx, log).length, 1);
    renameSync(topic, away);
    symlinkSync(away, topic);
    try {
      assert.deepEqual(staleChecklists(ctx, log), []);
    } finally {
      rmSync(away, { recursive: true, force: true });
    }
  },
);

test("a planted topic name never leaves the human-plan folder", () => {
  const w = world({});
  own(w, { session: "sess-planted", topics: ["../..", "a/b", "..", "ok-1"] });
  const { topics } = readSession("sess-planted", w.env);
  assert.deepEqual([...topics], ["ok-1"]);
});

test(
  "a linked session record is neither read nor written",
  posixOnly("symlink"),
  () => {
    const w = world({});
    const away = join(w.workspace, "planted.jsonl");
    writeFileSync(away, `${JSON.stringify({ topic: "feature-x" })}\n`);
    symlinkSync(away, join(w.env.MCA_HOOKS_DIR, "sess-linked.checklist.jsonl"));
    own(w, { session: "sess-linked", topics: ["other"] });
    assert.equal(readSession("sess-linked", w.env).topics.size, 0);
    assert.doesNotMatch(readFileSync(away, "utf8"), /other/);
  },
);

test("a session record past its limit keeps every claim", () => {
  const w = world({});
  own(w, { session: "sess-long", topics: ["early"] });
  const files = Object.fromEntries(
    Array.from({ length: 4000 }, (_, i) => [`/x/${"a".repeat(300)}${i}`, 0]),
  );
  own(w, { session: "sess-long", files });
  own(w, { session: "sess-long", files });
  const log = readSession("sess-long", w.env);
  assert.deepEqual([...log.topics], ["early"]);
  assert.equal(log.writes.size, 2000);
  const file = join(w.env.MCA_HOOKS_DIR, "sess-long.checklist.jsonl");
  assert.ok(statSync(file).size < 1024 * 1024);
});

test("a human-plan folder outside the workspace is a no-op", () => {
  const outside = `${basename(tmpdir())}-mca-out-${process.pid}`;
  const w = world({
    kit: { gates: { checklist: { humanPlanDir: `../${outside}` } } },
  });
  const dir = join(w.workspace, "..", outside, "feature-z");
  mkdirSync(dir, { recursive: true });
  try {
    writeFileSync(join(dir, "CHECKLIST.md"), `${HEADER}${OPEN}\n`);
    setAge(join(dir, "CHECKLIST.md"), 60_000);
    assert.equal(stop(w), "");
  } finally {
    rmSync(join(w.workspace, "..", outside), { recursive: true, force: true });
  }
});

test("a narrower window from kit.json applies", () => {
  const w = world({
    kit: { gates: { checklist: { windowDays: 1 } } },
    checklistAge: 2 * DAY_MS,
  });
  assert.equal(stop(w), "");
});

test("the skip variable and subagents are never blocked", () => {
  const w = unrecorded();
  assert.equal(
    w.run("claude", "stop", w.fixture("claude", "stop"), {
      MCA_SKIP_CHECKLIST: "1",
    }),
    "",
  );
  assert.equal(stop(w, { agent_id: "sub-1" }), "");
});

test("no human-plan folder is a no-op", () => {
  const w = world({});
  rmSync(join(w.workspace, ".agents/state/human-plan"), { recursive: true });
  assert.equal(stop(w), "");
  assert.equal(prompt(w), "");
});

test("a workspace without git repos fails open", () => {
  const w = world({});
  rmSync(join(w.workspace, "alpha"), { recursive: true });
  assert.equal(stop(w), "");
});

test("an unreadable checklist fails open", () => {
  const w = world({});
  rmSync(w.checklist);
  mkdirSync(w.checklist);
  assert.equal(stop(w), "");
});

test("the prompt adds one context line about the stale topic", () => {
  const w = world({});
  const out = parseOut(prompt(w));
  assert.equal(stop(w), "");
  assert.equal(out.hookSpecificOutput.hookEventName, "UserPromptSubmit");
  assert.match(out.hookSpecificOutput.additionalContext, /feature-x/);
  assert.equal(out.decision, undefined);
});

test("antigravity never blocks the stop and queues the message for the next invocation", () => {
  const w = world({});
  writeTranscript(w.transcript, [human("skip it", 0)]);
  const out = parseOut(
    w.run("antigravity", "stop", w.fixture("antigravity", "stop")),
  );
  assert.deepEqual(out, { decision: "allow" });
  const next = parseOut(
    w.run("antigravity", "prompt", w.fixture("antigravity", "pre-invocation")),
  );
  assert.match(
    next.injectSteps[0].systemMessage.systemMessage,
    /not updated this turn|Checklist out of date/,
  );
});
