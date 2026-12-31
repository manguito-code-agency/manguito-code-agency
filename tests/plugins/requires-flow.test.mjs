import { afterEach, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pluginConfigPath } from "../../payload/core/lib/plugins/config-store.mjs";
import { SIGNED_IN, fakeSpawn } from "../helpers/fake-spawn.mjs";
import { posixOnly } from "../helpers/platform.mjs";
import {
  ORG,
  makePluginWorld,
  manifestOf,
} from "../helpers/plugin-fixture.mjs";
import { auth, mcp, setting, tool } from "../helpers/requirement-world.mjs";
import { scriptedPrompt } from "../helpers/scripted-prompt.mjs";

const repoOf = (name) => `${ORG}/mca-plugin-${name}`;
const ADD = ["plugin", "add", repoOf("example")];
const help = { any: { command: "gh auth login" } };
const basics = [tool(), auth({ help }), setting("topic", "slug")];
const signedOut = { ...SIGNED_IN, "gh auth status": { code: 1 } };
const SERVER = "https://mcp.example.com/mcp";
const connectorsOf = (name, url = SERVER) => [
  { name: `${name}-http`, type: "http", url },
];
const STEP = /run \/mcp in a new session and sign in to example-http/g;

describe("requirements on plugin add and update", posixOnly("tools"), () => {
  let world;

  beforeEach(async () => {
    world = makePluginWorld();
    await world.init();
  });

  afterEach(() => world.dispose());

  const publish = (
    requires,
    { name = "example", version = "0.1.0", url } = {},
  ) =>
    world.publish(repoOf(name), {
      manifest: manifestOf(name, {
        version,
        requires,
        contributes: { connectors: connectorsOf(name, url) },
      }),
    });
  const stored = (name = "example") => {
    const path = pluginConfigPath(name, { homedir: world.home });
    return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : null;
  };
  const lockText = () => world.read(".agents/kit.lock.json");
  const state = () => ({ tree: world.tree(), lock: lockText() });
  const versions = () => world.plugins().map((item) => item.version);
  const guided = (replies, spawn = fakeSpawn(SIGNED_IN)) => {
    const prompt = scriptedPrompt(replies);
    return { prompt, spawn, extra: { ...prompt.extra, spawn } };
  };

  const installFirst = async () => {
    publish(basics);
    const flag = ["--plugin-config", "example.topic=old"];
    const done = await world.cli([...ADD, "--yes", ...flag]);
    assert.equal(done.code, 0, done.err);
    publish(basics, { version: "0.2.0" });
  };
  const refused = [
    ["add", () => publish(basics), ADD, ["alerts", "n"], /^Install example\?/],
    [
      "update",
      installFirst,
      ["plugin", "update", "example"],
      ["n"],
      /^Update example\?/,
    ],
  ];
  for (const [name, arrange, argv, replies, question] of refused) {
    test(`${name}: nothing of the plugin runs before the yes`, async () => {
      await arrange();
      const before = state();
      const { extra, prompt, spawn } = guided(replies);
      await world.cli(argv, extra);
      assert.match(prompt.questions.at(-1), question);
      assert.deepEqual(spawn.calls, []);
      assert.deepEqual(state(), before);
    });
  }

  test("values are asked first and stored when the install lands", async () => {
    publish(basics);
    const { extra, prompt, spawn } = guided(["alerts", "y"]);
    const done = await world.cli(ADD, extra);
    assert.equal(done.code, 0, done.err);
    assert.equal(prompt.questions[0], "example: Which topic?");
    assert.deepEqual(
      spawn.calls.map((call) => call.line),
      ["gh --version", "gh auth status"],
    );
    assert.equal(spawn.calls[0].options.env.PATH, world.bin);
    assert.deepEqual(stored(), { topic: "alerts" });
  });

  const stops = [
    ["skip", "s", /Left out example; nothing was changed/],
    ["cancel", "c", /Stopped; nothing was changed/],
  ];
  for (const [name, reply, message] of stops) {
    test(`${name} leaves the tree and the lock as they were`, async () => {
      publish(basics);
      const before = state();
      const { extra } = guided(["alerts", "y", reply], fakeSpawn(signedOut));
      const done = await world.cli(ADD, extra);
      assert.equal(done.code, 1);
      assert.match(done.err, message);
      assert.match(done.out, /example needs gh sign-in: not signed in/);
      assert.match(done.out, /example says, run: gh auth login/);
      assert.deepEqual(state(), before);
      assert.equal(stored(), null);
    });
  }

  test("a harness sign-in is explained after the install, never asked", async () => {
    publish([mcp()]);
    const { extra, prompt } = guided(["y"]);
    const done = await world.cli(ADD, extra);
    assert.equal(done.code, 0, done.err);
    assert.equal(prompt.questions.length, 1);
    assert.equal(world.plugins().length, 1);
    assert.equal(done.out.match(STEP)?.length, 1);
    assert.ok(done.out.indexOf("Installed example") < done.out.search(STEP));
    assert.doesNotMatch(done.out, /answer r/);
  });

  test("--yes refuses a sign-in without naming an answer", async () => {
    publish([mcp()]);
    const done = await world.cli([...ADD, "--yes"]);
    assert.equal(done.code, 1);
    assert.match(done.out, /in your own terminal without --yes/);
    assert.doesNotMatch(done.out, /answer r/);
    assert.equal(world.plugins().length, 0);
  });

  const servers = [
    ["the same server says nothing", SERVER, 0],
    ["another server says it again", `${SERVER}/v2`, 1],
  ];
  for (const [name, url, times] of servers) {
    test(`an update with ${name}`, async () => {
      publish([mcp()]);
      await world.cli(ADD, guided(["y"]).extra);
      publish([mcp()], { version: "0.2.0", url });
      const done = await world.cli(
        ["plugin", "update", "example"],
        guided(["y"]).extra,
      );
      assert.equal(done.code, 0, done.err);
      assert.deepEqual(versions(), ["0.2.0"]);
      assert.equal(done.out.match(STEP)?.length ?? 0, times);
    });
  }

  test("--yes refuses and lists every missing requirement", async () => {
    publish([...basics, mcp()]);
    const before = state();
    const done = await world.cli([...ADD, "--yes"], {
      spawn: fakeSpawn(signedOut),
    });
    assert.equal(done.code, 1);
    assert.match(done.err, /PLUGIN_UNMET/);
    for (const line of [
      "example needs:",
      "setting topic: has no value",
      "Set it with --plugin-config example.topic=<value>",
      "gh sign-in: not signed in",
      "example says, run: gh auth login",
      "sign-in for connector example-http",
    ]) {
      assert.ok(done.out.includes(line), line);
    }
    assert.deepEqual(state(), before);
  });

  test("--plugin-config is used without asking", async () => {
    publish(basics);
    const { extra, prompt } = guided(["y"]);
    const flag = ["--plugin-config", "example.topic=a-b"];
    const done = await world.cli([...ADD, ...flag], extra);
    assert.equal(done.code, 0, done.err);
    assert.equal(prompt.questions.length, 1);
    assert.deepEqual(stored(), { topic: "a-b" });
  });

  const misuse = [
    ["no key", ADD, "example=x", /takes <plugin>\.<key>=<value>/],
    ["no value part", ADD, "example.topic", /takes <plugin>/],
    ["another plugin", ADD, "other.topic=x", /does not install/],
    ["an unknown key", ADD, "example.nope=x", /has no such setting/],
    ["a prototype key", ADD, "example.__proto__=x", /has no such setting/],
    ["a prototype plugin", ADD, "__proto__.topic=x", /does not install/],
    ["a bad value", ADD, "example.topic=a b", /must be letters/],
    ["on list", ["plugin", "list"], "example.topic=x", /belongs to plugin add/],
  ];
  for (const [name, argv, flag, message] of misuse) {
    test(`--plugin-config with ${name} is a usage error`, async () => {
      publish(basics);
      const before = state();
      const spawn = fakeSpawn(SIGNED_IN);
      const done = await world.cli(
        [...argv, "--yes", "--plugin-config", flag],
        { spawn },
      );
      assert.equal(done.code, 2, done.err);
      assert.match(done.err, message);
      assert.equal(spawn.calls.length, 0);
      assert.deepEqual(state(), before);
    });
  }

  async function installTwo() {
    for (const name of ["example", "other"]) {
      publish([tool(), setting("topic", "slug"), auth()], { name });
      const argv = ["plugin", "add", repoOf(name), "--yes"];
      const flag = ["--plugin-config", `${name}.topic=old`];
      const done = await world.cli([...argv, ...flag]);
      assert.equal(done.code, 0, done.err);
    }
  }

  const release = (name, extra = []) =>
    publish([tool(), setting("topic", "slug"), auth(), ...extra], {
      name,
      version: "0.2.0",
    });

  test("an update keeps stored values and asks only the new ones", async () => {
    await installTwo();
    release("example", [setting("team", "slug")]);
    const { extra, prompt } = guided(["y", "core"]);
    const done = await world.cli(["plugin", "update", "example"], extra);
    assert.equal(done.code, 0, done.err);
    assert.deepEqual(prompt.questions.slice(1), ["example: Which team?"]);
    assert.deepEqual(stored(), { topic: "old", team: "core" });
  });

  const many = [
    ["skip drops one and the other lands", "s", 0, ["0.1.0", "0.2.0"]],
    ["cancel after one passed writes nothing", "c", 1, ["0.1.0", "0.1.0"]],
  ];
  for (const [name, reply, code, expected] of many) {
    test(`updating two plugins: ${name}`, async () => {
      await installTwo();
      release("example", [setting("team", "slug")]);
      release("other");
      const answers = ["", "y", "a b", reply];
      if (reply === "c") answers.splice(2, 2, "core", "c");
      const ok = { code: 0 };
      const codes = reply === "c" ? [ok, { code: 1 }] : [ok];
      const spawn = fakeSpawn({
        ...SIGNED_IN,
        "gh auth status": () => codes.shift() ?? ok,
      });
      const before = state();
      const { extra } = guided(answers, spawn);
      const done = await world.cli(["plugin", "update"], extra);
      assert.equal(done.code, code, done.err);
      assert.deepEqual(versions(), expected);
      if (code === 1) {
        assert.deepEqual(state(), before);
        assert.deepEqual(stored(), { topic: "old" });
      }
    });
  }

  const unattended = [
    ["named, it refuses", ["example"], 1, ["0.1.0", "0.1.0"]],
    ["unnamed, it skips what is unmet", [], 0, ["0.1.0", "0.2.0"]],
  ];
  for (const [name, args, code, expected] of unattended) {
    test(`update --yes: ${name}`, async () => {
      await installTwo();
      release("example");
      release("other");
      const failFirst = args.length === 0 ? [{ code: 1 }] : [];
      const answer = () => failFirst.shift() ?? { code: args.length };
      const done = await world.cli(
        ["plugin", "update", ...args, "--yes", "--trust-plugin"],
        { spawn: fakeSpawn({ ...SIGNED_IN, "gh auth status": answer }) },
      );
      assert.equal(done.code, code, done.err);
      assert.match(done.out, /example needs:/);
      assert.deepEqual(versions(), expected);
    });
  }

  test("remove says the settings stay", async () => {
    await installTwo();
    const done = await world.cli(["plugin", "remove", "example"]);
    assert.equal(done.code, 0, done.err);
    assert.match(done.out, /Your settings for example stay in /);
    assert.ok(done.out.includes(join(world.home, ".config", "mca")));
    assert.deepEqual(stored(), { topic: "old" });
  });
});
