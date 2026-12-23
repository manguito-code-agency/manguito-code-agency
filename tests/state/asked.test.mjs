import { after, test } from "node:test";
import assert from "node:assert/strict";
import { symlinkSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import {
  classifyMessage,
  recordKey,
} from "../../payload/core/lib/state/asked.mjs";
import { runAskedCommand } from "../../payload/core/lib/state/cli.mjs";
import { askedWorld, OTHER_SESSION, SESSION } from "../helpers/asked-world.mjs";
import { assertLinear } from "../helpers/linear-time.mjs";
import { posixOnly } from "../helpers/platform.mjs";

const worlds = [];
function world(kit) {
  const made = askedWorld(kit);
  worlds.push(made);
  return made;
}
after(() => worlds.forEach((made) => made.cleanup()));

const recorded = [
  ["/mca-ship", { ship: "/mca-ship" }],
  ["/mca-ship now", { ship: "/mca-ship" }],
  ["```\ncode\n```\n/mca-ship", { ship: "/mca-ship" }],
  ["```\ncode\n```\n\n/mca-ship now", { ship: "/mca-ship" }],
  ["  /mca-ship", { ship: "/mca-ship" }],
  ["please ship it", { ship: "ship it" }],
  ["/mca-checkpoint", { checkpoint: "/mca-checkpoint" }],
  ["/mca-draft now", { draft: "/mca-draft" }],
  ["/mca-handoff", { handoff: "/mca-handoff" }],
  ["/mca-cost", { cost: "/mca-cost" }],
  ["/mca-park a new idea", { park: "/mca-park" }],
  ["/mca-stop", { stop: "/mca-stop" }],
  ["thanks\n/mca-stop", { stop: "/mca-stop" }],
  ["ship it", { ship: "ship it" }],
  ["ok, ship it", { ship: "ship it" }],
  ["Yes please, push it.", { ship: "push it" }],
  ["Please open the PR.", { ship: "open the pr" }],
  ["It looks good. Ship this", { ship: "ship this" }],
  ["make a draft", { draft: "make a draft" }],
  ["go draft pr", { draft: "draft pr" }],
  ["checkpoint", { checkpoint: "checkpoint" }],
  ["now commit this locally", { checkpoint: "commit this locally" }],
  ["/mca-park ship it later", { park: "/mca-park" }],
  ["ship it please", { ship: "ship it" }],
  ["ship it now", { ship: "ship it" }],
  ["ship it alpha", { ship: "ship it" }],
  ["ship alpha please", { ship: "ship" }],
  ["great, ship it.", { ship: "ship it" }],
  ["ship it. thanks", { ship: "ship it" }],
  ["Ship it. Thank you!", { ship: "ship it" }],
  ["ship it. ok. Great. Go", { ship: "ship it" }],
  ["ship it\u00ad now", { ship: "ship it" }],
  ["checkpoint. ship it.", { checkpoint: "checkpoint", ship: "ship it" }],
  ["looks good, ship it", { ship: "ship it" }],
  ["Go ahead and ship it", { ship: "ship it" }],
  ["let's ship it", { ship: "ship it" }],
  ["perfect, open the PR please", { ship: "open the pr" }],
  ["nice and clean. Checkpoint", { checkpoint: "checkpoint" }],
  ["please ship it now", { ship: "ship it" }],
  ["lgtm, ship it", { ship: "ship it" }],
  ["ok ship", { ship: "ship" }],
  ["Ship it!", { ship: "ship it" }],
  ["> quoted line\nship it", { ship: "ship it" }],
  ["/review\nship it", { ship: "ship it" }],
  ["Reviewer said:\n> not yet\nship it", { ship: "ship it" }],
];

for (const [message, matched] of recorded) {
  test(`recorded: ${JSON.stringify(message)}`, () => {
    assert.deepEqual(
      classifyMessage(message, null, ["alpha"]).matched,
      matched,
    );
  });
}

const ignored = [
  "don't ship yet",
  "do not push it",
  "never ship it",
  "no, ship it",
  "wait, ship it",
  "should we ship?",
  "ship it?",
  "the ship skill is broken",
  "we could ship it later",
  "`ship it`",
  '"ship it"',
  "“ship it”",
  "he said `ship it and then",
  "Push it later, after the review.",
  "Ship nothing yet.",
  "Ship it — just kidding, wait.",
  "Ship date is Friday, right",
  "Draft PR is wrong; fix the title",
  "shipment",
  "relationship",
  "cost",
  "stop",
  "please stop",
  "park this idea",
  "handoff",
  "use /mca-ship when ready",
  "the /mca-ship command",
  "/mca-shipping",
  "`/mca-stop`",
  "```\n/mca-ship\n```",
  "```js\nrun()\n/mca-ship now\n```",
  "````\n/mca-ship\n````",
  "~~~\n/mca-ship\n~~~",
  "```\n/mca-ship",
  '"\n/mca-ship\n"',
  "\u201c\n/mca-ship\n\u201d",
  "`\n/mca-ship\n`",
  `${"a".repeat(4001)}\nship it`,
  "Ship tomorrow.",
  "ship soon",
  "ship monday",
  "Checkpoint reached.",
  "Ship it\u2014later.",
  "Ship it,later",
  "ship it\u200blater",
  "ship it\u2013later",
  "ship it\u2026later",
  "ship tonight",
  "ship afterwards",
  "ship eventually",
  "ship first",
  "Ship it. Just kidding.",
  "Ship it. Later.",
  "Ship it. Actually, wait.",
  "ship it... wait, no",
  "ship it. never mind",
  "Ship it. Cancel that.",
  "Ship it. Scratch that.",
  "Ship it. No.",
  "ship it\u2026 actually",
  "Checkpoint. Ship it. Wait.",
  "I think we should ship it",
  "not good, ship it",
  "if it looks good, ship it",
  "looks good, ship it later",
  "looks good, ship it alpha",
  "Push it back.",
  "push it back",
  "Push it off.",
  "Ship it off.",
  "push it aside",
  "Ship it maybe.",
  "Ship it, maybe.",
  "Ship it... maybe.",
  "Ship it someday",
  "Ship it tmrw",
  "Ship it lol",
  "lmao",
  "nah",
  "Ship it, jk",
  "Ship it. JK",
  "Ship it. Or not.",
  "Ship it. Don't.",
  "Ship it. On second thought, no.",
  "Ship it. Hmm, no.",
  "Open the PR. Stop.",
  "Ship it\nbut not yet",
  "Ship it!?",
  "Ship it?!",
  "Ship broken",
  "Ship it lat\u00ader",
  "Ship it lat\u200ber",
  "ship it beta",
  "/ship",
  "/ship 123",
  "  /ship",
  "ok /ship",
  "please /ship",
  "/draft",
  "/checkpoint",
  "/steward",
  "/commit",
  "/commit ship it",
  "ship it\n/commit",
  "/go ship it",
  "/ok ship it",
  "/please ship",
  "/yes, ship it",
  "/now ship",
  "/OK ship it",
  "/review. ship it",
  "/loop 5m check ci. ship it",
  "/Go. ship",
  "/ please ship it",
  "/please ship it",
  "  /please ship it",
  "ok. /go ship it",
  "Reviewer said:\n> ship it\nwhat do you think?",
  "> LGTM, ship it\nthoughts?",
  "  > ship it",
  "> > ship it",
  ">ship it",
  "> ship it\n> push it",
];

for (const message of ignored) {
  test(`not recorded: ${JSON.stringify(message.slice(0, 40))}`, () => {
    assert.deepEqual(classifyMessage(message).intents, []);
  });
}

const own = [
  ["a phrase the owner added", "dale", { ship: ["dale"] }, { ship: "dale" }],
  [
    "a multi-word phrase",
    "dale con eso",
    { ship: ["dale con eso"] },
    { ship: "dale con eso" },
  ],
  ["an entry that is not a list", "dale", { ship: "dale" }, {}],
  ["a phrase for a slash-only intent", "dale", { cost: ["dale"] }, {}],
  ["a phrase that is not text", "dale", { ship: [7, null] }, {}],
  ["a phrase over six words", "a b c d e f g", { ship: ["a b c d e f g"] }, {}],
];

for (const [name, message, extra, matched] of own) {
  test(`own phrases: ${name}`, () => {
    assert.deepEqual(classifyMessage(message, extra).matched, matched);
  });
}

test("a long message is classified in constant time", () => {
  assertLinear((size) => {
    const message = "word ".repeat(size);
    return () => classifyMessage(message);
  });
});

test("an owner message that asks is recorded and answered ok", () => {
  const w = world();
  w.say("ok, ship it");
  assert.deepEqual(w.ask("ship"), {
    code: 0,
    out: 'ok asked: ship ("ship it")\n',
    err: "",
  });
});

test("another intent is refused with its name", () => {
  const w = world();
  w.say("ship it");
  const result = w.ask("draft");
  assert.equal(result.code, 1);
  assert.equal(
    result.out,
    "refuse asked: your latest message does not ask for draft\n",
  );
});

test("the next message clears the record", () => {
  const w = world();
  w.say("ship it");
  w.say("what is left?");
  const result = w.ask("ship");
  assert.equal(result.code, 1);
  assert.match(result.out, /^refuse asked: no record/);
});

test("a record of another session is ignored", () => {
  const w = world();
  w.say("ship it", { session: OTHER_SESSION });
  assert.equal(w.ask("ship").code, 1);
  assert.equal(w.ask("ship", { session: OTHER_SESSION }).code, 0);
});

test("a session id that is not a UUID is not trusted", () => {
  const w = world();
  w.say("ship it", { session: "../x" });
  assert.equal(w.ask("ship", { session: "../x" }).code, 0);
});

test("--json prints the verdict, intent and phrase", () => {
  const w = world();
  w.say("/mca-stop");
  const { out } = w.ask("stop", { args: ["--json"] });
  assert.deepEqual(JSON.parse(out), {
    verdict: "ok",
    intent: "stop",
    matched: "/mca-stop",
    detail: 'stop ("/mca-stop")',
  });
});

test("the owner's own ship phrase is recorded", () => {
  const w = world({ rules: { git: { askPhrases: { ship: ["dale"] } } } });
  w.say("dale");
  assert.equal(w.ask("ship").out, 'ok asked: ship ("dale")\n');
});

test("Antigravity takes the newest fresh record of this workspace", () => {
  const w = world();
  w.say("ship it", { harness: "antigravity", session: "conv-1" });
  assert.equal(w.ask("ship", { session: "" }).code, 0);
});

test("Antigravity takes a record only inside the 10 minute window", () => {
  const w = world();
  w.say("ship it", { harness: "antigravity", session: "conv-1" });
  const inside = w.ask("ship", { session: "", now: Date.now() + 9 * 60_000 });
  assert.equal(inside.code, 0);
  const outside = w.ask("ship", { session: "", now: Date.now() + 11 * 60_000 });
  assert.equal(outside.code, 1);
});

test("Antigravity ignores a record of another workspace", () => {
  const first = world();
  const second = world();
  second.say("ship it", {
    harness: "antigravity",
    session: "conv-1",
    env: { MCA_HOOKS_DIR: first.hooksDir },
  });
  assert.equal(
    first.ask("ship", {
      session: "",
      extraEnv: { MCA_HOOKS_DIR: first.hooksDir },
    }).code,
    1,
  );
  assert.equal(
    second.ask("ship", {
      session: "",
      extraEnv: { MCA_HOOKS_DIR: first.hooksDir },
    }).code,
    0,
  );
});

const switchedOff = [
  ["the gate is off", { gates: { ownerAsk: { enabled: false } } }, {}],
  ["the skip variable is set", undefined, { MCA_SKIP_OWNER_ASK: "1" }],
];

for (const [name, kit, extraEnv] of switchedOff) {
  test(`${name}: a warn line and exit 0`, () => {
    const w = world(kit);
    w.say("ship it");
    assert.deepEqual(w.ask("ship", { extraEnv }), {
      code: 0,
      out: "warn asked: not recorded (gates.ownerAsk is off)\n",
      err: "",
    });
  });
}

function recordPath(w) {
  return join(w.hooksDir, "asked", `${recordKey(SESSION, w.workspace)}.json`);
}

const goodBody = (w, workspace = w.workspace) =>
  JSON.stringify({
    v: 1,
    intents: ["ship"],
    matched: { ship: "ship" },
    at: Date.now(),
    workspace,
  });

const badRecords = [
  ["malformed JSON", (w) => writeFileSync(recordPath(w), "{nope")],
  ["a wrong shape", (w) => writeFileSync(recordPath(w), '{"v":2}')],
  [
    "an unknown intent",
    (w) =>
      writeFileSync(recordPath(w), goodBody(w).replace('["ship"]', '["rm"]')),
  ],
  [
    "a record over 4 KiB",
    (w) => writeFileSync(recordPath(w), `${goodBody(w)}${" ".repeat(5000)}`),
  ],
  [
    "another workspace's record",
    (w) =>
      writeFileSync(recordPath(w), goodBody(w, join(w.workspace, "other"))),
  ],
];

for (const [name, plant] of badRecords) {
  test(`reader refuses ${name}`, () => {
    const w = world();
    w.say("continue");
    plant(w);
    assert.equal(w.ask("ship").code, 1);
  });
}

test("reader refuses a record that is a link", posixOnly("links"), () => {
  const w = world();
  w.say("continue");
  writeFileSync(join(w.home, "real.json"), goodBody(w));
  symlinkSync(join(w.home, "real.json"), recordPath(w));
  assert.equal(w.ask("ship").code, 1);
});

test("reader refuses a record that is a FIFO", posixOnly("fifo"), () => {
  const w = world();
  w.say("continue");
  spawnSync("mkfifo", [recordPath(w)]);
  assert.equal(w.ask("ship").code, 1);
});

test("a folder that is not private is never read", posixOnly("modes"), () => {
  const w = world();
  w.say("ship it");
  spawnSync("chmod", ["755", join(w.hooksDir, "asked")]);
  assert.equal(w.ask("ship").code, 1);
});

function runWith(w, argv, out, err) {
  return runAskedCommand([...argv, "--workspace", w.workspace], {
    cwd: w.workspace,
    env: w.env,
    write: (text) => out.push(text),
    writeErr: (text) => err.push(text),
  });
}

const usageCases = [
  ["no intent", []],
  ["an unknown intent", ["dance"]],
  ["two intents", ["ship", "draft"]],
];

for (const [name, argv] of usageCases) {
  test(`usage: ${name} exits 2`, () => {
    const w = world();
    const out = [];
    const err = [];
    const code = runWith(w, argv, out, err);
    assert.equal(code, 2);
    assert.match(err.join(""), /^Usage: mca\.mjs asked/);
  });
}
