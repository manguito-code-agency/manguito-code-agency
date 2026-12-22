import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { repoRoot } from "./helpers/mca-fixture.mjs";
import { posixOnly } from "./helpers/platform.mjs";
import { makeTempDir } from "./helpers/temp-dir.mjs";

const script = join(repoRoot, "scripts", "guard-root.mjs");

function guarded(body) {
  const cwd = makeTempDir("mca-guard-root-");
  try {
    return spawnSync(process.execPath, [script, process.execPath, "-e", body], {
      cwd,
      encoding: "utf8",
    });
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

test("guard-root passes a run that leaves the root alone", () => {
  assert.equal(guarded("0").status, 0);
});

test("guard-root fails a run that writes into the root", () => {
  const result = guarded('require("node:fs").writeFileSync("stray", "")');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /new entries.*stray/);
});

test("guard-root passes the exit status of the wrapped command through", () => {
  assert.equal(guarded("process.exit(3)").status, 3);
});

const BODY = `
const fs = require("node:fs");
const { join } = require("node:path");
const temp = require("node:os").tmpdir();
const same = [process.env.TMPDIR, process.env.TMP, process.env.TEMP].every((value) => value === temp);
fs.writeFileSync(join(process.env.KEEP, "seen"), JSON.stringify({ temp, same }));
fs.mkdirSync(join(temp, "locked", "inner"), { recursive: true });
fs.symlinkSync(process.env.KEEP, join(temp, "link"));
fs.chmodSync(join(temp, "locked"), 0o000);
`;

function outer() {
  const temp = makeTempDir("mca-outer-");
  const keep = makeTempDir("mca-outer-keep-");
  const cwd = makeTempDir("mca-guard-root-");
  writeFileSync(join(keep, "file"), "keep");
  const env = {
    ...process.env,
    TMPDIR: temp,
    TMP: temp,
    TEMP: temp,
    KEEP: keep,
  };
  return { temp, keep, cwd, env };
}

const seenBy = ({ keep }) =>
  JSON.parse(readFileSync(join(keep, "seen"), "utf8"));

function assertRemoved(made) {
  const { temp, same } = seenBy(made);
  assert.equal(same, true);
  assert.notEqual(temp, made.temp);
  assert.equal(existsSync(temp), false);
  assert.deepEqual(readdirSync(made.temp), []);
  assert.equal(readFileSync(join(made.keep, "file"), "utf8"), "keep");
}

for (const status of [0, 3]) {
  test(
    `guard-root gives a run that exits ${status} its own temp folder and removes it`,
    posixOnly("modes and symlinks"),
    () => {
      const made = outer();
      const run = spawnSync(
        process.execPath,
        [
          script,
          process.execPath,
          "-e",
          `${BODY}process.exitCode = ${status};`,
        ],
        { cwd: made.cwd, env: made.env, encoding: "utf8" },
      );
      assert.equal(run.status, status, run.stderr);
      assert.equal(run.stderr, "");
      assertRemoved(made);
    },
  );
}

test(
  "an interrupted guard-root stops the run and removes its temp folder",
  posixOnly("signals"),
  async () => {
    const made = outer();
    const body = `${BODY}fs.writeFileSync(join(process.env.KEEP, "ready"), "");setInterval(() => {}, 1000);`;
    const child = spawn(
      process.execPath,
      [script, process.execPath, "-e", body],
      { cwd: made.cwd, env: made.env, stdio: "ignore" },
    );
    const exited = once(child, "exit");
    const ready = join(made.keep, "ready");
    while (!existsSync(ready) && child.exitCode === null) {
      await new Promise((done) => setTimeout(done, 20));
    }
    child.kill("SIGINT");
    const [, signal] = await exited;
    assert.equal(signal, "SIGINT");
    assertRemoved(made);
  },
);
