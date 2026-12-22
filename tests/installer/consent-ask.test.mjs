import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  askProgramConsent,
  collectProgramConsent,
  parseAllowScripts,
  recordProgramConsent,
} from "../../src/installer/consent-ask.mjs";
import { consentRel } from "../../payload/core/lib/state/program-consent.mjs";
import {
  catalogFiles,
  fakeFetcher,
  makeWorld,
  repoRoot,
  writeWebRepo,
  readAnswer,
  recordAnswer,
  consentIn,
} from "../helpers/mca-fixture.mjs";

const TASTE = "design-taste-frontend";
const shipped = JSON.parse(
  readFileSync(
    join(repoRoot, "payload", "core", "skills-catalog.json"),
    "utf8",
  ),
).skills;
const DIR = `.agents/skills/${TASTE}`;

let world;

beforeEach(() => {
  world = makeWorld();
});

afterEach(() => world.cleanup());

const fetcher = () =>
  fakeFetcher({
    files: catalogFiles(),
    heads: Object.fromEntries(
      shipped.map((entry) => [entry.repo, entry.commit]),
    ),
  });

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
  return world.mca(["init", ...argv], { fetcher: fetcher(), ...extra });
}

describe("init asks once per gated skill", () => {
  test("the answers are written, then the skills install or withhold to match", async () => {
    const prompt = answering({
      "Turn on impeccable": false,
      [`Turn on ${TASTE}`]: true,
    });
    const result = await initWeb([], prompt.extra);
    assert.equal(result.code, 0, result.err);
    assert.deepEqual(turnOnAsks(prompt.questions), [
      `Turn on ${TASTE}'s helper scripts?`,
      "Turn on impeccable's helper scripts?",
    ]);
    assert.match(result.out, /Impeccable's program downloads a binary/);
    assert.match(result.out, /launch Chrome, fetch from a CDN/);
    assert.equal(readAnswer(world, "impeccable"), "refused");
    assert.equal(readAnswer(world, TASTE), "allowed");
    assert.equal(world.exists(`${DIR}/scripts/launch`), true);
    assert.ok(world.read(`${DIR}/SKILL.md`).includes("hooks:"));
    assert.equal(world.exists(".agents/skills/impeccable/scripts"), false);
    assert.match(result.out, /impeccable: helper scripts refused/);
    assert.match(result.out, new RegExp(`${TASTE}: helper scripts allowed`));
  });

  test("--yes never turns a skill on and asks nothing", async () => {
    const prompt = answering({});
    const result = await initWeb(["--yes"], prompt.extra);
    assert.equal(result.code, 0, result.err);
    assert.deepEqual(turnOnAsks(prompt.questions), []);
    assert.equal(readAnswer(world, TASTE), "missing");
    assert.equal(world.exists(`${DIR}/scripts`), false);
    assert.match(result.out, /consent design-taste-frontend allow/);
  });

  test("--yes --allow-scripts turns on the named skill only", async () => {
    const prompt = answering({});
    const result = await initWeb(
      ["--yes", "--allow-scripts", TASTE],
      prompt.extra,
    );
    assert.equal(result.code, 0, result.err);
    assert.deepEqual(turnOnAsks(prompt.questions), []);
    assert.equal(readAnswer(world, TASTE), "allowed");
    assert.equal(readAnswer(world, "impeccable"), "missing");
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
    assert.match(result.out, /run mca\.mjs consent/);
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
    await initWeb(["--yes"], {});
    assert.equal(readAnswer(world, TASTE), "missing");
  }

  test("an installed skill with no answer is asked about and then installs its scripts", async () => {
    await installedWithoutAnswers();
    const prompt = answering({
      "Turn on impeccable": false,
      [`Turn on ${TASTE}`]: true,
    });
    const result = await world.mca(["update"], {
      fetcher: fetcher(),
      ...prompt.extra,
    });
    assert.equal(result.code, 0, result.err);
    assert.equal(turnOnAsks(prompt.questions).length, 2);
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
      fetcher: fetcher(),
      ...prompt.extra,
    });
    assert.equal(result.code, 0, result.err);
    assert.deepEqual(turnOnAsks(prompt.questions), []);
    assert.equal(world.exists(`${DIR}/scripts`), false);
  });

  test("an answered no on update is recorded as refused and stays quiet next time", async () => {
    await installedWithoutAnswers();
    const prompt = answering({ "Turn on ": false });
    await world.mca(["update"], { fetcher: fetcher(), ...prompt.extra });
    assert.equal(readAnswer(world, TASTE), "refused");
    const again = answering({});
    await world.mca(["update"], { fetcher: fetcher(), ...again.extra });
    assert.deepEqual(turnOnAsks(again.questions), []);
  });

  test("update --yes asks nothing; --allow-scripts turns the named skill on", async () => {
    await installedWithoutAnswers();
    const quiet = answering({});
    await world.mca(["update", "--yes"], {
      fetcher: fetcher(),
      ...quiet.extra,
    });
    assert.deepEqual(turnOnAsks(quiet.questions), []);
    assert.equal(readAnswer(world, TASTE), "missing");
    const allowed = answering({});
    const result = await world.mca(
      ["update", "--yes", "--allow-scripts", TASTE],
      { fetcher: fetcher(), ...allowed.extra },
    );
    assert.equal(result.code, 0, result.err);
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
        { fetcher: fetcher() },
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
      fetcher: fetcher(),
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
      fetcher: fetcher(),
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

  test("askProgramConsent returns the answer and never touches the disk", async () => {
    assert.equal(await askProgramConsent(world.ws, TASTE, base), "allowed");
    assert.equal(
      await askProgramConsent(world.ws, TASTE, {
        ...base,
        ask: async () => false,
      }),
      "refused",
    );
    assert.equal(readAnswer(world, TASTE), "missing");
  });

  for (const [label, context] of [
    ["yes", { yes: true }],
    ["no terminal", { ownTerminal: false }],
  ]) {
    test(`askProgramConsent skips on ${label}`, async () => {
      let asked = false;
      const ask = async () => {
        asked = true;
        return true;
      };
      const answer = await askProgramConsent(world.ws, TASTE, {
        ...base,
        ...context,
        ask,
      });
      assert.equal(answer, null);
      assert.equal(asked, false);
    });
  }

  test("askProgramConsent ignores a skill that is not gated", async () => {
    assert.equal(await askProgramConsent(world.ws, "animate", base), null);
  });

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
    assert.deepEqual([...answers], [[TASTE, "allowed"]]);
    assert.deepEqual(asked, [`Turn on ${TASTE}'s helper scripts?`]);
  });

  test("recordProgramConsent reports a folder it cannot write", () => {
    const lines = [];
    recordProgramConsent(
      world.ws,
      TASTE,
      "allowed",
      (line) => lines.push(line),
      [world.engine],
    );
    assert.match(lines[0], /could not record the answer/);
    recordProgramConsent(world.ws, TASTE, null, (line) => lines.push(line));
    assert.equal(lines.length, 1);
  });
});
