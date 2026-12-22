import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  MAX_UNANSWERED,
  runFuzz,
} from "../../payload/core/lib/guard-check/fuzz.mjs";
import {
  findingLines,
  fuzzSummary,
} from "../../payload/core/lib/guard-check/report.mjs";
import { onWindows } from "../helpers/platform.mjs";
import { makeTempDir } from "../helpers/temp-dir.mjs";

const roots = [];
after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function guardThat(body) {
  const root = makeTempDir("mca-fuzz-guard-");
  roots.push(root);
  const hooks = join(root, "payload", "core", "lib", "hooks");
  mkdirSync(hooks, { recursive: true });
  writeFileSync(
    join(hooks, "run.mjs"),
    `export function runHook() {\n  ${body}\n}\n`,
  );
  return root;
}

const skip = onWindows ? "no POSIX shells on Windows" : false;

describe("fuzz time limit", { skip }, () => {
  test("a guard that never answers is a finding and ends the run", async () => {
    const result = await runFuzz({
      seed: 1,
      count: 40,
      root: guardThat("for (;;) {}"),
      limitMs: 500,
    });
    assert.equal(result.findings.length, MAX_UNANSWERED);
    assert.equal(result.stopped, true);
    assert.ok(result.findings.every((entry) => entry.unanswered));
    assert.match(findingLines(result)[0], /\(no answer in time\)$/);
    assert.match(fuzzSummary({}, result), /5 findings, stopped early/);
  });

  test("a guard that throws ends the run with its error", async () => {
    await assert.rejects(
      runFuzz({
        seed: 1,
        count: 4,
        root: guardThat('throw new Error("broken guard");'),
      }),
      /broken guard/,
    );
  });
});
