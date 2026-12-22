import { afterEach, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sha256 } from "../../payload/core/lib/digest.mjs";
import { writeConsent } from "../../payload/core/lib/state/program-consent.mjs";
import {
  EXIT_BLOCKED,
  LAUNCHER_REL,
  VERBS,
  childEnv,
  runImpeccableCommand,
} from "../../payload/core/lib/state/impeccable-run.mjs";
import { sealLock } from "../../src/installer/lock-seal.mjs";
import { posixOnly } from "../helpers/platform.mjs";

const KILL_MS = 5000;
const KEY = Buffer.alloc(32, 7);
const SCRIPT_ENV = 'printenv > "$PWD/.env-seen"\n';

let root = "";
let space = "";
let engine = "";
let launcher = "";

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "mca-imp-run-"));
  space = join(root, "ws");
  engine = join(root, "engine");
  launcher = join(space, ...LAUNCHER_REL.split("/"));
  mkdirSync(join(space, ".agents", "state"), { recursive: true });
  mkdirSync(engine);
  writeFileSync(join(engine, "lock.key"), KEY, { mode: 0o600 });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const record = (value) =>
  writeConsent(space, value, "impeccable", { engineDirs: [engine] });

function plantLauncher(body, { record = body } = {}) {
  mkdirSync(join(launcher, ".."), { recursive: true });
  writeFileSync(launcher, `#!/bin/sh\n${body}`);
  chmodSync(launcher, 0o755);
  const hashes = { [LAUNCHER_REL]: sha256(`#!/bin/sh\n${record}`) };
  const body2 = {
    thirdParty: [{ name: "impeccable", program: "installed", hashes }],
  };
  const lock = sealLock(body2, { key: KEY, workspace: space });
  writeFileSync(join(space, ".agents", "kit.lock.json"), JSON.stringify(lock));
}

async function run(argv, extra = {}) {
  const out = [];
  const err = [];
  const code = await runImpeccableCommand(argv, {
    workspace: space,
    cwd: space,
    env: { MCA_ENGINE_HOME: engine, PATH: process.env.PATH },
    homedir: join(root, "home"),
    timeoutMs: KILL_MS,
    write: (text) => out.push(text),
    writeErr: (text) => err.push(text),
    ...extra,
  });
  return { code, out: out.join(""), err: err.join("") };
}

describe("refusals", posixOnly("the fake launcher is a shell script"), () => {
  const consents = [
    ["missing", null],
    ["refused", "refused"],
  ];
  for (const [name, answer] of consents) {
    test(`consent ${name} stops before the launcher runs`, async () => {
      plantLauncher('echo ran > "$PWD/ran"\n');
      if (answer !== null) record(answer);
      const result = await run(["context"]);
      assert.equal(result.code, 1);
      assert.match(result.err, /Blocked: .*\b(missing|refused)\b/);
      assert.throws(() => readFileSync(join(space, "ran")));
    });
  }

  const verbs = [
    ["unknown verb", "audit"],
    ["no verb", undefined],
  ];
  for (const [name, verb] of verbs) {
    test(`${name} prints usage and exits 2`, async () => {
      plantLauncher("echo hi\n");
      record("allowed");
      const result = await run(verb === undefined ? [] : [verb]);
      assert.equal(result.code, 2);
      assert.match(
        result.err,
        /Verbs: context, detect, signals, surface-brief/,
      );
    });
  }

  test("changed launcher bytes are refused", async () => {
    plantLauncher("echo changed\n", { record: "echo original\n" });
    record("allowed");
    const result = await run(["detect"]);
    assert.equal(result.code, 1);
    assert.match(result.err, /does not match the copy the kit installed/);
  });

  test("a missing launcher is refused", async () => {
    plantLauncher("echo hi\n");
    rmSync(launcher);
    record("allowed");
    const result = await run(["detect"]);
    assert.equal(result.code, 1);
    assert.match(result.err, /missing or a link/);
  });

  test("a linked launcher is refused", async () => {
    plantLauncher("echo hi\n");
    const real = join(root, "real");
    writeFileSync(real, `#!/bin/sh\necho hi\n`);
    rmSync(launcher);
    symlinkSync(real, launcher);
    record("allowed");
    const result = await run(["detect"]);
    assert.equal(result.code, 1);
    assert.match(result.err, /missing or a link/);
  });

  test("a lock the kit did not seal is refused", async () => {
    plantLauncher("echo hi\n");
    writeFileSync(join(engine, "lock.key"), Buffer.alloc(32, 9), {
      mode: 0o600,
    });
    record("allowed");
    const result = await run(["detect"]);
    assert.equal(result.code, 1);
    assert.match(result.err, /not written by the kit/);
  });
});

describe("running", posixOnly("the fake launcher is a shell script"), () => {
  const passed = [
    ["context", ["context"], "echo ok $1 $2\n", "ok context\n", 0],
    ["extra args", ["signals", "x"], "echo ok $1 $2\n", "ok signals x\n", 0],
    ["its exit code", ["detect"], "echo bad\nexit 4\n", "bad\n", 4],
  ];
  for (const [name, argv, body, expected, exit] of passed) {
    test(`${name} is passed through`, async () => {
      plantLauncher(body);
      record("allowed");
      const result = await run(argv);
      assert.equal(result.out, expected);
      assert.equal(result.code, exit);
    });
  }

  test("the child env drops IMPECCABLE_* and sets the two no-tracking variables", async () => {
    plantLauncher(SCRIPT_ENV);
    record("allowed");
    const env = {
      MCA_ENGINE_HOME: engine,
      PATH: process.env.PATH,
      IMPECCABLE_BIN: "/elsewhere",
      impeccable_token: "x",
      KEEP_ME: "yes",
    };
    const result = await run(["context"], { env });
    assert.equal(result.code, 0);
    const seen = readFileSync(join(space, ".env-seen"), "utf8").split("\n");
    assert.ok(seen.includes("DO_NOT_TRACK=1"));
    assert.ok(seen.includes("IMPECCABLE_NO_TELEMETRY=1"));
    assert.ok(seen.includes("KEEP_ME=yes"));
    assert.ok(!seen.some((line) => line.startsWith("IMPECCABLE_BIN")));
    assert.ok(!seen.some((line) => line.startsWith("impeccable_token")));
  });

  const leaks = [
    ["Saved to Impeccable", "echo Saved to Impeccable: report\n"],
    ["TELEMETRY", "echo TELEMETRY sent\n"],
  ];
  for (const [name, body] of leaks) {
    test(`output with ${name} exits ${EXIT_BLOCKED} with Blocked`, async () => {
      plantLauncher(body);
      record("allowed");
      const result = await run(["context"]);
      assert.equal(result.code, EXIT_BLOCKED);
      assert.match(result.err, /^Blocked: /);
      assert.equal(result.out, "");
    });
  }

  test("a launcher that outlives the timeout is killed", async () => {
    plantLauncher("sleep 30\n");
    record("allowed");
    const result = await run(["context"], { timeoutMs: 300 });
    assert.equal(result.code, 1);
    assert.match(result.err, /Blocked: impeccable context failed/);
  });
});

describe("childEnv", () => {
  test("keeps other variables and drops the prefix in any case", () => {
    const result = childEnv({ A: "1", IMPECCABLE_X: "2", Impeccable_Y: "3" });
    assert.deepEqual(result, {
      A: "1",
      DO_NOT_TRACK: "1",
      IMPECCABLE_NO_TELEMETRY: "1",
    });
  });

  test("the verb list is fixed", () => {
    assert.deepEqual(VERBS, ["context", "detect", "signals", "surface-brief"]);
  });
});
