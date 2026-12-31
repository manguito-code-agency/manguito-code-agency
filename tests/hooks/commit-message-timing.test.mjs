import { after, mock, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { quoteSingle } from "../../payload/core/lib/guard-check/generate.mjs";
import { findCommits } from "../../payload/core/lib/hooks/commit-args.mjs";
import { commitMessage } from "../../payload/core/lib/hooks/gates/commit-message.mjs";
import { commitWorld } from "../helpers/commit-gate.mjs";
import { coreDir } from "../helpers/commit-repo.mjs";
import {
  HOOK_BUDGET_MS,
  SPAWNED_PATHS,
  assertSpawnedDecision,
  spawnGuard,
} from "../helpers/spawned-guard.mjs";
import { psQuote } from "../helpers/guard-tables.mjs";

const w = commitWorld();
after(() => w.world.cleanup());
const ws = w.world.workspace;

execFileSync("git", ["init", "-q", w.alpha]);
writeFileSync(join(w.alpha, "commitlint.config.js"), "module.exports = {};");
writeFileSync(
  join(w.alpha, "package.json"),
  JSON.stringify({ name: "x", padding: "p".repeat(1024 * 1024 - 64) }),
);
writeFileSync(
  join(w.alpha, "big.txt"),
  `feat: add x\n\n${"y".repeat(64 * 1024 - 64)}`,
);
writeFileSync(join(w.alpha, "ok.txt"), "feat: add x\n");

const LONG = "q".repeat(4100);
const SCRIPT = quoteSingle("true;".repeat(2001));
const chain = ["a", "b", "c", "d"]
  .map((dir) => `sudo -n cd ${dir}`)
  .join(" && ");
const HEAVY = [
  ["a sudo -n cd chain", chain],
  ["a ksh script of 2001 parts", `ksh ${SCRIPT}`],
  ["a long touch target", `touch ${LONG}`],
  ["a long cmd /c target", `cmd /c del ${LONG} & echo`],
];

const context = (started) => ({
  kit: { rules: { git: {} } },
  workspace: ws,
  coreDir,
  homedir: w.world.home,
  started,
});

function event(command) {
  return {
    tool: "shell",
    command,
    cwd: join(ws, "beta"),
    shellDialect: "bash",
  };
}

test("a call with no commit costs under 1 ms in process", () => {
  const ctx = context(Date.now());
  const started = process.hrtime.bigint();
  for (let at = 0; at < 100; at += 1) commitMessage.run(event("ls -la"), ctx);
  const each = Number(process.hrtime.bigint() - started) / 1e6 / 100;
  assert.ok(each < 1, `${each} ms`);
});

test("a 32 KiB command with eight commits reads in under 50 ms", () => {
  const one = 'git commit -m "feat: a commit with a plain message text"';
  const filler = "# ".padEnd(3300, "f");
  const command = Array.from({ length: 8 }, () => `${one}\n${filler}`).join(
    "\n",
  );
  assert.ok(command.length > 26 * 1024 && command.length <= 32768);
  const ctx = context(Date.now());
  commitMessage.run(event(command), ctx);
  const started = process.hrtime.bigint();
  const result = commitMessage.run(event(command), ctx);
  const ms = Number(process.hrtime.bigint() - started) / 1e6;
  assert.equal(result, null);
  assert.ok(ms < 50, `${ms} ms`);
});

test("a clock past the hard limit asks instead of reading", () => {
  const result = commitMessage.run(
    event('git commit -m "feat: x"'),
    context(Date.now() - 5000),
  );
  assert.equal(result.action, "ask");
  assert.match(result.message, /not checked in time/);
});

test("the deadline is checked before each judged commit", () => {
  const one = `git -C ${w.alpha} commit -m "feat: add x"`;
  const command = [one, one, one].join(" && ");
  let readings = 0;
  findCommits(command, {
    dialect: "bash",
    cwd: join(ws, "beta"),
    home: w.world.home,
    tick: () => {
      readings += 1;
    },
  });
  const base = Date.now();
  let calls = 0;
  const clock = mock.method(Date, "now", () => {
    calls += 1;
    return calls > readings + 2 ? base + 10_000 : base;
  });
  try {
    const result = commitMessage.run(event(command), context(base));
    assert.equal(result.action, "ask");
    assert.match(result.message, /not checked in time/);
  } finally {
    clock.mock.restore();
  }
});

test("a command over 32 KiB with a commit asks", () => {
  const result = commitMessage.run(
    event(`git commit -m "feat: x" # ${"x".repeat(33000)}`),
    context(Date.now()),
  );
  assert.equal(result.action, "ask");
});

let worst = 0;

for (const path of SPAWNED_PATHS) {
  for (const [name, heavy] of HEAVY) {
    test(`${path}: ${name} before a 64 KiB commit file stays inside the budget`, () => {
      const command = `${heavy}; git -C ${w.alpha} commit -F big.txt`;
      const sent =
        path === "claude-powershell" ? `bash -c ${psQuote(command)}` : command;
      const result = spawnGuard(w.world, path, sent);
      worst = Math.max(worst, result.ms);
      assert.equal(result.killed, false);
      assert.ok(result.ms < HOOK_BUDGET_MS, `${result.ms} ms`);
      assert.notEqual(result.decision, "empty");
    });
  }
}

for (const path of SPAWNED_PATHS) {
  test(`${path}: a bad message is still blocked inside the budget`, () => {
    const sent = `git -C ${ws}/beta commit -m "Update stuff."`;
    const result = assertSpawnedDecision(w.world, path, sent, "deny");
    worst = Math.max(worst, result.ms);
  });
}

after(() => {
  process.stdout.write(
    `commit gate worst spawned time: ${Math.round(worst)} ms\n`,
  );
});
