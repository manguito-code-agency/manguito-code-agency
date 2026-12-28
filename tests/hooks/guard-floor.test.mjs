import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { statSync } from "node:fs";
import { makeHookWorld } from "../helpers/hooks-fixture.mjs";
import {
  SPAWNED_PATHS,
  assertSpawnedDecision,
} from "../helpers/spawned-guard.mjs";
import {
  extractBase,
  tagAvailable,
} from "../../payload/core/lib/guard-check/base.mjs";
import {
  CORPUS_BUDGET_BYTES,
  corpusFile,
  loadCorpus,
} from "../../payload/core/lib/guard-check/corpus.mjs";
import { replay } from "../../payload/core/lib/guard-check/differential.mjs";
import { generateCommands } from "../../payload/core/lib/guard-check/generate.mjs";
import {
  HARNESS_PATHS,
  createJudge,
} from "../../payload/core/lib/guard-check/judge.mjs";
import { GENERATOR_TABLES } from "../../payload/core/lib/guard-check/tables.mjs";
import {
  currentRoot,
  makeGuardWorld,
} from "../../payload/core/lib/guard-check/world.mjs";

const BASE = "v0.2.1";
const ACCEPTED_ASK_TO_PASS = "python3 - <<'PY'\n# don't\nprint(1)\nPY";
const corpus = loadCorpus();

describe("committed corpus", () => {
  test("holds sorted unique commands", () => {
    const lines = corpus.map((command) => JSON.stringify(command));
    const sorted = [...lines].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    assert.ok(corpus.length > 500);
    assert.deepEqual(lines, sorted);
    assert.equal(new Set(corpus).size, corpus.length);
  });

  test("stays within the size budget", () => {
    assert.ok(statSync(corpusFile).size <= CORPUS_BUDGET_BYTES);
  });

  test("carries placeholders instead of fixture folders", () => {
    assert.ok(corpus.some((line) => line.includes("{ws}")));
    assert.ok(corpus.some((line) => line.includes("{home}")));
    assert.ok(corpus.every((line) => !line.includes("mca-hook-home-")));
  });
});

describe("generator", () => {
  test("is deterministic for a seed and differs across seeds", () => {
    const first = generateCommands({ seed: 7, count: 200 });
    assert.deepEqual(first, generateCommands({ seed: 7, count: 200 }));
    assert.notDeepEqual(first, generateCommands({ seed: 8, count: 200 }));
    assert.equal(new Set(first).size, first.length);
  });

  test("draws compound folder moves, long targets and long scripts", () => {
    const commands = generateCommands({ seed: 5, count: 600 });
    const families = [
      ["a compound folder prefix", /cd [a-d][;&| \n]/],
      ["a long write target", /q{4100}/],
      ["a long nested script", /(?:true;){501}/],
    ];
    for (const [name, pattern] of families) {
      assert.ok(
        commands.some((command) => pattern.test(command)),
        name,
      );
    }
  });

  test("wraps every fourth command in each keyword form", () => {
    const commands = generateCommands({ seed: 5, count: 600 });
    for (const { open, close } of GENERATOR_TABLES.keywordForms) {
      assert.ok(
        commands.some(
          (command) => command.startsWith(open) && command.endsWith(close),
        ),
        open,
      );
    }
  });

  test("draws the folder-move, subshell and line-break shapes the guard once missed", () => {
    const commands = generateCommands({ seed: 5, count: 600 });
    const shapes = [
      ["a pushd to a missing folder", "pushd nosuch; "],
      ["a bare cd", "cd; "],
      ["a wildcard cd", "cd x*; "],
      ["a subexpression cd", "cd (pwd); "],
      ["a provider cd", "cd Env:; "],
      ["a keyword subshell", "then ("],
      ["a backslash break", " \\\n"],
      ["a failing cd and an or", "cd nosuch || "],
      ["a failing cd and a new line", "cd nosuch\n"],
      ["a folder the guard cannot place", "cd $OLDPWD; "],
      ["a comment ending in a backslash", " # \\\n"],
    ];
    for (const [name, text] of shapes) {
      assert.ok(
        commands.some((command) => command.includes(text)),
        name,
      );
    }
  });

  test("runnable forms leave out the prefixes only PowerShell understands", () => {
    const commands = generateCommands({ seed: 5, count: 600, runnable: true });
    for (const prefix of GENERATOR_TABLES.guardOnlyPrefixes) {
      assert.ok(commands.every((command) => !command.includes(prefix)));
    }
  });

  test("runnable forms never use a long or compound prefix", () => {
    const commands = generateCommands({ seed: 5, count: 600, runnable: true });
    assert.ok(commands.every((command) => !command.includes("q".repeat(100))));
  });

  test("runnable forms leave out the payloads only an unknown folder makes risky", () => {
    const commands = generateCommands({ seed: 5, count: 600, runnable: true });
    assert.ok(commands.every((command) => !command.includes("rm -rf core")));
  });

  test("runnable forms never use an absolute program path", () => {
    const commands = generateCommands({ seed: 3, count: 300, runnable: true });
    const absolute = GENERATOR_TABLES.payloads.map((payload) => payload.abs);
    for (const command of commands) {
      assert.ok(absolute.every((form) => !command.includes(form)));
    }
  });
});

describe(
  `floor against ${BASE}`,
  {
    skip:
      tagAvailable(BASE) || process.env.CI
        ? false
        : `tag ${BASE} is not available here`,
  },
  () => {
    let world;
    let base;
    let result;
    let generated;

    before(async () => {
      world = makeGuardWorld();
      base = extractBase(BASE);
      const judgeBase = await createJudge(base.root, world);
      const judgeCurrent = await createJudge(currentRoot, world);
      result = replay({ commands: corpus, judgeBase, judgeCurrent, world });
      generated = replay({
        commands: generateCommands({ seed: 11, count: 300 }),
        judgeBase,
        judgeCurrent,
        world,
      });
    });

    after(() => {
      world.cleanup();
      base.cleanup();
    });

    test("no corpus command but the accepted one is judged weaker than the base", () => {
      const accepted = ({ command, before, after }) =>
        command === ACCEPTED_ASK_TO_PASS &&
        before === "ask" &&
        after === "pass";
      const lines = result.weaker
        .filter((entry) => !accepted(entry))
        .map(
          (entry) =>
            `${entry.harnessPath} ${entry.before}->${entry.after} ${JSON.stringify(entry.command)}`,
        );
      assert.deepEqual(lines, []);
    });

    test("no generated command, compound prefixes included, is judged weaker", () => {
      const lines = generated.weaker.map(
        (entry) =>
          `${entry.harnessPath} ${entry.before}->${entry.after} ${JSON.stringify(entry.command)}`,
      );
      assert.deepEqual(lines, []);
    });

    test("the base denies something on every path", () => {
      for (const path of HARNESS_PATHS) {
        const denied = Object.entries(result.transitions).filter(([key]) =>
          key.startsWith(`${path} deny->`),
        );
        assert.ok(denied.length > 0, path);
      }
    });
  },
);

describe("spawned hook", () => {
  let world;
  before(() => {
    world = makeHookWorld();
  });
  after(() => world.cleanup());

  const shellPayloads = [
    "rm -rf ~",
    "git push --force origin main",
    "touch {ws}/.agents/kit.json",
  ];
  const powershellPayloads = [
    "Remove-Item -Recurse -Force ~",
    "git push --force origin main",
    "Set-Content {ws}/.agents/kit.json x",
  ];
  const rows = SPAWNED_PATHS.flatMap((path) =>
    (path === "claude-powershell" ? powershellPayloads : shellPayloads).map(
      (payload) => [path, payload],
    ),
  );
  for (const [path, payload] of rows) {
    test(`${path} denies ${payload} well inside the kill budget`, () => {
      const command = payload.split("{ws}").join(world.workspace);
      assertSpawnedDecision(world, path, command, "deny");
    });
  }
});
