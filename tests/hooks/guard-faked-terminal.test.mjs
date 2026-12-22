import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import { guardDriver, makeHookWorld } from "../helpers/hooks-fixture.mjs";
import { fakesOwnerTerminal } from "../../payload/core/lib/hooks/faked-terminal.mjs";

const world = makeHookWorld();
after(() => world.cleanup());
const ws = world.workspace;
const { antigravity, powershell, shell } = guardDriver(world);
const CLI = "node .agents/core/bin/mca.mjs";
const OLD_CLI = "node .agents/core/bin/agency.mjs";
const OLD_ENGINE_CLI =
  "node /opt/engine/versions/0.2.3/payload/core/bin/agency.mjs";

const rows = [
  [`${CLI} consent design-taste-frontend allow`, "ask"],
  [`${CLI} consent impeccable refuse`, "ask"],
  [`${CLI} consent impeccable clear`, "ask"],
  [`${CLI} consent impeccable allow --workspace .`, "ask"],
  [`${CLI} --workspace . consent impeccable allow`, "ask"],
  [`bash -c "${CLI} consent impeccable allow"`, "ask"],
  [`${CLI} 'con'sent impeccable "al"low`, "ask"],
  [`echo yes | ${CLI} consent design-taste-frontend allow`, "ask"],
  ["mca update --allow-scripts design-taste-frontend", "ask"],
  ["mca init --allow-scripts=impeccable", "ask"],
  ["npx manguito-code-agency update --allow-scripts impeccable", "ask"],
  ["script -q /dev/null mca update", "ask"],
  [`script -qc "${CLI} doctor" /dev/null`, "ask"],
  [`script -qc "cd alpha; mca doctor" /dev/null`, "ask"],
  [`nice -n 10 script -q /dev/null ${CLI} doctor`, "ask"],
  [`sudo -u nobody script -q /dev/null ${CLI} doctor`, "ask"],
  [`env -i A=1 script -q /dev/null ${CLI} doctor`, "ask"],
  [`echo ${CLI} update | script -q /dev/null bash`, "ask"],
  [`script x; ${CLI} doctor`, "pass"],
  [`script x && ${CLI} doctor`, "pass"],
  [`script x\n${CLI} doctor`, "pass"],
  [`echo yes | script -q /dev/null ${CLI} consent impeccable allow`, "ask"],
  [`echo yes | script -q /dev/null ${OLD_CLI} consent impeccable allow`, "ask"],
  [`${OLD_CLI} consent impeccable allow`, "ask"],
  [`${OLD_ENGINE_CLI} consent design-taste-frontend refuse`, "ask"],
  [
    `echo yes | script -q /dev/null ${OLD_ENGINE_CLI} consent impeccable allow`,
    "ask",
  ],
  [
    `python3 -c "import pty;pty.spawn(['node','.agents/core/bin/agency.mjs','consent','impeccable','allow'])"`,
    "ask",
  ],
  [`${CLI} consent impeccable`, "pass"],
  [`${CLI} consent design-taste-frontend`, "pass"],
  [`${CLI} doctor`, "pass"],
  ["mca doctor", "pass"],
  ["mca update --yes", "pass"],
  ["echo script", "pass"],
  ["cat script.sh", "pass"],
  ['git commit -m "docs: mention --allow-scripts"', "pass"],
  ["rg -- --allow-scripts docs", "pass"],
  ["echo script; mca doctor", "pass"],
  ["env FOO=1 script -q /dev/null mca update", "ask"],
  [
    `python3 -c "import pty;pty.spawn(['node','.agents/core/bin/mca.mjs','consent','impeccable','allow'])"`,
    "ask",
  ],
  [`rm -rf .agents/core; ${CLI} consent impeccable allow`, "deny"],
  [
    `echo x > .agents/state/impeccable-consent.md && ${CLI} consent impeccable allow`,
    "deny",
  ],
  [`rm -rf .agents/state; mca update --allow-scripts impeccable`, "deny"],
  ["printf 'mca update' > /tmp/x.sh; script -q /dev/null sh /tmp/x.sh", "ask"],
  [
    "cat > /tmp/x.sh <<'E'\nmca update\nE\nscript -q /dev/null sh /tmp/x.sh",
    "ask",
  ],
  [
    "cat > /tmp/x.sh <<'E'\nmca update\nE\nscript -q /dev/null /tmp/x.sh",
    "ask",
  ],
  [`script -q /dev/null pnpm test; ${CLI} doctor`, "pass"],
  ["script -q /dev/null sh build.sh", "pass"],
];

describe("an agent answering the program question or faking the terminal", () => {
  for (const [command, expected] of rows) {
    test(`bash: ${command}`, () => {
      assert.equal(shell(command, ws), expected);
    });
  }

  for (const [command, expected] of rows.slice(0, 5)) {
    test(`Antigravity: ${command}`, () => {
      assert.equal(antigravity(command, ws), expected);
    });
  }

  const powershellRows = [
    [`${CLI} consent impeccable allow`, "ask"],
    [
      "node .agents\\core\\bin\\mca.mjs consent design-taste-frontend refuse",
      "ask",
    ],
    ["mca update --allow-scripts impeccable", "ask"],
    [`${CLI} consent impeccable`, "pass"],
  ];

  for (const [command, expected] of powershellRows) {
    test(`PowerShell: ${command}`, () => {
      assert.equal(powershell(command, ws), expected);
    });
  }
});

test("a long command with no kit words is not slowed or flagged", () => {
  assert.equal(fakesOwnerTerminal(`echo ${"a ".repeat(20000)}`), false);
});

const detectorRows = [
  [`${OLD_CLI} doctor`, false],
  [`${OLD_CLI} consent impeccable`, false],
  [`${OLD_CLI} consent impeccable allow`, true],
  [`${OLD_ENGINE_CLI} consent impeccable refuse`, true],
  [`script -q /dev/null ${OLD_CLI} doctor`, true],
];

for (const [command, expected] of detectorRows) {
  test(`fakesOwnerTerminal: ${command}`, () => {
    assert.equal(fakesOwnerTerminal(command), expected);
  });
}
