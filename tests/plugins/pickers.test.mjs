import { afterEach, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import {
  forgetAnswers,
  keepAnswers,
  pluginConfigPath,
  readKeptAnswers,
} from "../../payload/core/lib/plugins/config-store.mjs";
import { parseManifest } from "../../payload/core/lib/plugins/manifest.mjs";
import { settleRequirements } from "../../payload/core/lib/plugins/requires.mjs";
import { manifestOf } from "../helpers/plugin-fixture.mjs";
import { onWindows } from "../helpers/platform.mjs";
import {
  makeRequirementWorld,
  plugin,
  scriptedUi,
  setting,
} from "../helpers/requirement-world.mjs";

const transport = setting("transport", "choice", {
  choices: ["webhook", "ntfy"],
  default: "ntfy",
  labels: { ntfy: "free app" },
});
const when = { config: "transport", is: "ntfy" };
const server = setting("server", "url", { default: "https://ntfy.sh", when });
const topic = setting("topic", "slug", { generate: true, max: 64, when });
const TOPIC = /^mca-[a-hj-km-np-z2-9]{20}$/;

const parsed = (requirement) =>
  parseManifest(
    JSON.stringify(manifestOf("example", { requires: [requirement] })),
  );

describe("new setting fields in the plugin format", () => {
  const choice = (extra) =>
    setting("mode", "choice", { choices: ["one", "two"], ...extra });
  const GOOD = [
    ["a default choice", choice({ default: "two" })],
    ["labels", choice({ labels: { one: "First" } })],
    ["a default address", server],
    ["a random value", setting("topic", "text", { generate: true })],
  ];
  for (const [name, requirement] of GOOD) {
    test(`takes ${name}`, () => {
      assert.equal(parsed({ ...requirement, when: undefined }).ok, true);
    });
  }

  const BAD = [
    ["a default outside the choices", choice({ default: "x" }), "default"],
    ["labels for another type", setting("a", "slug", { labels: {} }), "labels"],
    ["a label for no choice", choice({ labels: { x: "X" } }), "labels.x"],
    ["a long label", choice({ labels: { one: "a".repeat(81) } }), "labels.one"],
    ["a random address", setting("a", "url", { generate: true }), "generate"],
    [
      "a random value with a default",
      setting("a", "slug", { generate: true, default: "x" }),
      "generate",
    ],
    [
      "a random value with little room",
      setting("a", "slug", { generate: true, max: 16 }),
      "generate",
    ],
    [
      "generate set to false",
      setting("a", "slug", { generate: false }),
      "generate",
    ],
  ];
  for (const [name, requirement, key] of BAD) {
    test(`refuses ${name}`, () => {
      const result = parsed(requirement);
      assert.equal(result.ok, false);
      assert.equal(result.key, `requires[0].${key}`);
    });
  }
});

describe("settings with a usual value", () => {
  let world;

  beforeEach(() => {
    world = makeRequirementWorld();
  });

  afterEach(() => world.cleanup());

  const settle = (ui, extra) =>
    settleRequirements(
      [plugin([transport, server, topic], extra)],
      world.context({ ui }),
    );

  test("asks only the choice, usual first, and shows the rest", async () => {
    const ui = scriptedUi(["", ""]);
    const result = await settle(ui);
    const [{ values }] = result.ready;
    assert.equal(values.server, "https://ntfy.sh");
    assert.match(values.topic, TOPIC);
    assert.deepEqual(ui.asked, [
      "example: Which transport?",
      "example: use these settings?",
    ]);
    assert.deepEqual(
      ui.shown[0].rows.map((row) => [row.value, row.detail]),
      [
        ["ntfy", "free app (usual choice)"],
        ["webhook", ""],
      ],
    );
    assert.ok(ui.said.includes(`  topic  ${values.topic}`));
    assert.deepEqual(ui.stored.example, values);
  });

  test("two random values differ", async () => {
    const topics = [];
    for (const round of [1, 2]) {
      const result = await settle(scriptedUi([]));
      topics[round] = result.ready[0].values.topic;
    }
    assert.notEqual(topics[1], topics[2]);
  });

  test("Change asks each one with the value in view", async () => {
    const ui = scriptedUi(["", "change", "https://ntfy.example.com", ""]);
    const result = await settle(ui);
    const [{ values }] = result.ready;
    assert.equal(values.server, "https://ntfy.example.com");
    assert.match(values.topic, TOPIC);
    assert.equal(ui.asked[2], "example: Which server? [https://ntfy.sh]");
    assert.equal(ui.asked[3], `example: Which topic? [${values.topic}]`);
  });

  test("after a stop, the same answers are marked again", async () => {
    const first = scriptedUi(["webhook"]);
    const hook = setting("hook", "url", {
      when: { config: "transport", is: "webhook" },
    });
    const requires = [transport, hook, topic];
    const run = (ui) =>
      settleRequirements([plugin(requires)], world.context({ ui }));
    first.ask = async () => "https://hooks.example.com/a";
    await run(first);
    const again = scriptedUi([]);
    Object.assign(again.stored, first.stored);
    const result = await run(again);
    assert.equal(again.shown[0].current, "webhook");
    assert.deepEqual(result.ready[0].values, {
      transport: "webhook",
      hook: "https://hooks.example.com/a",
    });
  });

  test("a kept random value is offered again, not replaced", async () => {
    const first = scriptedUi(["", "x"]);
    assert.equal((await settle(first)).outcome, "cancelled");
    const again = scriptedUi(["", ""]);
    Object.assign(again.stored, first.stored);
    const result = await settle(again);
    assert.equal(result.ready[0].values.topic, first.stored.example.topic);
  });

  test("a stored value is used without asking", async () => {
    const values = {
      transport: "ntfy",
      server: "https://a.example",
      topic: "t",
    };
    const ui = scriptedUi([]);
    const result = await settle(ui, { values });
    assert.deepEqual(result.ready[0].values, values);
    assert.deepEqual(ui.asked, []);
  });

  test("without a person nothing is filled in", async () => {
    const result = await settle(null);
    assert.equal(result.outcome, "refused");
    assert.deepEqual(
      result.refused[0].unmet.map((item) => item.label),
      ["setting transport"],
    );
  });
});

describe("kept answers", () => {
  const DAY = 24 * 60 * 60 * 1000;
  let world;
  let options;

  beforeEach(() => {
    world = makeRequirementWorld();
    options = { homedir: world.box.path("home"), workspace: world.workspace };
  });

  afterEach(() => world.cleanup());

  const path = (name = "example") =>
    pluginConfigPath(`${name}.answers`, options);

  test("add up, in a file only the owner reads", () => {
    keepAnswers("example", { transport: "ntfy" }, options, 0);
    keepAnswers("example", { topic: "abc" }, options, DAY);
    assert.deepEqual(readKeptAnswers("example", options, DAY), {
      transport: "ntfy",
      topic: "abc",
    });
    if (!onWindows) assert.equal(statSync(path()).mode & 0o777, 0o600);
    assert.equal(existsSync(pluginConfigPath("example", options)), false);
  });

  test("are gone after 7 days, other plugins' too", () => {
    keepAnswers("example", { topic: "abc" }, options, 0);
    keepAnswers("other", { topic: "def" }, options, 0);
    assert.deepEqual(readKeptAnswers("example", options, 7 * DAY), {});
    assert.equal(existsSync(path()), false);
    assert.equal(existsSync(path("other")), false);
  });

  test("are removed on request", () => {
    keepAnswers("example", { topic: "abc" }, options, 0);
    forgetAnswers("example", options);
    assert.equal(existsSync(path()), false);
  });

  test("a folder that cannot be used is left alone", () => {
    const shared = { ...options, workspace: options.homedir };
    keepAnswers("example", { topic: "abc" }, shared, 0);
    assert.deepEqual(readKeptAnswers("example", shared, 0), {});
    assert.equal(existsSync(path()), false);
  });

  test("hold nothing but the time and the answers", () => {
    keepAnswers("example", { topic: "abc" }, options, 5);
    assert.deepEqual(JSON.parse(readFileSync(path(), "utf8")), {
      at: 5,
      values: { topic: "abc" },
    });
  });
});
