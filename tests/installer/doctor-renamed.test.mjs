import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { checkRenamed } from "../../payload/core/lib/doctor/renamed.mjs";
import { posixOnly } from "../helpers/platform.mjs";
import { makeTempDir } from "../helpers/temp-dir.mjs";

const roots = [];
after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const OLD_COMMAND = "Run /agency-ship first.\n";
const OLD_MARKER = "<!-- agency:begin -->\n";

function workspace() {
  const ws = makeTempDir("mca-renamed-");
  roots.push(ws);
  const put = (rel, text) => {
    mkdirSync(dirname(join(ws, rel)), { recursive: true });
    writeFileSync(join(ws, rel), text);
  };
  const link = (rel, text) => {
    put("outside.txt", text);
    mkdirSync(dirname(join(ws, rel)), { recursive: true });
    symlinkSync(join(ws, "outside.txt"), join(ws, rel));
  };
  const fifo = (rel) => {
    mkdirSync(dirname(join(ws, rel)), { recursive: true });
    spawnSync("mkfifo", [join(ws, rel)]);
  };
  return { ws, put, link, fifo };
}

function verdict(ws, { lock = { entries: [] }, kit } = {}) {
  let found;
  checkRenamed(
    (_id, status, message) => {
      found = { status, message };
    },
    { ws, lock, kit },
  );
  return found;
}

const overlay = ".agents/overlay/rules";
const big = `${"x".repeat(2 * 1024 * 1024)}\n`;

const ignored = [
  [
    "an oversized overlay",
    (w) => w.put(`${overlay}/big.md`, big + OLD_COMMAND),
  ],
  ["a linked overlay", (w) => w.link(`${overlay}/link.md`, OLD_COMMAND)],
  ["a fifo overlay", (w) => w.fifo(`${overlay}/fifo.md`)],
  ["a linked AGENTS.md", (w) => w.link("AGENTS.md", OLD_MARKER)],
  ["a fifo CLAUDE.md", (w) => w.fifo("CLAUDE.md")],
  ["an oversized AGENTS.md", (w) => w.put("AGENTS.md", big + OLD_MARKER)],
  [
    "a linked settings.json",
    (w) => w.link(".claude/settings.json", "core/bin/agency.mjs"),
  ],
  ["a fifo settings.json", (w) => w.fifo(".claude/settings.json")],
  ["a fifo hooks.json", (w) => w.fifo(".agents/hooks.json")],
];

const flagged = [
  ["a plain overlay", (w) => w.put(`${overlay}/plain.md`, OLD_COMMAND)],
  ["a plain AGENTS.md", (w) => w.put("AGENTS.md", OLD_MARKER)],
  [
    "a plain settings.json",
    (w) => w.put(".claude/settings.json", '{"x":"core/bin/agency.mjs"}'),
  ],
];

describe("the renamed check", posixOnly("needs mkfifo and links"), () => {
  for (const [name, plant] of ignored) {
    test(`reads nothing from ${name}`, () => {
      const w = workspace();
      plant(w);
      assert.equal(verdict(w.ws).status, "ok");
    });
  }

  for (const [name, plant] of flagged) {
    test(`still reads ${name}`, () => {
      const w = workspace();
      plant(w);
      assert.equal(verdict(w.ws).status, "warn");
    });
  }
});

const LEGACY_CLI = "node .agents/core/bin/agency.mjs memory";
const RULE = `Bash(${LEGACY_CLI} *)`;
const legacyHook = (command, args) => ({
  hooks: { Stop: [{ hooks: [{ type: "command", command, args }] }] },
});
const recordedRules = (rules) => ({
  entries: [
    { path: ".claude/settings.json", items: { "permissions.allow": rules } },
  ],
});

const LONG_RULE = `${RULE}${"y".repeat(500)}`;

const SETTINGS_CASES = [
  [
    "a permission rule of the person's own",
    { permissions: { allow: [RULE] } },
    {},
    /your own permission rule at permissions\.allow\[0\] .*by hand/,
  ],
  [
    "a deny rule of the person's own",
    { permissions: { deny: [RULE] } },
    {},
    /your own permission rule at permissions\.deny\[0\]/,
  ],
  [
    "a kit rule with permissions answered",
    { permissions: { allow: [RULE] } },
    { lock: recordedRules([RULE]), kit: { permissions: { defaults: "on" } } },
    /kit permission rule .*run mca update; if it stays, run mca permissions/,
  ],
  [
    "a kit rule with permissions unanswered",
    { permissions: { allow: [RULE] } },
    { lock: recordedRules([RULE]), kit: {} },
    /kit permission rule .*\(run mca permissions on or off/,
  ],
  [
    "a kit hook",
    legacyHook("node", [
      "${CLAUDE_PROJECT_DIR}/.agents/core/bin/agency.mjs",
      "hook",
    ]),
    {},
    /hook lines \(run mca update\)/,
  ],
  [
    "a hook the kit did not write",
    legacyHook(`${LEGACY_CLI} && true`),
    {},
    /your own hook at hooks\.Stop\[0\]\.hooks\[0\] .*by hand/,
  ],
  ["text that is not JSON", `{ // ${LEGACY_CLI}`, {}, /not plain JSON/],
  [
    "a very long kit rule",
    { permissions: { allow: [LONG_RULE] } },
    { lock: recordedRules([LONG_RULE]) },
    /y{20,}\.\.\. \(run mca/,
  ],
  [
    "many rules",
    { permissions: { allow: [1, 2, 3, 4, 5].map((n) => `${RULE}${n}`) } },
    {},
    /2 more permission rule/,
  ],
];

for (const [name, settings, context, expected] of SETTINGS_CASES) {
  test(`the renamed check names the fix for ${name}`, () => {
    const w = workspace();
    const text =
      typeof settings === "string" ? settings : JSON.stringify(settings);
    w.put(".claude/settings.json", text);
    const found = verdict(w.ws, context);
    assert.equal(found.status, "warn");
    assert.match(found.message, expected);
  });
}

const TOKEN = `ghp_${"a1B2".repeat(10)}`;
const SECRET_COMMAND = `API_TOKEN=${TOKEN} ${LEGACY_CLI}`;
const stopHooks = (count) => ({
  hooks: {
    Stop: [
      {
        hooks: Array.from({ length: count }, () => ({
          type: "command",
          command: SECRET_COMMAND,
        })),
      },
    ],
  },
});

const PRIVATE_CASES = [
  [
    "each of the person's own hooks",
    stopHooks(2),
    [/Stop\[0\]\.hooks\[0\]/, /Stop\[0\]\.hooks\[1\]/],
  ],
  [
    "a capped list of hooks",
    stopHooks(5),
    [/Stop\[0\]\.hooks\[2\]/, /2 more hook\(s\)/],
  ],
  [
    "a rule that holds a secret",
    { permissions: { allow: ["Read", `Bash(${SECRET_COMMAND})`] } },
    [/permissions\.allow\[1\]/],
  ],
  [
    "an event name that is not a plain word",
    { hooks: { [TOKEN]: stopHooks(1).hooks.Stop } },
    [/hooks\.\?\[0\]/],
  ],
];

for (const [name, settings, expected] of PRIVATE_CASES) {
  test(`the renamed check names ${name} without printing it`, () => {
    const w = workspace();
    w.put(".claude/settings.json", JSON.stringify(settings));
    const { message } = verdict(w.ws);
    for (const pattern of expected) assert.match(message, pattern);
    assert.equal(message.includes(TOKEN), false);
    assert.equal(message.includes("API_TOKEN"), false);
  });
}
