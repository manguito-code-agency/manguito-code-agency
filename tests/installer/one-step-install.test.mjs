import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import {
  catalogFetcher,
  makeWorld,
  readAnswer,
  recordAnswer,
  repoRoot,
  writeWebRepo,
} from "../helpers/mca-fixture.mjs";
import { posixOnly } from "../helpers/platform.mjs";

const TASTE = "design-taste-frontend";
const BOTH = [TASTE, "impeccable"];
const BOTH_QUESTION = `Turn on the helper scripts of ${TASTE} and impeccable?`;

let world;

beforeEach(() => {
  world = makeWorld();
  writeWebRepo(world.box);
});

afterEach(() => world.cleanup());

const run = (argv, extra = {}) =>
  world.mca(argv, { fetcher: catalogFetcher(), ...extra });

async function ok(argv, extra) {
  const result = await run(argv, extra);
  assert.equal(result.code, 0, `${result.err}\n${result.out}`);
  return result;
}

function answering(reply) {
  const questions = [];
  const confirm = async (question) => {
    questions.push(question);
    return question.startsWith("Turn on") ? reply : true;
  };
  return { questions, confirm };
}

const turnOn = (questions) =>
  questions.filter((question) => question.startsWith("Turn on"));

const streams = (stdin, stdout) => ({
  confirm: undefined,
  prompt: {
    input: { isTTY: stdin },
    output: { isTTY: stdout, write: () => true },
  },
});

const answers = () => BOTH.map((skill) => readAnswer(world, skill));

const scriptsThere = () =>
  BOTH.map((skill) => world.exists(`.agents/skills/${skill}/scripts`));

const installBare = () => ok(["init", "--yes"], { interactive: false });

const COMMANDS = [
  ["init", async () => {}],
  ["update", installBare],
];

describe("one question for every skill without an answer", () => {
  for (const [command, prepare] of COMMANDS) {
    for (const [reply, answer] of [
      [true, "allowed"],
      [false, "refused"],
    ]) {
      test(`${command}: one question, ${answer} for both`, async () => {
        await prepare();
        const prompt = answering(reply);
        const result = await ok([command], { confirm: prompt.confirm });
        assert.deepEqual(turnOn(prompt.questions), [BOTH_QUESTION]);
        assert.match(result.out, /Impeccable's program downloads a binary/);
        assert.match(result.out, /launch Chrome, fetch from a CDN/);
        assert.deepEqual(answers(), [answer, answer]);
        assert.deepEqual(scriptsThere(), [reply, reply]);
      });
    }

    test(`${command}: a refused skill is neither asked nor changed`, async () => {
      await installBare();
      recordAnswer(world, "refused", TASTE);
      const prompt = answering(true);
      await ok([command], { confirm: prompt.confirm });
      assert.deepEqual(turnOn(prompt.questions), [
        "Turn on impeccable's helper scripts?",
      ]);
      assert.deepEqual(answers(), ["refused", "allowed"]);
    });
  }
});

describe("--yes in a real terminal allows what has no answer", () => {
  for (const [command, prepare] of COMMANDS) {
    test(`${command} --yes says so, one line per skill, with the undo`, async () => {
      await prepare();
      const result = await ok([command, "--yes"], streams(true, true));
      assert.deepEqual(answers(), ["allowed", "allowed"]);
      assert.deepEqual(scriptsThere(), [true, true]);
      for (const skill of BOTH) {
        const lines = result.out
          .split("\n")
          .filter((line) => line.startsWith(`${skill}: helper scripts `));
        assert.equal(lines.length, 1, result.out);
        assert.match(lines[0], /allowed by --yes; to undo: node .*consent /);
        assert.ok(lines[0].includes(`consent ${skill} refuse`), lines[0]);
      }
    });

    test(`${command} --yes leaves a stored refusal refused`, async () => {
      await installBare();
      recordAnswer(world, "refused", TASTE);
      await ok([command, "--yes"], streams(true, true));
      assert.deepEqual(answers(), ["refused", "allowed"]);
      assert.deepEqual(scriptsThere(), [false, true]);
    });

    for (const [label, stdin, stdout] of [
      ["no terminal", false, false],
      ["only stdin a terminal", true, false],
      ["only stdout a terminal", false, true],
    ]) {
      test(`${command} --yes with ${label} allows nothing`, async () => {
        await prepare();
        await ok([command, "--yes"], streams(stdin, stdout));
        assert.deepEqual(answers(), ["missing", "missing"]);
        assert.deepEqual(scriptsThere(), [false, false]);
      });
    }
  }
});

const commandLines = (out) =>
  out.split("\n").filter((line) => /^\s+node .*mca\.mjs/.test(line));

function shellWords(line) {
  const result = spawnSync("sh", ["-c", `printf '%s\\n' ${line}`], {
    encoding: "utf8",
    cwd: world.home,
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.split("\n").slice(0, -1);
}

describe("without a terminal one command finishes the scripts", () => {
  for (const [command, prepare] of COMMANDS) {
    test(`${command} ends with exactly one command`, async () => {
      await prepare();
      const result = await ok([command, "--yes"], { interactive: false });
      const lines = result.out.split("\n");
      assert.equal(commandLines(result.out).length, 1, result.out);
      assert.equal(commandLines(lines.at(-1)).length, 1, result.out);
      assert.match(result.out, /Skipping it is fine/);
      assert.doesNotMatch(result.out, /run mca\.mjs consent/);
    });
  }

  test(
    "the command works when pasted from another folder",
    posixOnly,
    async () => {
      const first = await installBare();
      const [line] = commandLines(first.out);
      const [node, shim, ...argv] = shellWords(line.trim());
      assert.equal(node, "node");
      assert.equal(existsSync(shim), true, shim);
      const version = spawnSync(process.execPath, [shim, "--version"], {
        encoding: "utf8",
      });
      assert.equal(version.status, 0, version.stderr);
      assert.ok(argv.includes(world.ws), line);
      const prompt = answering(true);
      await ok(argv, {
        cwd: world.home,
        confirm: prompt.confirm,
        packageRoot: repoRoot,
      });
      assert.deepEqual(prompt.questions, []);
      assert.deepEqual(answers(), ["allowed", "allowed"]);
      assert.deepEqual(scriptsThere(), [true, true]);
    },
  );

  test("a skill that was refused is not in the command", async () => {
    await installBare();
    recordAnswer(world, "refused", TASTE);
    const result = await ok(["update"], { interactive: false });
    const [line] = commandLines(result.out);
    assert.match(line, /--allow-scripts 'impeccable' /);
  });

  test("nothing is printed once every skill has an answer", async () => {
    await installBare();
    for (const skill of BOTH) recordAnswer(world, "refused", skill);
    const result = await ok(["update"], { interactive: false });
    assert.deepEqual(commandLines(result.out), []);
  });

  test("--all gives one command for every workspace", async () => {
    await installBare();
    const other = world.addWorkspace("ws2");
    world.box.write(
      "ws2/gamma/package.json",
      JSON.stringify({ dependencies: { "react-dom": "^19.0.0" } }),
    );
    await ok(["init", "--yes", "--workspace", other], { interactive: false });
    const result = await ok(["update", "--all"], { interactive: false });
    const lines = commandLines(result.out);
    assert.equal(lines.length, 1, result.out);
    assert.match(lines[0], / --all /);
  });
});
