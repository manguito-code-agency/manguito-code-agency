import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { once } from "node:events";
import { pathToFileURL } from "node:url";
import { repoRoot } from "./helpers/mca-fixture.mjs";
import { posixOnly } from "./helpers/platform.mjs";
import { makeTempDir } from "./helpers/temp-dir.mjs";

const helper = pathToFileURL(join(repoRoot, "tests/helpers/temp-dir.mjs")).href;

const PLANT = `
const { makeTempDir } = await import(${JSON.stringify(helper)});
const { chmodSync, mkdirSync, symlinkSync, writeFileSync } = await import("node:fs");
const { join } = await import("node:path");
const made = makeTempDir("mca-planted-");
mkdirSync(join(made, "locked"));
writeFileSync(join(made, "locked", "file"), "x");
symlinkSync(process.env.KEEP, join(made, "link"));
chmodSync(join(made, "locked"), 0o000);
`;

function world() {
  const temp = makeTempDir("mca-temp-run-");
  const keep = makeTempDir("mca-temp-keep-");
  writeFileSync(join(keep, "file"), "keep");
  const env = {
    ...process.env,
    TMPDIR: temp,
    TMP: temp,
    TEMP: temp,
    KEEP: keep,
  };
  return { temp, keep, env };
}

function assertClean({ temp, keep }) {
  assert.deepEqual(readdirSync(temp), []);
  assert.equal(readFileSync(join(keep, "file"), "utf8"), "keep");
}

for (const status of [0, 3]) {
  test(
    `a process that exits ${status} removes its folders and keeps the status`,
    posixOnly("modes and symlinks"),
    () => {
      const made = world();
      const run = spawnSync(
        process.execPath,
        ["--input-type=module", "-e", `${PLANT}process.exitCode = ${status};`],
        { env: made.env, encoding: "utf8" },
      );
      assert.equal(run.status, status, run.stderr);
      assert.equal(run.stderr, "");
      assertClean(made);
    },
  );
}

test(
  "an interrupted process removes its folders and dies of the signal",
  posixOnly("signals"),
  async () => {
    const made = world();
    const ready = join(made.keep, "ready");
    const body = `${PLANT}writeFileSync(${JSON.stringify(ready)}, "");setInterval(() => {}, 1000);`;
    const child = spawn(process.execPath, ["--input-type=module", "-e", body], {
      env: made.env,
      stdio: "ignore",
    });
    const exited = once(child, "exit");
    while (!existsSync(ready) && child.exitCode === null) {
      await new Promise((done) => setTimeout(done, 20));
    }
    child.kill("SIGINT");
    const [, signal] = await exited;
    assert.equal(signal, "SIGINT");
    assertClean(made);
  },
);
