import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { patternList } from "../../payload/core/lib/hooks/shell-patterns.mjs";
import { makeHookWorld } from "../helpers/hooks-fixture.mjs";
import { assertSpawnedDecision } from "../helpers/spawned-guard.mjs";

const CAPPED = { NODE_OPTIONS: "--max-old-space-size=512" };
const MARKER = "marker.txt";

const LISTS = [
  ["an entry with many ** inside names", [`${"a**/".repeat(22)}x`]],
  ["a very long entry", [`${"a/**b".repeat(20000)}{c,d}`]],
  ["a long entry of braces", ["{a,b}".repeat(5000)]],
  [
    "thousands of entries",
    Array.from({ length: 4000 }, (_, at) => `dir${at}/a**b/{c,d}*/x${at}`),
  ],
];

function changedSinceInit(entries) {
  const world = makeHookWorld();
  const path = join(world.workspace, ".agents", "kit.json");
  const kit = JSON.parse(readFileSync(path, "utf8"));
  kit.gates.guard = { ...kit.gates.guard, readOnlyPaths: entries };
  writeFileSync(path, JSON.stringify(kit));
  return world;
}

for (const [name, entries] of LISTS) {
  describe(`a changed kit.json with ${name}`, () => {
    const world = changedSinceInit([MARKER, ...entries]);
    after(() => world.cleanup());

    for (const command of [
      "touch .agents/kit.json",
      "touch .agents/kit.jso?",
      `touch ${MARKER}`,
      "ls out?; touch .agents/kit.json",
    ]) {
      test(`${command} is deny inside the hook limit`, () => {
        assertSpawnedDecision(world, "claude-bash", command, "deny", CAPPED);
      });
    }
  });
}

describe("one matcher reads ** inside a name", () => {
  const list = patternList([{ root: "/w", glob: "api/a**b/x.ts" }]);

  for (const [path, sure] of [
    ["/w/api/ab/x.t?", true],
    ["/w/api/a-b/x.t?", true],
    ["/w/api/a/b/x.t?", true],
    ["/w/api/a1/2/3b/x.t?", true],
    ["/w/api/a/x.t?", null],
    ["/w/api/b/x.t?", null],
  ]) {
    test(`${path} is ${sure === null ? "not listed" : "listed"}`, () => {
      assert.equal(list(path)?.sure ?? null, sure);
    });
  }
});
