import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import {
  formatChecks,
  runWorkspaceChecks,
} from "../../payload/core/lib/doctor/index.mjs";
import { oneLine } from "../../payload/core/lib/doctor/message.mjs";
import { loadKit } from "../../payload/core/lib/compiler/kit.mjs";
import { makeWorkspace, put } from "../helpers/compiler-fixture.mjs";
import { posixOnly } from "../helpers/platform.mjs";

const NAME = "x\nOK   forged: all fine\u001b[31m\u2028\uFE0F";
const RAW = /[\p{Cc}\p{Zl}\p{Zp}\p{Variation_Selector}]/u;

const skillFile = "---\nname: s\ndescription: d\n---\n\nText.\n";
const json = (value) => `${JSON.stringify(value)}\n`;

async function doctor({ files = {}, kit, lock, home = {} }) {
  const workspace = makeWorkspace({ files });
  const homedir = makeWorkspace({ files: home });
  return runWorkspaceChecks({
    ws: workspace,
    kit: { ...loadKit(workspace), ...kit },
    lock: { engineVersion: "1", entries: [], plugins: [], ...lock },
    homedir,
    currentVersion: "1",
    claudeVersion: () => null,
    env: {},
  });
}

const entry = (mode) => ({ path: NAME, mode, sha256: "0" });
const antigravity = (key, value) => ({
  [key]: { claude: {}, antigravity: value },
});

const cases = [
  ["workspace-version", { lock: { engineVersion: NAME } }],
  ["links", { lock: { entries: [entry("linked")] } }],
  ["generated", { lock: { entries: [entry("created")] } }],
  ["renamed", { files: { [`.agents/skills/agency-${NAME}/a`]: "" } }],
  [
    "renamed",
    { files: { [`.agents/overlay/rules/${NAME}.md`]: "/agency-plan\n" } },
  ],
  [
    "kit-skills",
    {
      files: { [`.agents/skills/mca-${NAME}/SKILL.md`]: skillFile },
      lock: { entries: [{ path: "a", mode: "created", sha256: "0" }] },
    },
  ],
  [
    "helper-map",
    { files: { ".agents/hooks.json": json({ helpers: { [NAME]: [NAME] } }) } },
  ],
  [
    "connectors-outside",
    { home: { ".claude.json": json({ mcpServers: { [NAME]: {} } }) } },
  ],
  ["antigravity-tools", { kit: antigravity("tools", { read: [NAME] }) }],
  [
    "antigravity-models",
    { kit: antigravity("tiers", { deep: NAME, standard: "", fast: "" }) },
  ],
];

const record = {
  name: NAME,
  hashes: {},
  contributions: {
    harnesses: ["claude"],
    requires: [{ kind: "tool", name: "absent-tool" }],
  },
};

cases.push(
  ["path-rules", { files: { [`.agents/overlay/path-rules/${NAME}.md`]: "x" } }],
  ["plugins", { lock: { plugins: [record] } }],
  ["plugin-requires", { lock: { plugins: [record] } }],
);

for (const [id, setup] of cases) {
  test(
    `X7R-1: ${id} cannot be given a forged line`,
    posixOnly("names"),
    async () => {
      const checks = await doctor(setup);
      const found = checks.filter((check) => check.id === id);
      assert.ok(
        found.some((check) => check.message.includes("forged")),
        JSON.stringify(found),
      );
      for (const check of checks) assert.doesNotMatch(check.message, RAW);
      for (const line of formatChecks(checks)) {
        assert.doesNotMatch(line, /^OK {3}forged/);
      }
    },
  );
}

const messages = [
  ["one line", "3 links in place", "3 links in place"],
  ["a list", "missing:\n  a\n  b", "missing: a; b"],
  ["sentences", "Unexpected token.\r\nFix it", "Unexpected token. Fix it"],
  ["blank lines and tabs", "a\n\n\tb\n", "a; b"],
];

for (const [name, given, expected] of messages) {
  test(`X7R-1: a message with ${name} stays readable`, () => {
    assert.equal(oneLine(given), expected);
  });
}

test(
  "X7R-1: a forged agency folder stays inside its own line",
  posixOnly("names"),
  async () => {
    const workspace = makeWorkspace();
    put(workspace, join(".agents/skills", `agency-${NAME}`, "a"), "");
    const checks = await runWorkspaceChecks({
      ws: workspace,
      kit: loadKit(workspace),
      lock: { engineVersion: "1", entries: [], plugins: [] },
      homedir: workspace,
      currentVersion: "1",
      claudeVersion: () => null,
      env: {},
    });
    const lines = formatChecks(checks).join("\n").split("\n");
    assert.equal(lines.filter((line) => line.includes("forged")).length, 1);
  },
);
