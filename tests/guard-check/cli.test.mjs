import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { mcaBin } from "../helpers/compiler-fixture.mjs";
import { onWindows } from "../helpers/platform.mjs";
import { makeTempDir } from "../helpers/temp-dir.mjs";

const cwd = makeTempDir("mca-guard-cwd-");
const logs = [];

after(() => {
  rmSync(cwd, { recursive: true, force: true });
  for (const log of logs)
    rmSync(dirname(log), { recursive: true, force: true });
});

function guard(...args) {
  const run = spawnSync(process.execPath, [mcaBin, "guard", ...args], {
    cwd,
    encoding: "utf8",
  });
  return {
    ...run,
    lines: run.stdout.split("\n").filter((line) => line !== ""),
  };
}

describe("usage", () => {
  const rows = [
    [[], "no mode"],
    [["nope"], "an unknown mode"],
    [["diff", "--generate", "x"], "a bad count"],
    [["diff", "--seed", "-1"], "a negative seed"],
    [["fuzz", "--count", "1.5"], "a fractional count"],
    [["fuzz", "--allow", "bogus"], "an unknown allowance"],
    [["diff", "--bogus"], "an unknown flag"],
  ];
  for (const [args, name] of rows) {
    test(`${name} exits 2 with the usage lines`, () => {
      const run = guard(...args);
      assert.equal(run.status, 2);
      assert.match(run.stderr, /mca\.mjs guard diff/);
      assert.match(run.stderr, /mca\.mjs guard fuzz/);
      assert.match(run.stderr, /^Usage: .*\n {7}mca\.mjs guard fuzz/m);
    });
  }
});

describe("diff", () => {
  test("an unknown base tag exits 2 and names it", () => {
    const run = guard("diff", "--base", "v99.99.99");
    assert.equal(run.status, 2);
    assert.match(run.stderr, /base tag v99\.99\.99 is not available/);
  });
});

describe(
  "fuzz",
  { skip: onWindows ? "no POSIX shells on Windows" : false },
  () => {
    test("prints one summary line and a log outside a workspace", () => {
      const run = guard("fuzz", "--count", "6", "--allow", "nice");
      assert.equal(run.status, 0, run.stderr);
      assert.match(run.lines[0], /^fuzz: \d+ cases in .+, 0 findings$/);
      const log = run.lines.at(-1).replace(/^log: /, "");
      logs.push(log);
      assert.ok(existsSync(log));
      assert.match(readFileSync(log, "utf8"), /^seed 1, count 6\n/);
    });
  },
);
