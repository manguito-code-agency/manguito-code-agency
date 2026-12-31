import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { applyConditionals } from "../../payload/core/lib/compiler/conditionals.mjs";
import { root } from "../helpers/genericity-patterns.mjs";

const source = readFileSync(
  join(root, "payload", "core", "rules", "git.md"),
  "utf8",
);
const defaults = JSON.parse(
  readFileSync(join(root, "payload", "core", "defaults", "kit.json"), "utf8"),
);
const toggles = [
  ["branchPerTask", "directBranchRepos"],
  ["commitOnlyWhenAsked", "Never bundle them"],
  ["manualTestGate", "Ready for manual testing"],
  ["conventionalCommits", "Conventional commits"],
  ["noAiAttribution", "No AI attribution"],
];

function compile(git) {
  const kit = { rules: { git: { ...defaults.rules.git, ...git } } };
  return applyConditionals(source, kit, "rules/git.md");
}

for (const [toggle, phrase] of toggles) {
  test(`git rules: ${toggle} on keeps its line, off drops it`, () => {
    assert.ok(compile({}).includes(phrase));
    assert.ok(!compile({ [toggle]: false }).includes(phrase));
  });
}

test("git rules: the commit-message line follows gates.commitMessage.enabled", () => {
  const withGate = (enabled) =>
    applyConditionals(
      source,
      {
        rules: { git: defaults.rules.git },
        gates: { commitMessage: { enabled } },
      },
      "rules/git.md",
    );
  const on = withGate(true);
  assert.ok(on.includes("git check <repo> --for commit --message-file <file>"));
  assert.ok(on.includes(".agents/core/templates/commitlint.json"));
  assert.ok(!withGate(false).includes("--for commit"));
});

test("git rules: only AI co-author trailers are refused", () => {
  const text = compile({});
  assert.ok(text.includes("no AI co-author trailers"));
  assert.ok(!text.includes("no co-author trailers"));
});

test("git rules: the unconditional lines stay with every toggle off", () => {
  const off = Object.fromEntries(toggles.map(([toggle]) => [toggle, false]));
  const text = compile(off);
  assert.ok(text.includes("`--no-verify`"));
  assert.ok(text.includes("Only touch pull requests the owner authored"));
  assert.ok(text.includes("never run `git init`"));
});

test("git rules: plain words start the three commands", () => {
  const text = compile({});
  for (const word of [
    "in any words",
    "`mca-checkpoint`",
    "`mca-draft`",
    "`mca-ship`",
  ]) {
    assert.ok(text.includes(word), word);
  }
});

test("git rules: the compiled text stays small", () => {
  assert.ok(Buffer.byteLength(compile({})) < 1500);
});
