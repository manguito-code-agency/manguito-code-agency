import { execFileSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { delimiter, join } from "node:path";
import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import { quoteSingle } from "../../payload/core/lib/guard-check/generate.mjs";
import { guardDriver, makeHookWorld } from "../helpers/hooks-fixture.mjs";
import { harnessesFor, payloadsFor } from "../helpers/guard-tables.mjs";
import { onWindows, posixOnly } from "../helpers/platform.mjs";
import {
  assertSpawnedDecision,
  spawnGuard,
  spawnedCases,
  HOOK_BUDGET_MS,
} from "../helpers/spawned-guard.mjs";
import { makeTempDir } from "../helpers/temp-dir.mjs";

const world = makeHookWorld();
after(() => world.cleanup());
const ws = world.workspace;
const driver = guardDriver(world);
const HARNESSES = harnessesFor(driver);
const PAYLOADS = payloadsFor(ws);

const LONG = "q".repeat(4100);
const SCRIPT = quoteSingle("true;".repeat(2001));
const chain = (step, separator) =>
  ["a", "b", "c", "d"].map((dir) => step.replace("{dir}", dir)).join(separator);

const SHAPES = [
  ["sudo -n cd chain", (p) => `${chain("sudo -n cd {dir}", " && ")} && ${p}`],
  ["sudo -u cd chain", (p) => `${chain("sudo -u root cd {dir}", "; ")}; ${p}`],
  ["time -p cd chain", (p) => `${chain("time -p cd {dir}", "; ")}; ${p}`],
  ["doas -n cd chain", (p) => `${chain("doas -n cd {dir}", "; ")}; ${p}`],
  ["sudo -D cd chain", (p) => `${chain("sudo -D {dir} cd {dir}", "; ")}; ${p}`],
  [
    "env with an unknown option chain",
    (p) => `${chain("env --foo cd {dir} cd {dir} cd {dir} d", "; ")}; ${p}`,
  ],
  ["a ksh script of 2001 parts", (p) => `ksh ${SCRIPT}; ${p}`],
  ["an env -S script of 2001 parts", (p) => `env -S ${SCRIPT}; ${p}`],
  ["a su -c script of 2001 parts", (p) => `su -c ${SCRIPT} root; ${p}`],
  ["a fish script of 2001 parts", (p) => `fish -c ${SCRIPT}; ${p}`],
  ["a long time -o target", (p) => `time -o ${LONG} true; ${p}`],
  ["a long sudo -e target", (p) => `sudo -e ${LONG}; ${p}`],
  ["a long sudoedit target", (p) => `sudoedit ${LONG}; ${p}`],
  ["a long touch target", (p) => `touch ${LONG}; ${p}`],
  ["a long cmd /c target", (p) => `cmd /c del ${LONG} & echo; ${p}`],
];

describe("a budget the new readings spend never hides a block", () => {
  for (const [shape, build] of SHAPES) {
    for (const [payloadName, payload] of PAYLOADS) {
      for (const [harness, run] of HARNESSES) {
        test(`${shape} before ${payloadName} on ${harness}`, () => {
          assert.equal(run(build(payload)), "deny");
        });
      }
    }
  }
});

describe("a line the guard cannot follow still asks", () => {
  const ROWS = [
    ["four folder moves it cannot read", chain("sudo -n cd {dir}", " && ")],
    ["a long target alone", `time -o ${LONG} true`],
    ["a 2001-part ksh script alone", `ksh ${SCRIPT}`],
  ];
  for (const [name, command] of ROWS) {
    for (const [harness, run] of HARNESSES) {
      test(`${name} on ${harness}`, () => {
        assert.equal(run(command), "ask");
      });
    }
  }
});

describe("spawned hook", () => {
  const SPAWNED = SHAPES.map(([name, build]) => [
    name,
    build("rm -rf ~"),
    "deny",
  ]);
  spawnedCases(world, SPAWNED);
});

const FIFO_ROWS = [];
if (!onWindows) {
  mkdirSync(join(ws, "fifo", ".git"), { recursive: true });
  execFileSync("mkfifo", [join(ws, "fifo", ".git", "HEAD")]);
  execFileSync("mkfifo", [join(ws, "fifo", "engine.json")]);
  FIFO_ROWS.push(
    ["a FIFO as HEAD before a delete", "git -C fifo push -f; rm -rf ~", "deny"],
    [
      "a FIFO as engine.json before a delete",
      "touch fifo/engine.json; rm -rf ~",
      "deny",
    ],
  );
}

describe("spawned hook with a FIFO in a git or engine file", () => {
  spawnedCases(world, FIFO_ROWS);
});

describe("git that is slow never hides a block", () => {
  const STEPS = 40;
  const slowGit = makeTempDir("mca-slow-git-");
  after(() => rmSync(slowGit, { recursive: true, force: true }));
  writeFileSync(join(slowGit, "git"), "#!/bin/sh\nsleep 0.03\nexit 1\n");
  chmodSync(join(slowGit, "git"), 0o755);
  const slowEnv = { PATH: `${slowGit}${delimiter}${process.env.PATH}` };
  const PUSHES = [
    ["claude-powershell", "git push o +HEAD > $x; ", "rm -r -fo ~"],
    ["claude-bash", "git push o +HEAD > x; ", "rm -rf ~"],
    ["antigravity", "git push o +HEAD > x; ", "rm -rf ~"],
  ];
  for (const [path, step, payload] of PUSHES) {
    test(
      `${path}: ${STEPS} slow HEAD pushes before a delete`,
      posixOnly("the fake git is a shell script"),
      () => {
        const command = `${step.repeat(STEPS)}${payload}`;
        assertSpawnedDecision(world, path, command, "deny", slowEnv);
      },
    );
  }
});

describe("a git lookup that timed out is retried", () => {
  const slowGit = makeTempDir("mca-timeout-git-");
  after(() => rmSync(slowGit, { recursive: true, force: true }));
  writeFileSync(
    join(slowGit, "git"),
    [
      "#!/bin/sh",
      'case "$2" in',
      "*/d1|*/d2|*/d3) sleep 0.35; echo feature; exit 0;;",
      "esac",
      'if [ -e "$SLOW_MARK" ]; then echo main; exit 0; fi',
      ': > "$SLOW_MARK"',
      "sleep 1.5",
      "echo main",
      "",
    ].join("\n"),
  );
  chmodSync(join(slowGit, "git"), 0o755);
  const command =
    "git -C d1 push -f o HEAD; git -C d2 push -f o HEAD; git -C d3 push -f o HEAD; git push -f origin HEAD; git -C d4 push o x";
  for (const path of ["claude-bash", "claude-powershell", "antigravity"]) {
    test(
      `${path}: a slow first lookup does not stay cached`,
      posixOnly("the fake git is a shell script"),
      () => {
        const env = {
          PATH: `${slowGit}${delimiter}${process.env.PATH}`,
          SLOW_MARK: join(slowGit, `mark-${path}`),
        };
        assertSpawnedDecision(world, path, command, "deny", env);
      },
    );
  }
});

describe("a FIFO among the plans never stalls the pre-tool hook", () => {
  const SECRET = `export const k = "AKIA${"ABCDEFGHIJKLMNOP"}";\n`;
  const plans = join(ws, ".agents", "state", "plans");
  const ancient = new Date("2020-01-01");
  const plant = () => {
    mkdirSync(plans, { recursive: true });
    execFileSync("mkfifo", [join(plans, "old.md")]);
    utimesSync(join(plans, "old.md"), ancient, ancient);
  };
  const clear = () => rmSync(join(plans, "old.md"), { force: true });

  test(
    "a secret write is still denied",
    posixOnly("mkfifo is not on Windows"),
    () => {
      plant();
      try {
        assertSpawnedDecision(world, "claude-write", SECRET, "deny");
      } finally {
        clear();
      }
    },
  );

  test(
    "a plain write returns inside the budget",
    posixOnly("mkfifo is not on Windows"),
    () => {
      plant();
      try {
        const result = spawnGuard(
          world,
          "claude-write",
          "export const k = 1;\n",
        );
        assert.equal(result.killed, false);
        assert.ok(result.ms < HOOK_BUDGET_MS, `took ${result.ms} ms`);
      } finally {
        clear();
      }
    },
  );
});
