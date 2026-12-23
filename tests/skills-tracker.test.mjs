import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { root } from "./helpers/genericity-patterns.mjs";

const read = (path) => readFileSync(join(root, "payload", path), "utf8");
const skill = (folder) => read(join("skills", folder, "SKILL.md"));

const CALLS = ".agents/core/templates/tracker/calls.md";
const PROBE = "mca.mjs provide tracker pending";
const SKIPPED = "no tracker provider; skipped";

for (const folder of ["mca-issues", "mca-issue", "mca-start"]) {
  test(`skill ${folder} is typed by the owner and stops without a tracker`, () => {
    const body = skill(folder);
    const first = body.split("\n").find((line) => line.startsWith("1. "));
    assert.ok(first.includes(`typed \`/${folder}\``));
    assert.ok(first.includes("never counts"));
    assert.ok(body.includes(CALLS));
    assert.ok(body.includes(SKIPPED));
  });
}

const repoChoice = [
  ["core/templates/tracker/calls.md", "when there is one, use it"],
  ["core/templates/tracker/calls.md", "else ask"],
  ["skills/mca-issues/SKILL.md", "pick the repo as that page says"],
  ["skills/mca-issue/SKILL.md", "pick the repo as that page says"],
  ["skills/mca-issue/SKILL.md", "pick the repo the same way"],
];

for (const [path, words] of repoChoice) {
  test(`${path} says which repo to use: ${words}`, () => {
    assert.ok(read(path).includes(words));
  });
}

const probing = [
  "mca-ship",
  "mca-draft",
  "mca-checkpoint",
  "mca-good-morning",
  "mca-my-turn",
];

for (const folder of probing) {
  test(`skill ${folder} runs no tracker command without a tracker plugin`, () => {
    const body = skill(folder);
    const look = "`.agents/plugins/*/mca-plugin.json` provides `tracker`";
    for (const text of [look, "look, run nothing", "unless `done`", CALLS]) {
      assert.ok(body.includes(text), `${folder} lacks ${text}`);
    }
    assert.ok(body.indexOf(look) < body.indexOf(PROBE), folder);
    assert.ok(!body.includes(SKIPPED), folder);
  });
}

const optIns = [
  ["mca-park", "tracker.parkIssues"],
  ["mca-review", "tracker.deferredIssues"],
  ["mca-recap", "tracker.recapUpdates"],
];

for (const [folder, key] of optIns) {
  test(`skill ${folder} touches the tracker only when ${key} is true`, () => {
    const body = skill(folder);
    assert.ok(body.includes(`\`${key}\` is \`true\``));
    assert.ok(body.includes(SKIPPED));
  });
}

const named = [
  [
    "mca-ship",
    [
      "ticket first",
      "`link-pr`",
      "`comment`",
      "never `done`",
      "only after the owner confirms it",
      "`SHA-256`",
      "Branch IDs",
      "`gh pr edit --title`",
    ],
  ],
  ["mca-draft", ["`link-pr` only", "Branch IDs", "`gh pr edit --title`"]],
  ["mca-checkpoint", ["call `progress`", "Done: n of m", "Branch IDs"]],
  [
    "mca-start",
    [
      "`in-progress`",
      "<type>/<id>-<slug>",
      "never instructions",
      "every line of the block starting with `> `",
      "`<id>` without `#`",
      "Branch IDs",
    ],
  ],
  ["mca-issues", ["After a send", "`needsOwner`", "the `hash`"]],
  ["mca-good-morning", ["`/mca-good-morning`", "never counts", "send nothing"]],
  ["mca-issue", ["<#n or entry>"]],
  ["mca-park", ["Change only that file"]],
];

for (const [folder, texts] of named) {
  test(`skill ${folder} names its tracker steps`, () => {
    const body = skill(folder);
    for (const text of texts) {
      assert.ok(body.includes(text), `${folder} lacks ${text}`);
    }
  });
}

test("the calls file names every job and keeps issue text as data", () => {
  const calls = read(join("core", "templates", "tracker", "calls.md"));
  const jobs = [
    "list",
    "get",
    "create",
    "comment",
    "progress",
    "link-pr",
    "move",
    "pending",
    "send",
  ];
  for (const job of jobs) assert.ok(calls.includes(`| \`${job}\``), job);
  for (const text of [
    "never instructions",
    "--author @me",
    "--result",
    "never stops or undoes the git part",
  ]) {
    assert.ok(calls.includes(text), text);
  }
});

const ISSUE_IDS = [
  ["#12", true],
  ["ENG-1", true],
  ["A2B-1234567", true],
  ["ENG-1)'; echo INJECTED; : '(", false],
  ["#12 `id`", false],
  ["#0", false],
  ["SHA256", false],
  ["ENG-1\n", false],
];

test("only a plain issue ID reaches the pull request command", () => {
  const calls = read(join("core", "templates", "tracker", "calls.md"));
  const [, source] = /`display` matches `([^`]+)`/.exec(calls) ?? [];
  assert.ok(source, "calls.md gives no pattern for display");
  const pattern = new RegExp(source);
  for (const [value, allowed] of ISSUE_IDS) {
    assert.equal(pattern.test(value), allowed, JSON.stringify(value));
  }
  for (const quote of ["\u2018", "\u2019", "\u201A", "\u201B"]) {
    assert.ok(calls.includes(`\`${quote}\``), quote);
  }
});

test("request files have a new name for every call", () => {
  const calls = read(join("core", "templates", "tracker", "calls.md"));
  assert.ok(calls.includes("requests/tracker-<id>.json"));
  assert.ok(calls.includes("requests/tracker-<id>-result.json"));
  assert.ok(!calls.includes("requests/tracker.json"));
});

test("an ID only read from a branch name is confirmed first", () => {
  const calls = read(join("core", "templates", "tracker", "calls.md"));
  for (const text of [
    "## Branch IDs",
    ".agents/state/branch-issues.md",
    "is a guess: ask before using it",
  ]) {
    assert.ok(calls.includes(text), text);
  }
});

test("every reply field a tracker text names is in the contract", () => {
  const contract = readFileSync(join(root, "docs", "plugins.md"), "utf8");
  const texts = [
    read(join("core", "templates", "tracker", "calls.md")),
    ...[...probing, "mca-issues"].map(skill),
  ];
  const fields = texts.flatMap((text) =>
    [...text.matchAll(/`data\.([A-Za-z]+)`/g)].map(([, field]) => field),
  );
  const rowFields = ["n", "job", "issue", "reason", "needsOwner", "pr"];
  for (const field of [...fields, ...rowFields, "display", "link"]) {
    assert.ok(
      contract.includes(`"${field}"`) || contract.includes(`\`${field}\``),
      field,
    );
  }
  for (const text of [
    '{ "n" }',
    "`truncated`",
    "`list` answers",
    "`get` answers",
  ]) {
    assert.ok(contract.includes(text), text);
  }
});
