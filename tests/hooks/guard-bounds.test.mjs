import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import { leafJoiner } from "../../payload/core/lib/hooks/drop-targets.mjs";
import { fakesOwnerTerminal } from "../../payload/core/lib/hooks/faked-terminal.mjs";
import { fedShellAsk } from "../../payload/core/lib/hooks/fed-shell.mjs";
import {
  cmdScripts,
  cmdTokens,
} from "../../payload/core/lib/hooks/guard-cmd.mjs";
import {
  expandRefs,
  extractHeredocs,
} from "../../payload/core/lib/hooks/heredoc.mjs";
import { tokenize } from "../../payload/core/lib/hooks/shell.mjs";
import { variableReadings } from "../../payload/core/lib/hooks/variables.mjs";
import { makeHookWorld } from "../helpers/hooks-fixture.mjs";
import { assertLinear } from "../helpers/linear-time.mjs";
import {
  assertSpawnedDecision,
  SPAWNED_PATHS,
} from "../helpers/spawned-guard.mjs";

const world = makeHookWorld();
after(() => world.cleanup());

const HEAP_CAP = { NODE_OPTIONS: "--max-old-space-size=256" };
const SINK = " <<EOF\nhi\nEOF\nrm -rf ~";

const doubled = (times) =>
  `A=bbbbbbbbbbbbbbbb;${"A=$A$A;".repeat(times)}cat $A${SINK}`;
const distinct = (count, value = "b") =>
  Array.from({ length: count }, (_, at) => `A${at}=${value};`).join("");

describe("values before a heredoc cannot exhaust the hook", () => {
  const rows = [
    ["a value doubled 22 times", doubled(22), "deny"],
    ["a value doubled 40 times", doubled(40), "deny"],
    [
      "a 15000 character value used 3750 times",
      `A=${"b".repeat(15000)};cat ${"$A ".repeat(3750)}${SINK}`,
      "ask",
    ],
    ["15000 different assignments", `${distinct(15000)}cat${SINK}`, "ask"],
  ];
  for (const path of SPAWNED_PATHS.filter((name) => name === "claude-bash")) {
    for (const [name, command, expected] of rows) {
      test(`${name} is judged inside the budget on a small heap`, () => {
        assertSpawnedDecision(world, path, command, expected, HEAP_CAP);
      });
    }
  }

  test("a value over 512 characters is not substituted", () => {
    const command = `A=${"b".repeat(513)}; cat $A <<EOF\nhi\nEOF\n`;
    assert.deepEqual(extractHeredocs(command), [command]);
  });

  test("an expansion stops at its limit", () => {
    const env = new Map([["A", "b".repeat(512)]]);
    assert.equal(expandRefs("$A".repeat(1000), env, false, null, 4096), null);
  });

  test("a value doubled 40 times is left in place", () => {
    assert.deepEqual(extractHeredocs(doubled(40)), [doubled(40)]);
  });

  test("each statement ticks the time budget", () => {
    let ticks = 0;
    variableReadings(`A=b; echo $A; ${"true; ".repeat(200)}`, "/h", () => {
      ticks += 1;
    });
    assert.ok(ticks >= 200, `${ticks} ticks`);
  });

  test("too many copies of the names are not made", () => {
    const names = distinct(3000).replaceAll(";", "\n");
    const bodies = "cat <<E\nx\nE\n".repeat(100);
    assert.equal(variableReadings(`${names}${bodies}echo $A0`, "/h"), null);
  });
});

describe("work grows with the input, not with its square", () => {
  const sink = "cat <<EOF\nx\nEOF\n";
  const rows = [
    [
      "assignments before a heredoc",
      (size) => () => extractHeredocs(`${distinct(size)}${sink}`),
    ],
    [
      "exports inside a heredoc body",
      (size) => {
        const body = Array.from(
          { length: size / 2 },
          (_, at) => `export a${at}=$A;`,
        ).join("");
        const command = `A=b\ncat <<'E'\n${body}\nE\necho $A`;
        return () => variableReadings(command, "/h");
      },
    ],
    [
      "a run of redirect marks",
      (size) => () => tokenize(`echo ${"1".repeat(size)}${">".repeat(size)}`),
    ],
    [
      "a run of redirect marks in cmd",
      (size) => () => cmdTokens(`${"1".repeat(size)}${">".repeat(size)}`),
    ],
    [
      "sources copied into one long folder",
      (size) => () => {
        const join = leafJoiner(`t${"/".repeat(size)}`);
        for (let at = 0; at < size; at += 1) join("a");
      },
    ],
    [
      "words handed to a fed shell",
      (size) => {
        const tokens = ["sh", "-c", `echo $1 ${"b ".repeat(size)}`];
        return () => fedShellAsk(tokens);
      },
    ],
    [
      "the first script of many cmd switches",
      (size) => () => cmdScripts(Array(size / 5).fill("/c")).next(),
    ],
    [
      "a long ssh flag beside a kit update",
      (size) => () =>
        fakesOwnerTerminal(
          `mca update --yes; sh install.sh; ssh -${"t".repeat(size)}!`,
        ),
    ],
    [
      "many command openers beside the installer",
      (size) => () =>
        fakesOwnerTerminal(
          `sh install.sh update; ${"-c ssh ".repeat(size / 5)}`,
        ),
    ],
    [
      "many commands after a kit update",
      (size) => () =>
        fakesOwnerTerminal(`mca update --yes; ${"a;".repeat(size / 5)}`),
    ],
    [
      "many substitutions after a kit update",
      (size) => () =>
        fakesOwnerTerminal(`mca update --yes ${"$(a) ".repeat(size / 5)}`),
    ],
    [
      "many piped uses of script",
      (size) => () => fakesOwnerTerminal("a | script x; ".repeat(size / 10)),
    ],
  ];
  for (const [name, prepare] of rows) {
    test(`${name} grows linearly`, () => {
      assertLinear(prepare);
    });
  }
});
