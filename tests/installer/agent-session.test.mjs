import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import {
  catalogFetcher,
  makeWorld,
  readAnswer,
  recordAnswer,
  writeWebRepo,
} from "../helpers/mca-fixture.mjs";
import { inTerminal, mcaInTerminal, needsPty } from "../helpers/pty.mjs";

const BOTH = ["design-taste-frontend", "impeccable"];
const MARKERS = [
  "CLAUDE_CODE_CHILD_SESSION",
  "CLAUDE_CODE_SESSION_ID",
  "ANTIGRAVITY_AGENT",
  "ANTIGRAVITY_CONVERSATION_ID",
];
const YES = [["Turn on", "y"]];

let world;

beforeEach(async () => {
  world = makeWorld();
  writeWebRepo(world.box);
  const bare = await world.mca(["init", "--yes"], {
    interactive: false,
    fetcher: catalogFetcher(),
  });
  assert.equal(bare.code, 0, bare.err);
});

afterEach(() => world.cleanup());

const answers = () => BOTH.map((skill) => readAnswer(world, skill));

const WAYS = [
  [
    "--yes",
    ["update", "--yes"],
    { code: 0, person: ["allowed", "allowed"], asked: false },
  ],
  [
    "the question",
    ["update"],
    { code: 0, person: ["allowed", "allowed"], asked: true },
  ],
  [
    "--allow-scripts",
    ["update", "--allow-scripts", BOTH.join(",")],
    { code: 0, person: ["allowed", "allowed"], asked: false },
  ],
];

describe("an agent's terminal is not a person's", needsPty, () => {
  for (const [label, argv, expected] of WAYS) {
    for (const marker of MARKERS) {
      test(`${label} with ${marker} allows nothing and names it`, () => {
        const result = mcaInTerminal(world, argv, {
          answers: YES,
          env: { [marker]: "1", CLAUDECODE: "1" },
        });
        const refused = label === "--allow-scripts" ? 2 : 0;
        assert.equal(result.code, refused, result.out);
        assert.ok(result.out.includes(marker), result.out);
        assert.match(result.out, /a new terminal that no agent started/);
        assert.doesNotMatch(result.out, /Turn on the helper scripts/);
        assert.deepEqual(answers(), ["missing", "missing"]);
      });
    }

    test(`${label} with CLAUDECODE alone is still a person`, () => {
      const result = mcaInTerminal(world, argv, {
        answers: YES,
        env: { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: "" },
      });
      assert.equal(result.code, expected.code, result.out);
      assert.equal(
        result.out.includes("Turn on the helper scripts"),
        expected.asked,
        result.out,
      );
      assert.deepEqual(answers(), expected.person);
    });
  }

  test("init asks nothing about scripts in an agent's terminal", () => {
    const result = mcaInTerminal(world, ["init"], {
      answers: [...YES, ["Apply this plan", "y"]],
      env: { ANTIGRAVITY_AGENT: "1" },
    });
    assert.equal(result.code, 0, result.out);
    assert.doesNotMatch(result.out, /Turn on the helper scripts/);
    assert.deepEqual(answers(), ["missing", "missing"]);
  });

  const PATHS = [
    [
      "the engine's current command",
      () => join(world.engine, "current", "bin", "mca.mjs"),
    ],
    [
      "the workspace core",
      () => join(world.ws, ".agents", "core", "bin", "mca.mjs"),
    ],
  ];

  const typedConsent = (path, action, env) =>
    inTerminal(
      world,
      [path(), "consent", "impeccable", action, "--workspace", world.ws],
      { answers: [["Type yes", "yes"]], env },
    );

  for (const [label, path] of PATHS) {
    for (const marker of MARKERS) {
      for (const action of ["allow", "refuse", "clear"]) {
        test(`consent ${action} through ${label} with ${marker} is refused`, () => {
          recordAnswer(world, "refused", "impeccable");
          const result = typedConsent(path, action, { [marker]: "1" });
          assert.equal(result.code, 1, result.out);
          assert.ok(result.out.includes(marker), result.out);
          assert.doesNotMatch(result.out, /Type yes/);
          assert.equal(readAnswer(world, "impeccable"), "refused");
        });
      }
    }

    test(`consent typed through ${label} with CLAUDECODE alone is accepted`, () => {
      const result = typedConsent(path, "allow", { CLAUDECODE: "1" });
      assert.equal(result.code, 0, result.out);
      assert.equal(readAnswer(world, "impeccable"), "allowed");
    });
  }
});

test("--trust-plugin in an agent session names the marker", async () => {
  const result = await world.mca(["update", "--trust-plugin"], {
    env: { MCA_ENGINE_HOME: world.engine, CLAUDE_CODE_SESSION_ID: "s1" },
  });
  assert.equal(result.code, 2, result.out);
  assert.match(result.err, /--trust-plugin needs a person/);
  assert.match(result.err, /CLAUDE_CODE_SESSION_ID/);
});
