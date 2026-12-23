import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  catalogFetcher,
  makeWorld,
  readAnswer,
  writeWebRepo,
} from "../helpers/mca-fixture.mjs";
import { screenTerminal } from "../helpers/screen-terminal.mjs";
import { scriptedPrompt } from "../helpers/scripted-prompt.mjs";

const TASTE = "design-taste-frontend";
const BOTH = [TASTE, "impeccable"];

let world;

beforeEach(async () => {
  world = makeWorld();
  writeWebRepo(world.box);
  await world.mca(["init", "--yes", "--no-third-party"], {
    interactive: false,
  });
});

afterEach(() => world.cleanup());

const skillsRun = (argv, extra) =>
  world.mca(argv, { fetcher: catalogFetcher(), ...extra });

const answers = () => BOTH.map((skill) => readAnswer(world, skill));

const scriptsThere = () =>
  BOTH.map((skill) => world.exists(`.agents/skills/${skill}/scripts`));

function answering(decline = []) {
  const questions = [];
  const confirm = async (question) => {
    questions.push(question);
    return !decline.some((name) => question.startsWith(`Install ${name} `));
  };
  return { questions, extra: { confirm } };
}

const turnOn = (questions) =>
  questions.filter((question) => question.startsWith("Turn on"));

const questionsOf = (term) =>
  turnOn(term.questions.map((question) => question.replace(/ \[.*$/, "")));

const WAYS = [
  ["add, one by one", "add", () => scriptedPrompt(["a", "y"])],
  ["add, on the list", "add", () => screenTerminal({ reply: () => "y" })],
  ["update, on the list", "update", () => screenTerminal({ reply: () => "y" })],
];

describe("adding skills in a terminal still asks about the scripts", () => {
  for (const [label, action, terminal] of WAYS) {
    test(`skills ${label}: one question, scripts installed`, async () => {
      const term = terminal();
      const result = await skillsRun(["skills", action], term.extra);
      assert.equal(result.code, 0, result.err);
      assert.equal(questionsOf(term).length, 1, term.questions.join("\n"));
      assert.deepEqual(answers(), ["allowed", "allowed"]);
      assert.deepEqual(scriptsThere(), [true, true]);
    });
  }

  test("a skill the person declined is not named", async () => {
    const prompt = answering([TASTE]);
    await skillsRun(["skills", "add"], prompt.extra);
    assert.deepEqual(turnOn(prompt.questions), [
      "Turn on impeccable's helper scripts?",
    ]);
    assert.deepEqual(answers(), ["missing", "allowed"]);
  });

  test("--yes on a skills command never turns scripts on", async () => {
    const prompt = answering();
    await skillsRun(["skills", "add", "--yes"], prompt.extra);
    assert.deepEqual(turnOn(prompt.questions), []);
    assert.deepEqual(answers(), ["missing", "missing"]);
  });
});

test("--no-third-party leaves installed skills and their scripts alone", async () => {
  await skillsRun(["init", "--yes"], { interactive: false });
  const fetcher = catalogFetcher();
  const result = await world.mca(["init", "--yes", "--no-third-party"], {
    fetcher,
    env: { MCA_ENGINE_HOME: world.engine, TERM: "dumb" },
  });
  assert.equal(result.code, 0, result.err);
  assert.equal(fetcher.calls.fetch.length, 0);
  assert.deepEqual(answers(), ["missing", "missing"]);
  assert.deepEqual(scriptsThere(), [false, false]);
});
