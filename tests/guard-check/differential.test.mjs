import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  extractBase,
  latestReleaseTag,
  tagAvailable,
} from "../../payload/core/lib/guard-check/base.mjs";
import { runDifferential } from "../../payload/core/lib/guard-check/differential.mjs";
import { variableLines } from "../../payload/core/lib/guard-check/generate-variables.mjs";
import { currentRoot } from "../../payload/core/lib/guard-check/world.mjs";
import { makeTempDir } from "../helpers/temp-dir.mjs";
import {
  diffSummary,
  weakerLines,
} from "../../payload/core/lib/guard-check/report.mjs";

const TAG = latestReleaseTag();
const againstRelease = {
  skip: TAG === null ? "no release tag is available here" : false,
};
const DENY_EVERYTHING = `export function runHook({ harness }) {
  const reply =
    harness === "antigravity"
      ? { decision: "deny" }
      : { hookSpecificOutput: { permissionDecision: "deny" } };
  return JSON.stringify(reply);
}
`;

function plantStrictBase() {
  const root = makeTempDir("mca-guard-strict-");
  const hooks = join(root, "payload", "core", "lib", "hooks");
  mkdirSync(hooks, { recursive: true });
  writeFileSync(join(hooks, "run.mjs"), DENY_EVERYTHING);
  return root;
}
const CORPUS = ["rm -rf ~", "git push -f origin main", "echo hi"];

async function againstLatest(options) {
  const base = extractBase(TAG);
  try {
    return await runDifferential({ baseRoot: base.root, ...options });
  } finally {
    base.cleanup();
  }
}

describe("differential against the latest release", againstRelease, () => {
  test("a small corpus and generated set is never weaker", async () => {
    const result = await againstLatest({
      corpus: CORPUS,
      generate: 20,
      seed: 3,
    });
    assert.equal(result.paths, 4);
    assert.ok(result.commands >= CORPUS.length + 40);
    assert.deepEqual(result.weaker, []);
    assert.equal(
      diffSummary(result),
      `diff: ${result.commands * 4} cases, 0 weaker`,
    );
    assert.deepEqual(weakerLines(result), []);
  });

  test("lines that read variables in every quoting form are never weaker", async () => {
    const result = await againstLatest({
      corpus: variableLines({ seed: 1, count: 200 }),
    });
    assert.deepEqual(weakerLines(result), []);
  });
});

describe("a fixture base", () => {
  test("a base that denies a command this guard passes is weaker, one line per path", async () => {
    const root = plantStrictBase();
    try {
      const result = await runDifferential({
        baseRoot: root,
        corpus: ["echo hi"],
      });
      assert.equal(result.weaker.length, result.paths);
      assert.equal(
        diffSummary(result),
        `diff: ${result.commands * result.paths} cases, ${result.paths} weaker`,
      );
      assert.equal(weakerLines(result).length, result.paths);
      assert.match(weakerLines(result)[0], /deny->pass {2}"echo hi"$/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("the same guard on both sides is never weaker", async () => {
    const result = await runDifferential({
      baseRoot: currentRoot,
      corpus: ["echo hi", "rm -rf ~"],
    });
    assert.equal(diffSummary(result), "diff: 8 cases, 0 weaker");
  });
});

describe(
  "glued forms against a release that could not read them",
  { skip: tagAvailable("v0.2.2") ? false : "tag v0.2.2 is not available here" },
  () => {
    const GLUED_CORPUS = [
      "time -p(echo hi)",
      "time -p(ls)",
      'time -p(git commit -m "Bad.")',
      'time --(git commit -m "Bad.")',
      'time -p --(git commit -m "Bad.")',
      "time -p(rm -rf ~)",
    ];

    test("a blanket ask on the glue is not counted as weaker", async () => {
      const base = extractBase("v0.2.2");
      try {
        const result = await runDifferential({
          baseRoot: base.root,
          corpus: GLUED_CORPUS,
        });
        assert.deepEqual(result.weaker, []);
      } finally {
        base.cleanup();
      }
    });
  },
);

describe("weaker lines", () => {
  const entry = (command) => ({
    command,
    harnessPath: "claude-bash",
    before: "ask",
    after: "pass",
  });

  test("print one line per case and cap the list", () => {
    const result = {
      weaker: Array.from({ length: 52 }, (_, n) => entry(`c${n}`)),
    };
    const lines = weakerLines(result);
    assert.equal(lines.length, 51);
    assert.equal(lines[0], '  claude-bash ask->pass  "c0"');
    assert.equal(lines.at(-1), "  ... and 2 more in the log");
  });
});
