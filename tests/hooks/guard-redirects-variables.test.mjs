import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import { guardDriver, makeHookWorld } from "../helpers/hooks-fixture.mjs";
import { defineRows, harnessesFor } from "../helpers/guard-tables.mjs";
import { slashPath } from "../helpers/platform.mjs";
import { variableReadings } from "../../payload/core/lib/hooks/variables.mjs";

const world = makeHookWorld();
after(() => world.cleanup());
const ws = world.workspace;
const driver = guardDriver(world);
const harnesses = harnessesFor(driver);

const sameEverywhere = (expected, commands) =>
  commands.map((command) => [command, command, expected]);

const clobbers = [
  ...sameEverywhere("deny", [
    "cd .agents && echo x >!kit.json",
    "echo x >! .agents/kit.json",
    "echo x >>! .agents/kit.json",
    "echo x >&! .agents/kit.json",
    "echo x >&| .agents/kit.json",
    "echo x >>| .agents/kit.json",
    "echo x &>! .agents/kit.json",
    "echo x>!.agents/kit.json",
  ]),
  ...sameEverywhere("pass", [
    "echo x >! notes.txt",
    "echo '>!' notes",
    "ls 2>&1 | grep x",
  ]),
];

const powershellShapes = [
  ...sameEverywhere("deny", [
    'pwsh -Command "echo x>.agents/kit.json"',
    'pwsh -Command "echo x>>.agents/kit.json"',
    "pwsh -c 'dd if=a of=.agents/kit.json'",
    "pwsh -c 'sudo -u a,b rm -rf ~'",
    "pwsh -c 'taskset -c 0,1 rm -rf ~'",
  ]),
  ...sameEverywhere("pass", [
    "pwsh -c 'Get-Date 2>&1'",
    "pwsh -c 'echo x>notes.txt'",
    "pwsh -c 'dd if=a of=out.txt'",
    "pwsh -c 'taskset -c 0,1 ls'",
    "pwsh -c 'cat x | dd bs=1'",
  ]),
];

const variables = [
  ...sameEverywhere("deny", [
    'D=.agents; echo x > "$D/kit.json"',
    `D=${slashPath(ws)}/.agents; echo x > $D/kit.json`,
    "D=.agents && echo x > ${D}/kit.json",
    `export D=.agents; bash -c 'echo x > "$D/kit.json"'`,
    `bash -c 'D=.agents; echo x > "$D/kit.json"'`,
    'D=.agents; bash -c "echo x > $D/kit.json"',
    "D=.agents bash -c 'echo x > $D/kit.json'",
    "B=main; git push -f origin $B",
    "D=.agents; if true; then D=/tmp; fi; echo x > $D/kit.json",
    "D=/tmp; if true; then D=.agents; fi; echo x > $D/kit.json",
    "D=.agents; false || D=/tmp; echo x > $D/kit.json",
    "D=$PWD/.agents; echo x > $D/kit.json",
    "bash <<'EOF'\nD=.agents\necho x > $D/kit.json\nEOF",
    "bash <<'EOF'\nD=.agents; echo x > $D/kit.json\nEOF",
    "D=.agents; bash <<EOF\necho x > $D/kit.json\nEOF",
  ]),
  ...sameEverywhere("pass", [
    "D=out; echo x > $D/kit.json",
    "B=feature; git push -f origin $B",
    "V=1.2.3; git tag v$V",
    "D=src; cd $D && ls",
    "PORT=3000; echo $PORT",
    "F=notes.txt; cat $F",
    "D=.agents; echo '$D/kit.json'",
  ]),
];

describe("zsh clobber redirects", () => {
  defineRows(harnesses, clobbers, ws);
});

describe("glued redirects, dd and commas on the PowerShell path", () => {
  defineRows(harnesses, powershellShapes, ws);
});

describe("a variable set in the same command is resolved", () => {
  defineRows(harnesses, variables, ws);

  test("a home delete behind a variable is blocked", () => {
    assert.equal(driver.shell("H=$HOME; rm -rf $H", ws), "deny");
  });

  const untouched = [
    ["no dollar sign", "D=.agents"],
    ["no assignment", "echo $D"],
  ];
  for (const [name, command] of untouched) {
    test(`${name} adds no reading`, () => {
      assert.deepEqual(variableReadings(command, "/h"), []);
    });
  }

  test("an expansion far longer than the command is given up on", () => {
    const command = `V=${"a".repeat(500)}; ${"echo $V;".repeat(2100)}`;
    assert.equal(variableReadings(command, "/h"), null);
    assert.equal(driver.shell(command, ws), "pass");
    assert.equal(driver.shell(`${command} rm x`, ws), "ask");
  });
});
