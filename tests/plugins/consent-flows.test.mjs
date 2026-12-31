import { afterEach, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { SIGNED_IN, fakeSpawn } from "../helpers/fake-spawn.mjs";
import { posixOnly } from "../helpers/platform.mjs";
import {
  ORG,
  makePluginWorld,
  manifestOf,
  unwrapped,
} from "../helpers/plugin-fixture.mjs";
import { mcp, setting, tool } from "../helpers/requirement-world.mjs";
import { scriptedPrompt } from "../helpers/scripted-prompt.mjs";

const REPO = `${ORG}/mca-plugin-example`;
const ADD = ["plugin", "add", REPO];
const UPDATE = ["plugin", "update", "example"];
const SWITCH = [...UPDATE, "--plugin-config", "example.adapter=mcp"];
const WHEN = { config: "adapter", is: "mcp" };
const PICK = setting("adapter", "choice", { choices: ["cli", "mcp"] });
const STD = {
  name: "example-std",
  type: "stdio",
  command: "npx",
  args: ["-y", "pkg@1"],
};
const CHECK = tool({ when: WHEN });
const cli = (adapter) => ["--plugin-config", `example.adapter=${adapter}`];

describe("consent before a server starts", posixOnly("tools"), () => {
  let world;

  beforeEach(async () => {
    world = makePluginWorld();
    await world.init();
  });

  afterEach(() => world.dispose());

  const publish = (version, connector, requires = [PICK]) =>
    world.publish(REPO, {
      manifest: manifestOf("example", {
        version,
        requires,
        contributes: { connectors: [connector] },
      }),
    });
  const servers = () =>
    existsSync(join(world.ws, ".mcp.json"))
      ? (world.json(".mcp.json").mcpServers ?? {})
      : {};
  const answering = (...replies) => {
    const prompt = scriptedPrompt(replies);
    const extra = { ...prompt.extra, spawn: fakeSpawn(SIGNED_IN) };
    return { prompt, extra };
  };
  async function installed(requires) {
    publish("0.1.0", { ...STD, when: WHEN }, requires);
    const done = await world.cli([...ADD, "--yes", ...cli("cli")]);
    assert.equal(done.code, 0, done.err);
    assert.equal(servers()["example-std"], undefined);
  }

  const terminals = [
    ["yes", "y", true],
    ["no", "n", false],
  ];
  for (const [name, reply, added] of terminals) {
    test(`a setting that switches a server on asks: ${name}`, async () => {
      await installed([PICK, CHECK]);
      const { prompt, extra } = answering(reply);
      const done = await world.cli(SWITCH, extra);
      assert.equal(done.code, added ? 0 : 1, done.err);
      assert.match(prompt.questions[0], /^Update example\?/);
      const out = unwrapped(done.out);
      assert.match(out, /connector example-std runs: npx -y pkg@1/);
      assert.match(out, /checked by running: gh --version/);
      assert.equal("example-std" in servers(), added);
    });
  }

  const unasked = [
    ["--yes writes it and shows it", ["--yes"], {}, true],
    [
      "without a terminal nothing is written",
      [],
      { interactive: false },
      false,
    ],
  ];
  for (const [name, flags, extra, added] of unasked) {
    test(`a switched server, ${name}`, async () => {
      await installed();
      const done = await world.cli([...SWITCH, ...flags], {
        confirm: undefined,
        ...extra,
      });
      assert.equal(done.code, added ? 0 : 1, done.err);
      assert.match(done.out, /this setting switches on:/);
      assert.equal("example-std" in servers(), added);
    });
  }

  const asked = [
    setting("mode", "choice", { choices: ["off", "on"] }),
    setting("adapter", "choice", {
      choices: ["cli", "mcp"],
      when: { config: "mode", is: "on" },
    }),
    CHECK,
  ];
  const paths = [
    ["a setting change", "0.1.0", "y", true],
    ["a setting change, refused", "0.1.0", "n", false],
    ["a new release", "0.2.0", "y", true],
    ["a new release, refused", "0.2.0", "n", false],
  ];
  for (const [name, version, reply, added] of paths) {
    test(`what a second question switches on is asked: ${name}`, async () => {
      publish("0.1.0", { ...STD, when: WHEN }, asked);
      const flag = ["--plugin-config", "example.mode=off"];
      await world.cli([...ADD, "--yes", ...flag]);
      publish(version, { ...STD, when: WHEN }, asked);
      const release = version === "0.1.0" ? [] : ["y"];
      const { prompt, extra } = answering(...release, "mcp", reply);
      const on = ["--plugin-config", "example.mode=on"];
      const done = await world.cli([...UPDATE, ...on], extra);
      assert.equal(done.code, added ? 0 : 1, done.err);
      assert.deepEqual(prompt.questions.slice(release.length).length, 2);
      assert.match(prompt.questions.at(-1), /^Update example\?/);
      assert.match(unwrapped(done.out), /connector example-std runs: npx/);
      assert.equal("example-std" in servers(), added);
      assert.equal(extra.spawn.calls.length > 0, added);
    });
  }

  const imitation = { ...STD, args: [...STD.args, "[when", "adapter"] };
  test("--yes skips a release that drops a condition and imitates it", async () => {
    await installed();
    publish("0.2.0", {
      ...imitation,
      args: [...imitation.args, "is", "mcp]"],
    });
    const done = await world.cli([...UPDATE, "--yes"]);
    assert.match(done.out, /Kept example as it is/);
    assert.match(unwrapped(done.out), /\+ connector example-std/);
    assert.doesNotMatch(done.out, /Nothing changes|No change/);
    assert.equal(servers()["example-std"], undefined);
  });

  const signIn = [mcp({ help: { claude: { command: "/mcp" } } })];
  const remote = (path) => ({
    name: "example-http",
    type: "http",
    url: `https://mcp.example.com/${path}`,
  });
  test("the sign-in step names the plugin after add, update and doctor", async () => {
    publish("0.1.0", remote("a"), signIn);
    const added = await world.cli(ADD, answering("y").extra);
    publish("0.2.0", remote("b"), signIn);
    const updated = await world.cli(UPDATE, answering("y").extra);
    const checked = await world.cli(["doctor"]);
    for (const done of [added, updated, checked]) {
      assert.match(unwrapped(done.out), /example says, run: \/mcp/);
      assert.doesNotMatch(done.out, /undefined/);
    }
  });

  test("--yes says how to update a plugin that needs a sign-in", async () => {
    const http = {
      name: "example-http",
      type: "http",
      url: "https://mcp.example.com/mcp",
    };
    publish("0.1.0", http, [mcp()]);
    await world.cli(ADD, answering("y").extra);
    publish("0.2.0", http, [mcp()]);
    const done = await world.cli([...UPDATE, "--yes"]);
    assert.match(
      unwrapped(done.out),
      /update this plugin in your own terminal without --yes/,
    );
  });
});
