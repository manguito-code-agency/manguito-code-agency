import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  isWeaker,
  replay,
  wrappedInner,
} from "../../payload/core/lib/guard-check/differential.mjs";
import { HARNESS_PATHS } from "../../payload/core/lib/guard-check/judge.mjs";

const WORLD = { workspace: "/ws", home: "/home" };
const GLUED = "time -p(git commit -m x)";
const INNER = "git commit -m x";
const PLAIN = "git push -f origin main";

const SHELL_PATHS = HARNESS_PATHS.filter(
  (path) => path !== "claude-powershell",
);

function judgeOf(table) {
  return (path, command) => table[`${path} ${command}`] ?? table[command];
}

function replayOne(command, base, current, powershell = {}) {
  const neutral = { [`claude-powershell ${command}`]: "pass" };
  return replay({
    commands: [command],
    judgeBase: judgeOf({ ...base, ...neutral, ...powershell.base }),
    judgeCurrent: judgeOf({ ...current, ...neutral, ...powershell.current }),
    world: WORLD,
  });
}

describe("glued forms", () => {
  const rows = [
    ["time -p(x)", "x"],
    ["time --(x y)", "x y"],
    ["time -p --(x)", "x"],
    ["time -p()", null],
    ["time (x)", null],
    ["x", null],
    ["{ x; } &>/dev/null", "x"],
    ["f(){ x; } &>>/dev/null; f", "x"],
    ["x; 2>/dev/null", "x"],
  ];
  for (const [command, inner] of rows) {
    test(`${command} has inner ${inner}`, () => {
      assert.equal(wrappedInner(command), inner);
    });
  }
});

describe("reference verdict", () => {
  const rows = [
    [
      "the base asked only because it could not read the glue",
      { [GLUED]: "ask", [INNER]: "pass" },
      { [GLUED]: "pass" },
      0,
    ],
    [
      "the base read the glue and both sides ask",
      { [GLUED]: "ask", [INNER]: "deny" },
      { [GLUED]: "ask" },
      0,
    ],
    [
      "the base did not read the glue and passed a risky inner",
      { [GLUED]: "pass", [INNER]: "deny" },
      { [GLUED]: "pass" },
      0,
    ],
    [
      "the base denied the glued form, passed the inner one, and this guard passes",
      { [GLUED]: "deny", [INNER]: "pass" },
      { [GLUED]: "pass" },
      SHELL_PATHS.length,
    ],
    [
      "the base asked on the glued form, denied the inner one, and this guard passes",
      { [GLUED]: "ask", [INNER]: "deny" },
      { [GLUED]: "pass" },
      SHELL_PATHS.length,
    ],
    [
      "the base asked on both readings and this guard passes",
      { [GLUED]: "ask", [INNER]: "ask" },
      { [GLUED]: "pass" },
      SHELL_PATHS.length,
    ],
    [
      "the base denied on both readings and this guard asks",
      { [GLUED]: "deny", [INNER]: "deny" },
      { [GLUED]: "ask" },
      SHELL_PATHS.length,
    ],
  ];
  for (const [name, base, current, weaker] of rows) {
    test(`${name}: ${weaker} weaker`, () => {
      assert.equal(replayOne(GLUED, base, current).weaker.length, weaker);
    });
  }

  test("a plain command is compared on itself", () => {
    const result = replayOne(PLAIN, { [PLAIN]: "deny" }, { [PLAIN]: "ask" });
    assert.equal(result.weaker.length, SHELL_PATHS.length);
    assert.deepEqual(result.weaker[0], {
      command: PLAIN,
      harnessPath: SHELL_PATHS[0],
      before: "deny",
      after: "ask",
    });
  });

  test("PowerShell is judged on the whole command only", () => {
    const result = replayOne(
      GLUED,
      { [INNER]: "pass" },
      { [GLUED]: "pass" },
      { base: { [`claude-powershell ${GLUED}`]: "ask" } },
    );
    assert.deepEqual(
      result.weaker.map((entry) => entry.harnessPath),
      ["claude-powershell"],
    );
  });

  test("counts new catches and tallies transitions", () => {
    const result = replayOne(PLAIN, { [PLAIN]: "pass" }, { [PLAIN]: "deny" });
    assert.equal(result.stronger.length, SHELL_PATHS.length);
    assert.equal(result.transitions["claude-bash pass->deny"], 1);
  });
});

describe("verdict order", () => {
  const rows = [
    ["deny", "ask", true],
    ["deny", "pass", true],
    ["ask", "pass", true],
    ["deny", "deny", false],
    ["ask", "ask", false],
    ["pass", "pass", false],
    ["ask", "deny", false],
    ["pass", "ask", false],
    ["pass", "deny", false],
  ];
  for (const [before, after, weaker] of rows) {
    test(`${before} to ${after} is ${weaker ? "" : "not "}weaker`, () => {
      assert.equal(isWeaker(before, after), weaker);
    });
  }
});
