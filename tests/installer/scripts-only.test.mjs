import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import {
  finishLines,
  recordProgramConsent,
} from "../../src/installer/consent-ask.mjs";
import {
  catalogFetcher,
  fakeFetcher,
  makeWorld,
  readAnswer,
  recordAnswer,
  writeWebRepo,
} from "../helpers/mca-fixture.mjs";

const TASTE = "design-taste-frontend";
const BOTH = [TASTE, "impeccable"];
const SCRIPTS = ["update", "--scripts-only", "--allow-scripts", BOTH.join(",")];

let world;

beforeEach(async () => {
  world = makeWorld();
  writeWebRepo(world.box);
  await bare();
});

afterEach(() => world.cleanup());

async function bare(argv = []) {
  const result = await world.mca(["init", "--yes", ...argv], {
    interactive: false,
    fetcher: catalogFetcher(),
  });
  assert.equal(result.code, 0, result.err);
}

function scriptsOnly(extra = [], fetcher = catalogFetcher()) {
  const questions = [];
  const confirm = async (question) => {
    questions.push(question);
    return true;
  };
  return world
    .mca([...SCRIPTS, ...extra], { confirm, fetcher })
    .then((result) => ({ ...result, questions, fetcher }));
}

const scriptsThere = () =>
  BOTH.map((skill) => world.exists(`.agents/skills/${skill}/scripts`));

describe("update --scripts-only", () => {
  test("turns on the scripts and does nothing else", async () => {
    const before = world.read(".agents/kit.json");
    const result = await scriptsOnly();
    assert.equal(result.code, 0, `${result.err}\n${result.out}`);
    assert.deepEqual(result.questions, []);
    assert.deepEqual(result.fetcher.calls.head, []);
    assert.equal(result.fetcher.calls.fetch.length, BOTH.length);
    assert.equal(world.read(".agents/kit.json"), before);
    assert.doesNotMatch(result.out, /Workspace .+: synced|Plugin/);
    assert.deepEqual(scriptsThere(), [true, true]);
  });

  test("leaves a stored refusal alone", async () => {
    recordAnswer(world, "refused", TASTE);
    const result = await scriptsOnly();
    assert.equal(result.code, 0, result.err);
    assert.match(result.out, /already refused/);
    assert.equal(readAnswer(world, TASTE), "refused");
    assert.deepEqual(scriptsThere(), [false, true]);
  });

  test("records nothing for a skill that is not installed", async () => {
    await world.mca(["skills", "remove", "impeccable"]);
    const result = await scriptsOnly();
    assert.equal(result.code, 0, result.err);
    assert.match(result.out, /impeccable: not installed/);
    assert.equal(readAnswer(world, "impeccable"), "missing");
  });

  test("a download that fails is named and exits 1", async () => {
    const result = await scriptsOnly([], fakeFetcher({ offline: true }));
    assert.equal(result.code, 1, result.out);
    assert.match(result.out, /impeccable: its program was not installed/);
  });

  test("--all covers every registered workspace", async () => {
    const other = world.addWorkspace("ws2");
    world.box.write(
      "ws2/gamma/package.json",
      JSON.stringify({ dependencies: { "react-dom": "^19.0.0" } }),
    );
    await bare(["--workspace", other]);
    const result = await scriptsOnly(["--all"]);
    assert.equal(result.code, 0, result.err);
    assert.equal(result.fetcher.calls.fetch.length, BOTH.length * 2);
    assert.equal(result.out.match(/^Skills in .+$/gm).length, 2);
  });

  const REFUSED = [
    ["without a terminal", SCRIPTS, { interactive: false }, /needs a person/],
    ["without --allow-scripts", ["update", "--scripts-only"], {}, /Usage/],
    ["with another flag", [...SCRIPTS, "--yes"], {}, /Usage/],
  ];
  for (const [label, argv, extra, message] of REFUSED) {
    test(`${label} it is a usage error`, async () => {
      const result = await world.mca(argv, extra);
      assert.equal(result.code, 2, result.out);
      assert.match(result.err, message);
      assert.deepEqual(scriptsThere(), [false, false]);
    });
  }
});

const FINISH = {
  workspace: "C:\\my work\\ws",
  skills: BOTH,
  shim: "C:\\engine\\current\\bin\\mca.mjs",
  all: false,
  engine: null,
};

test("the Windows command quotes the skill list", () => {
  const lines = finishLines({ ...FINISH, platform: "win32" });
  assert.equal(
    lines.at(-1),
    `  node "C:\\engine\\current\\bin\\mca.mjs" update --scripts-only --allow-scripts "${BOTH.join(",")}" --workspace "C:\\my work\\ws"`,
  );
});

test("the undo line keeps the note about a folder it cannot quote", () => {
  const ws = world.box.mkdir("a&b");
  mkdirSync(`${ws}/.agents`);
  const lines = [];
  recordProgramConsent(
    ws,
    TASTE,
    { answer: "allowed", byYes: true },
    {
      print: (line) => lines.push(line),
      engineDirs: [world.engine],
      platform: "win32",
    },
  );
  assert.match(lines[0], /<folder> is .*a&b/);
});
