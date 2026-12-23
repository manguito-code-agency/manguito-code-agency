import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  askProgramConsents,
  collectProgramConsent,
  parseAllowScripts,
  recordProgramConsent,
} from "../../src/installer/consent-ask.mjs";
import { consentRel } from "../../payload/core/lib/state/program-consent.mjs";
import {
  catalogFetcher,
  makeWorld,
  writeWebRepo,
  readAnswer,
  recordAnswer,
  consentIn,
} from "../helpers/mca-fixture.mjs";

const TASTE = "design-taste-frontend";
const DIR = `.agents/skills/${TASTE}`;

let world;

beforeEach(() => {
  world = makeWorld();
});

afterEach(() => world.cleanup());

function answering(answers) {
  const questions = [];
  const confirm = async (question) => {
    questions.push(question);
    const hit = Object.entries(answers).find(([prefix]) =>
      question.startsWith(prefix),
    );
    return hit === undefined ? true : hit[1];
  };
  return { questions, extra: { confirm } };
}

const turnOnAsks = (questions) =>
  questions.filter((question) => question.startsWith("Turn on "));

async function initWeb(argv, extra) {
  writeWebRepo(world.box);
  return world.mca(["init", ...argv], { fetcher: catalogFetcher(), ...extra });
}

describe("init asks about the gated skills", () => {
  test("a skill installs its scripts and hook when the answer is yes", async () => {
    const prompt = answering({ "Turn on ": true });
    const result = await initWeb([], prompt.extra);
    assert.equal(result.code, 0, result.err);
    assert.equal(world.exists(`${DIR}/scripts/launch`), true);
    assert.ok(world.read(`${DIR}/SKILL.md`).includes("hooks:"));
    assert.match(result.out, new RegExp(`${TASTE}: helper scripts allowed`));
  });

  test("--yes --allow-scripts in a terminal names what each allowed skill got", async () => {
    const prompt = answering({});
    const result = await initWeb(
      ["--yes", "--allow-scripts", TASTE],
      prompt.extra,
    );
    assert.equal(result.code, 0, result.err);
    assert.deepEqual(turnOnAsks(prompt.questions), []);
    assert.equal(readAnswer(world, TASTE), "allowed");
    assert.equal(world.exists(`${DIR}/scripts/launch`), true);
  });

  test("a shell with no terminal asks nothing and keeps the hint", async () => {
    const prompt = answering({});
    const result = await initWeb(["--yes"], {
      ...prompt.extra,
      interactive: false,
    });
    assert.equal(result.code, 0, result.err);
    assert.deepEqual(prompt.questions, []);
    assert.equal(readAnswer(world, TASTE), "missing");
    assert.match(result.out, /paste this in your own terminal/);
  });

  test("--allow-scripts without a terminal is a usage error and writes nothing", async () => {
    const result = await initWeb(["--yes", "--allow-scripts", TASTE], {
      interactive: false,
    });
    assert.equal(result.code, 2);
    assert.match(result.err, /--allow-scripts needs a person at the keyboard/);
    assert.equal(world.exists(".agents"), false);
  });

  test("--allow-scripts with an unknown skill is a usage error", async () => {
    const result = await initWeb(["--yes", "--allow-scripts", "other"], {});
    assert.equal(result.code, 2);
    assert.match(result.err, /--allow-scripts takes skills from/);
  });

  test("a dry run asks nothing", async () => {
    const prompt = answering({});
    const result = await initWeb(["--dry-run"], prompt.extra);
    assert.equal(result.code, 0, result.err);
    assert.deepEqual(turnOnAsks(prompt.questions), []);
  });
});

describe("update asks when the answer is missing, never when it is refused", () => {
  async function installedWithoutAnswers() {
    await initWeb(["--yes"], { interactive: false });
    assert.equal(readAnswer(world, TASTE), "missing");
  }

  test("an installed skill with no answer is asked about and then installs its scripts", async () => {
    await installedWithoutAnswers();
    const prompt = answering({
      "Turn on impeccable": false,
      [`Turn on ${TASTE}`]: true,
    });
    const result = await world.mca(["update"], {
      fetcher: catalogFetcher(),
      ...prompt.extra,
    });
    assert.equal(result.code, 0, result.err);
    assert.equal(turnOnAsks(prompt.questions).length, 1);
    assert.equal(world.exists(`${DIR}/scripts/launch`), true);
    assert.ok(world.read(`${DIR}/SKILL.md`).includes("hooks:"));
    assert.equal(
      world.lock().thirdParty.find((o) => o.name === TASTE).program,
      "installed",
    );
  });

  test("a refused answer is not asked again", async () => {
    await installedWithoutAnswers();
    recordAnswer(world, "refused", TASTE);
    recordAnswer(world, "refused", "impeccable");
    const prompt = answering({});
    const result = await world.mca(["update"], {
      fetcher: catalogFetcher(),
      ...prompt.extra,
    });
    assert.equal(result.code, 0, result.err);
    assert.deepEqual(turnOnAsks(prompt.questions), []);
    assert.equal(world.exists(`${DIR}/scripts`), false);
  });

  test("an answered no on update is recorded as refused and stays quiet next time", async () => {
    await installedWithoutAnswers();
    const prompt = answering({ "Turn on ": false });
    await world.mca(["update"], { fetcher: catalogFetcher(), ...prompt.extra });
    assert.equal(readAnswer(world, TASTE), "refused");
    const again = answering({});
    await world.mca(["update"], { fetcher: catalogFetcher(), ...again.extra });
    assert.deepEqual(turnOnAsks(again.questions), []);
  });

  test("--allow-scripts turns on the named skill and asks nothing under --yes", async () => {
    await installedWithoutAnswers();
    const prompt = answering({});
    const result = await world.mca(
      ["update", "--yes", "--allow-scripts", TASTE],
      { fetcher: catalogFetcher(), ...prompt.extra },
    );
    assert.equal(result.code, 0, result.err);
    assert.deepEqual(turnOnAsks(prompt.questions), []);
    assert.equal(readAnswer(world, TASTE), "allowed");
    assert.equal(world.exists(`${DIR}/scripts/launch`), true);
  });

  const refusals = [
    ["a refused answer", () => recordAnswer(world, "refused", TASTE)],
    [
      "an unsealed no from an older kit",
      () =>
        writeFileSync(join(world.ws, consentRel(TASTE)), "program: refused\n"),
    ],
  ];
  for (const [label, refuse] of refusals) {
    test(`--allow-scripts does not override ${label}`, async () => {
      await installedWithoutAnswers();
      mkdirSync(join(world.ws, ".agents", "state"), { recursive: true });
      refuse();
      const result = await world.mca(
        ["update", "--yes", "--allow-scripts", TASTE],
        { fetcher: catalogFetcher() },
      );
      assert.equal(result.code, 0, result.err);
      assert.equal(readAnswer(world, TASTE), "refused");
      assert.match(result.out, /already refused/);
      assert.equal(world.exists(`${DIR}/scripts`), false);
    });
  }

  test("a shell with no terminal asks nothing", async () => {
    await installedWithoutAnswers();
    const prompt = answering({});
    const result = await world.mca(["update"], {
      fetcher: catalogFetcher(),
      ...prompt.extra,
      interactive: false,
    });
    assert.equal(result.code, 0, result.err);
    assert.deepEqual(turnOnAsks(prompt.questions), []);
    assert.equal(readAnswer(world, TASTE), "missing");
  });

  test("--allow-scripts on update without a terminal is a usage error", async () => {
    await installedWithoutAnswers();
    const result = await world.mca(["update", "--allow-scripts", TASTE], {
      fetcher: catalogFetcher(),
      interactive: false,
    });
    assert.equal(result.code, 2);
    assert.equal(readAnswer(world, TASTE), "missing");
  });
});

describe("the prompt functions", () => {
  const print = () => {};
  const base = { ownTerminal: true, ask: async () => true, print };

  beforeEach(() => {
    writeWebRepo(world.box);
    Object.assign(base, consentIn(world));
  });

  test("parseAllowScripts splits, trims and de-duplicates", () => {
    assert.deepEqual(parseAllowScripts(undefined), []);
    assert.deepEqual(parseAllowScripts(` impeccable , ${TASTE},impeccable`), [
      "impeccable",
      TASTE,
    ]);
  });

  for (const value of ["", ",", "other", `impeccable,other`]) {
    test(`parseAllowScripts rejects ${JSON.stringify(value)}`, () => {
      assert.throws(() => parseAllowScripts(value), /--allow-scripts takes/);
    });
  }

  for (const [label, context, want, questions] of [
    ["a yes", {}, [{ answer: "allowed" }], 1],
    ["a no", { ask: async () => false }, [{ answer: "refused" }], 1],
    ["--yes", { yes: true }, [{ answer: "allowed", byYes: true }], 0],
    ["no terminal", { ownTerminal: false }, [], 0],
    ["no terminal with --yes", { ownTerminal: false, yes: true }, [], 0],
  ]) {
    test(`askProgramConsents on ${label} writes nothing`, async () => {
      let asked = 0;
      const inner = context.ask ?? base.ask;
      const answers = await askProgramConsents(world.ws, [TASTE, "animate"], {
        ...base,
        ...context,
        ask: async (question) => {
          asked += 1;
          return inner(question);
        },
      });
      assert.deepEqual([...answers.values()], want);
      assert.equal(asked, questions);
      assert.equal(readAnswer(world, TASTE), "missing");
    });
  }

  test("collectProgramConsent asks for entries that carry a program only", async () => {
    const asked = [];
    const answers = await collectProgramConsent(
      world.ws,
      [
        { name: "animate", program: [] },
        { name: TASTE, program: ["scripts/"] },
      ],
      {
        ...base,
        ask: async (question) => {
          asked.push(question);
          return true;
        },
      },
    );
    assert.deepEqual([...answers], [[TASTE, { answer: "allowed" }]]);
    assert.deepEqual(asked, [`Turn on ${TASTE}'s helper scripts?`]);
  });

  test("recordProgramConsent reports a folder it cannot write", () => {
    const lines = [];
    const context = {
      print: (line) => lines.push(line),
      engineDirs: [world.engine],
    };
    recordProgramConsent(world.ws, TASTE, { answer: "allowed" }, context);
    assert.match(lines[0], /could not record the answer/);
  });
});
