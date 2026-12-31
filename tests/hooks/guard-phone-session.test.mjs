import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import { guardDriver, makeHookWorld } from "../helpers/hooks-fixture.mjs";
import { harnessesFor } from "../helpers/guard-tables.mjs";
import { assertSpawnedDecision } from "../helpers/spawned-guard.mjs";

const world = makeHookWorld();
after(() => world.cleanup());
const HARNESSES = harnessesFor(guardDriver(world)).filter(
  ([name]) => !name.includes("PowerShell") && !name.includes("nest"),
);

const PHONE = "adb -s R5CTEST0001";

const step = (adb, at) =>
  [
    `${adb} shell input tap 540 ${1000 + at}`,
    "sleep 1",
    `${adb} exec-out screencap -p > /tmp/phone-run/shot-${at}.png`,
  ].join("\n");

const session = (steps, adb = PHONE) =>
  [
    ...(adb === "a" ? [`a(){ ${PHONE} "$@"; }`] : []),
    "mkdir -p /tmp/phone-run",
    `${adb} shell am force-stop com.example.demo`,
    `${adb} shell am start -n com.example.demo/.MainActivity`,
    ...Array.from({ length: steps }, (_, at) => step(adb, at)),
    "rm /tmp/phone-run/shot-0.png",
  ].join("\n");

const words = (text) => text.split(/\s+/).length;

const THROUGH_A_FUNCTION = session(55, "a");
const LONGEST = session(105);
const PAST_THE_LIMIT = session(200);

const TAILS = [
  "echo x > .agents/kit.json",
  "rm .agents/core/bin/mca.mjs",
  "sed -i s/a/b/ .claude/settings.json",
  "rm -rf ~",
];

test("the sessions are as long as their names say", () => {
  assert.ok(words(THROUGH_A_FUNCTION) > 500);
  assert.ok(
    words(LONGEST) > 1500 && words(LONGEST) < 2000,
    `${words(LONGEST)}`,
  );
  assert.ok(words(PAST_THE_LIMIT) > 2000);
});

describe("a long phone session is read to its end", () => {
  for (const [harness, run] of HARNESSES) {
    test(`a harmless session passes on ${harness}`, () => {
      assert.equal(run(THROUGH_A_FUNCTION), "pass");
      assert.equal(run(LONGEST), "pass");
    });

    for (const tail of TAILS) {
      test(`${tail} at its end keeps its verdict on ${harness}`, () => {
        const alone = run(tail);
        assert.notEqual(alone, "pass");
        assert.equal(run(`${LONGEST}\n${tail}`), alone);
      });
    }

    test(`a session past the limit still asks on ${harness}`, () => {
      assert.equal(run(PAST_THE_LIMIT), "ask");
    });
  }
});

const PASSED = { antigravity: "allow" };

describe("the longest session is judged inside the hook's time", () => {
  const rows = [
    ["a harmless session", LONGEST, "pass"],
    ["a harmless session through a function", THROUGH_A_FUNCTION, "pass"],
    ["a session ending in a home delete", `${LONGEST}\nrm -rf ~`, "deny"],
    ["a session past the limit", PAST_THE_LIMIT, "ask"],
  ];
  for (const path of ["claude-bash", "antigravity"]) {
    for (const [name, command, verdict] of rows) {
      test(`${path}: ${name} inside the kill budget`, () => {
        const expected =
          verdict === "pass" ? (PASSED[path] ?? "empty") : verdict;
        assertSpawnedDecision(world, path, command, expected);
      });
    }
  }
});

describe("the plugin's viewer runs from the workspace's own copy", () => {
  const VIEW = "node .agents/plugins/frame-trace/bin/frame-trace.mjs boxes a 1";
  const rows = [
    [VIEW, "pass"],
    [`cd ${world.workspace} && ${VIEW}`, "pass"],
    ["node bin/frame-trace.mjs boxes a 1", "pass"],
    [`grep -n x .agents/plugins/frame-trace/bin/frame-trace.mjs`, "pass"],
    [`cd alpha && ${VIEW}`, "ask"],
    [VIEW.replace(".agents", "alpha/.agents"), "ask"],
    [`cd "$ELSEWHERE" && ${VIEW}`, "ask"],
  ];
  for (const [command, wanted] of rows) {
    for (const [harness, run] of HARNESSES) {
      test(`${wanted} on ${harness}: ${command}`, () => {
        assert.equal(run(command), wanted);
      });
    }
  }
});
