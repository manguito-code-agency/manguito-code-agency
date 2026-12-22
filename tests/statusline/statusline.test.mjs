import { afterEach, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { MAX_INPUT_BYTES } from "../../payload/core/lib/statusline/cli.mjs";
import {
  limitsPath,
  readLimits,
} from "../../payload/core/lib/statusline/store.mjs";
import { repoRoot } from "../helpers/mca-fixture.mjs";
import { posixOnly } from "../helpers/platform.mjs";
import { makeTempDir } from "../helpers/temp-dir.mjs";
import {
  HOUR,
  limitWindow,
  runStatusline,
  savedLimits,
  statusInput,
} from "./helpers.mjs";

const NOW = Date.UTC(2026, 11, 11, 12, 0, 0);
const DAY = 24 * HOUR;
const session = limitWindow(NOW, 24.4, 2 * HOUR);
const week = limitWindow(NOW, 41, 3 * DAY);
const both = { five_hour: session, seven_day: week };

let root;
let env;
beforeEach(() => {
  root = makeTempDir("mca-statusline-");
  env = { CLAUDE_CONFIG_DIR: join(root, "config") };
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const run = (chunks, options) =>
  runStatusline(chunks, { env, now: () => NOW, ...options });

describe("saving", () => {
  test("clears temp files a cancelled run left, and only old ones", async () => {
    const dir = dirname(limitsPath(env));
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const old = new Date(Date.now() - HOUR * 1000);
    const names = {
      stale: "usage-limits.json.11.tmp",
      recent: "usage-limits.json.12.tmp",
      other: "notes.tmp",
    };
    for (const name of Object.values(names)) {
      writeFileSync(join(dir, name), "x");
    }
    for (const name of [names.stale, names.other]) {
      utimesSync(join(dir, name), old, old);
    }
    await run(statusInput(both));
    assert.deepEqual(readdirSync(dir).sort(), [
      names.other,
      "usage-limits.json",
      names.recent,
    ]);
  });

  test("keeps the two windows and nothing else from the input", async () => {
    const extra = { ...session, note: "private" };
    const result = await run(
      statusInput({ ...both, five_hour: extra, spend_limit: session }),
    );
    assert.equal(result.code, 0);
    assert.equal(result.out, "Session 24% used | Week 41% used\n");
    assert.deepEqual(savedLimits(env), both);
    assert.deepEqual(readdirSync(dirname(limitsPath(env))), [
      "usage-limits.json",
    ]);
  });

  test("the folder and file are private", posixOnly("modes"), async () => {
    await run(statusInput(both));
    const mode = (path) => lstatSync(path).mode & 0o777;
    assert.equal(mode(limitsPath(env)), 0o600);
    assert.equal(mode(dirname(limitsPath(env))), 0o700);
  });

  test("a window that is absent or bad leaves the other one", async () => {
    const result = await run(statusInput({ five_hour: null, seven_day: week }));
    assert.equal(result.out, "Week 41% used\n");
    assert.deepEqual(savedLimits(env), { seven_day: week });
  });

  const withSession = (change) =>
    statusInput({ five_hour: { ...session, ...change } });
  const unusable = [
    ["no input", ""],
    ["not JSON", "garbage"],
    ["a JSON array", "[]"],
    ["no rate limits", statusInput(undefined)],
    ["a string percentage", withSession({ used_percentage: "24" })],
    ["a negative percentage", withSession({ used_percentage: -1 })],
    ["a percentage over 100", withSession({ used_percentage: 101 })],
    ["a fractional reset", withSession({ resets_at: session.resets_at + 0.5 })],
    ["milliseconds", withSession({ resets_at: session.resets_at * 1000 })],
    ["a past reset", withSession({ resets_at: session.resets_at - 3 * HOUR })],
    ["a far reset", withSession({ resets_at: session.resets_at + 5 * HOUR })],
    ["oversized input", `${statusInput(both)}${" ".repeat(MAX_INPUT_BYTES)}`],
  ];
  for (const [label, input] of unusable) {
    test(`${label} prints nothing and saves nothing`, async () => {
      assert.deepEqual(await run(input), { code: 0, out: "", err: "" });
      assert.equal(savedLimits(env), null);
    });
  }

  test("input without limits keeps the saved figures", async () => {
    await run(statusInput(both));
    await run(statusInput(undefined));
    assert.deepEqual(savedLimits(env), both);
  });
});

describe("refused places", () => {
  const folder = () => dirname(limitsPath(env));
  const elsewhere = () => join(root, "elsewhere.json");
  const places = [
    [
      "a linked file",
      () => {
        mkdirSync(folder(), { recursive: true, mode: 0o700 });
        writeFileSync(elsewhere(), JSON.stringify(both));
        symlinkSync(elsewhere(), limitsPath(env));
      },
    ],
    [
      "a linked folder",
      () => {
        const real = join(root, "real");
        mkdirSync(real, { mode: 0o700 });
        writeFileSync(join(real, "usage-limits.json"), JSON.stringify(both));
        mkdirSync(dirname(folder()), { recursive: true });
        symlinkSync(real, folder());
      },
    ],
    [
      "a folder others can read",
      () => {
        mkdirSync(folder(), { recursive: true });
        chmodSync(folder(), 0o755);
        writeFileSync(limitsPath(env), JSON.stringify(both));
      },
    ],
  ];
  for (const [label, plant] of places) {
    test(`${label} is neither read nor written`, posixOnly(label), async () => {
      plant();
      const before = lstatSync(limitsPath(env)).mtimeMs;
      const result = await run(statusInput({ five_hour: session }));
      assert.equal(result.code, 0);
      assert.equal(result.out, "Session 24% used\n");
      assert.equal(lstatSync(limitsPath(env)).mtimeMs, before);
      assert.deepEqual(readLimits({ env, now: NOW }), {});
    });
  }

  test("a folder that cannot be made is silent", async () => {
    writeFileSync(env.CLAUDE_CONFIG_DIR, "a file");
    const result = await run(statusInput(both));
    assert.equal(result.code, 0);
    assert.equal(result.err, "");
  });
});

describe("--pass", () => {
  const pass = { argv: ["--pass"] };

  test("forwards the input byte for byte and saves", async () => {
    const input = `${statusInput(both)}\n`;
    const chunks = [input.slice(0, 7), input.slice(7)];
    assert.equal((await run(chunks, pass)).out, input);
    assert.deepEqual(savedLimits(env), both);
  });

  test("forwards oversized input without saving it", async () => {
    const input = `${statusInput(both)}${" ".repeat(MAX_INPUT_BYTES)}`;
    assert.equal((await run(input, pass)).out, input);
    assert.equal(savedLimits(env), null);
  });
});

test("an unknown argument or a terminal only explains itself", async () => {
  const terminal = { stdin: { isTTY: true } };
  for (const options of [{ argv: ["--exec"] }, terminal]) {
    const result = await run(statusInput(both), options);
    assert.equal(result.code, 0);
    assert.equal(result.out, "");
    assert.match(result.err, /^Usage: mca\.mjs statusline/);
  }
});

describe("the command line", () => {
  const cli = join(repoRoot, "payload/core/bin/mca.mjs");
  const live = () =>
    statusInput({ five_hour: limitWindow(Date.now(), 24, HOUR) });
  const spawn = (command, args, input) =>
    spawnSync(command, args, {
      encoding: "utf8",
      input,
      env: { ...process.env, ...env },
    });
  const shell = (reader) =>
    spawn(
      "sh",
      ["-c", `"${process.execPath}" "${cli}" statusline --pass | ${reader}`],
      live(),
    );

  test("prints a line and exits 0", () => {
    const result = spawn(process.execPath, [cli, "statusline"], live());
    assert.equal(result.status, 0);
    assert.equal(result.stdout, "Session 24% used\n");
  });

  test("another status line gets the input", posixOnly("sh pipe"), () => {
    const result = shell("cat");
    assert.equal(JSON.parse(result.stdout).email, "dev@example.com");
    assert.ok(savedLimits(env).five_hour);
  });

  test("a reader that ignores it is fine", posixOnly("sh pipe"), () => {
    const result = shell("true");
    assert.equal(result.status, 0);
    assert.equal(result.stderr, "");
  });
});
