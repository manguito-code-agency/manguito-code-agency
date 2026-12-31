import { afterEach, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseManifest } from "../../payload/core/lib/plugins/manifest.mjs";
import { assertValidLock } from "../../src/installer/lock-guard.mjs";
import { fakeChild } from "../helpers/fake-spawn.mjs";
import { posixOnly } from "../helpers/platform.mjs";
import {
  ORG,
  makePluginWorld,
  manifestOf,
  manifestText,
} from "../helpers/plugin-fixture.mjs";
import { setting } from "../helpers/requirement-world.mjs";
import { screenTerminal } from "../helpers/screen-terminal.mjs";

const repoOf = (name) => `${ORG}/mca-plugin-${name}`;
const SCRIPTS = {
  "bin/send.mjs": "export {};\n",
  "bin/setup.mjs": "export {};\n",
};
const PINGS = {
  provides: { notify: { script: "bin/send.mjs", jobs: ["send"] } },
  contributes: { commands: { setup: "bin/setup.mjs" } },
  afterInstall: "setup",
};
const AGENT = { CLAUDE_CODE_SESSION_ID: "session" };
const TURNS_ON = /Installing it turns on phone pings\./;
const TURNED_ON = /Turned on phone pings\./;
const STAYS_OFF =
  /Phone pings stay off\. To turn them on, run this in your own terminal: mca plugin update pings/;
const STARTING = /Starting the setup of pings; Ctrl-C stops only the setup\./;
const HINT = /Next: node \.agents\/core\/bin\/mca\.mjs plugin pings setup/;
const HELD = /gates\.notify\.command = "say done"\), and switching them on/;

let world;
let setups;
let setupCode;
let asked;

const spawn = (file, args) => {
  setups.push(args.join(" "));
  return fakeChild({ code: setupCode });
};

function publish(name = "pings", extra = PINGS, version = "0.1.0") {
  world.publish(repoOf(name), {
    manifest: manifestOf(name, { version, ...extra }),
    files: SCRIPTS,
  });
}

const run = (argv, { agent, say = () => true, ...extra } = {}) =>
  world.cli(argv, {
    spawn,
    ...(agent && { env: { ...world.env, ...AGENT } }),
    confirm: async (question) => {
      asked.push(question);
      return say(question);
    },
    ...extra,
  });

async function ok(argv, extra) {
  const result = await run(argv, extra);
  assert.equal(result.code, 0, `${result.err}\n${result.out}`);
  return result;
}

const add = (extra, name = "pings") =>
  ok(["plugin", "add", repoOf(name)], extra);
const remove = (name = "pings", extra) => ok(["plugin", "remove", name], extra);
const pings = () => world.json(".agents/kit.json").gates?.notify?.enabled;
const notes = () =>
  Object.fromEntries(
    world.plugins().map((item) => [item.name, item.switches ?? null]),
  );
const reviewed = async () =>
  assert.doesNotMatch(
    (await ok(["plugin", "list"])).out +
      (await ok(["init", "--yes", "--no-third-party", "--no-plugins"])).out,
    /not yet reviewed/,
  );

function editGate(gate) {
  const config = world.json(".agents/kit.json");
  config.gates = {
    ...config.gates,
    notify: { ...config.gates?.notify, ...gate },
  };
  writeFileSync(
    join(world.ws, ".agents", "kit.json"),
    `${JSON.stringify(config, null, 2)}\n`,
  );
}

const accept = (extra) =>
  ok(["init", "--no-third-party", "--statusline", "off"], extra);

describe("installing a plugin finishes the job", posixOnly("tools"), () => {
  beforeEach(async () => {
    world = makePluginWorld();
    setups = [];
    asked = [];
    setupCode = 0;
    await world.init();
  });

  afterEach(() => world.dispose());

  test("one yes turns pings on and starts setup; removal undoes it", async () => {
    publish();
    const added = await add();
    assert.equal(asked.length, 1);
    assert.match(added.out, TURNS_ON);
    assert.match(added.out, TURNED_ON);
    assert.match(added.out, STARTING);
    assert.match(added.out, /command setup starts by itself/);
    assert.equal(setups.length, 1);
    assert.match(setups[0], /plugins\/pings\/bin\/setup\.mjs$/);
    assert.equal(pings(), true);
    assert.deepEqual(notes(), { pings: { notify: "on" } });
    await reviewed();
    const removed = await remove();
    assert.match(removed.out, /Turned phone pings off again\./);
    assert.equal(pings(), false);
    await reviewed();
  });

  for (const [first, then] of [
    ["off", "on"],
    ["on", "off"],
  ]) {
    test(`pings set ${first} then ${then} by hand survive removal`, async () => {
      publish();
      await add();
      await ok(["settings", "notify", first]);
      await ok(["settings", "notify", then]);
      assert.deepEqual(notes(), { pings: null });
      await remove();
      assert.equal(pings(), then === "on");
    });
  }

  const NOT_A_PERSON = [
    ["--yes in a terminal", ["--yes"], {}],
    ["--yes without a terminal", ["--yes"], { interactive: false }],
    ["an agent session", [], { agent: true }],
  ];
  for (const [label, flags, extra] of NOT_A_PERSON) {
    test(`${label} switches nothing on and starts nothing`, async () => {
      publish();
      const done = await ok(
        ["plugin", "add", repoOf("pings"), ...flags],
        extra,
      );
      assert.match(done.out, STAYS_OFF);
      assert.match(done.out, HINT);
      assert.doesNotMatch(done.out, TURNS_ON);
      assert.equal(pings(), false);
      assert.deepEqual(notes(), { pings: null });
      assert.deepEqual(setups, []);
    });
  }

  test("a no at the question runs and writes nothing", async () => {
    publish();
    const done = await run(["plugin", "add", repoOf("pings")], {
      say: () => false,
    });
    assert.equal(done.code, 1);
    assert.equal(pings(), false);
    assert.deepEqual(setups, []);
  });

  test("pings that were on before stay on after removal", async () => {
    publish();
    editGate({ enabled: true });
    await accept();
    const added = await add();
    assert.doesNotMatch(added.out, TURNS_ON);
    assert.doesNotMatch(added.out, TURNED_ON);
    await remove();
    assert.equal(pings(), true);
  });

  for (const [label, prepare] of [
    ["reviewed", () => accept()],
    ["unreviewed", () => {}],
  ]) {
    test(`a set command in a ${label} folder is shown, never switched on`, async () => {
      publish();
      editGate({ command: "say done" });
      await prepare();
      const added = await add();
      assert.match(added.out, HELD);
      assert.equal(added.out.match(/were not switched on/g).length, 1);
      assert.equal(pings(), false);
      assert.deepEqual(notes(), { pings: null });
    });
  }

  test("an unreviewed folder keeps the wish until you accept it", async () => {
    publish();
    editGate({ minSeconds: 5 });
    const added = await add();
    assert.match(added.out, /after you accept this folder's settings/);
    assert.equal(pings(), false);
    assert.deepEqual(notes(), { pings: { notify: "wanted" } });
    assert.deepEqual(setups, []);
    await accept({ agent: true });
    assert.equal(pings(), false);
    const accepted = await accept();
    assert.match(accepted.out, TURNED_ON);
    assert.equal(pings(), true);
    assert.deepEqual(notes(), { pings: { notify: "on" } });
    await reviewed();
  });

  test("a command planted while the wish waits is not switched on", async () => {
    publish();
    editGate({ minSeconds: 5 });
    await add();
    editGate({ command: "say done" });
    const accepted = await accept();
    assert.match(accepted.out, HELD);
    assert.equal(pings(), false);
    assert.deepEqual(notes(), { pings: null });
  });

  test("the note survives an update, and leaves with the provider", async () => {
    publish();
    await add();
    publish("pings", PINGS, "0.2.0");
    await ok(["plugin", "update", "pings"]);
    assert.deepEqual(notes(), { pings: { notify: "on" } });
    assert.equal(setups.length, 1);
    publish("pings", { contributes: PINGS.contributes }, "0.3.0");
    const dropped = await ok(["plugin", "update", "pings"]);
    assert.match(dropped.out, /Turned phone pings off again\./);
    assert.equal(pings(), false);
    assert.deepEqual(notes(), { pings: null });
  });

  test("another ping plugin takes over the note", async () => {
    publish();
    publish("other");
    await add();
    await add({}, "other");
    await remove();
    assert.equal(pings(), true);
    assert.deepEqual(notes(), { other: { notify: "on" } });
    await remove("other");
    assert.equal(pings(), false);
  });

  const OFFERS = [
    ["you", {}, true],
    ["an agent", { agent: true }, false],
  ];
  for (const [who, extra, offered] of OFFERS) {
    test(`plugin update by ${who} ${offered ? "offers" : "does not offer"} pings`, async () => {
      publish();
      await add({ agent: true });
      asked = [];
      await ok(["plugin", "update", "pings"], extra);
      assert.equal(asked.includes("Turn on phone pings?"), offered);
      assert.equal(pings(), offered);
    });
  }

  test("enter on the pings question of an update keeps them off", async () => {
    publish();
    await add({ agent: true });
    const term = screenTerminal({ reply: () => "" });
    await ok(["plugin", "update", "pings"], {
      ...term.extra,
      confirm: undefined,
    });
    assert.ok(term.questions.includes("Turn on phone pings? [y/N]"));
    assert.equal(pings(), false);
  });

  test("a setup that stops leaves the plugin installed", async () => {
    publish();
    setupCode = 130;
    const added = await add();
    assert.match(added.out, /The setup of pings did not finish; pings stays/);
    assert.deepEqual(Object.keys(notes()), ["pings"]);
  });

  test("the tick list path finishes the job too", async () => {
    publish("pings", { ...PINGS, requires: [setting("topic", "slug")] });
    const done = await ok(
      ["update", "--plugins", "pings", "--plugin-config", "pings.topic=alerts"],
      { fetch: world.listing },
    );
    assert.match(done.out, TURNED_ON);
    assert.match(done.out, STARTING);
    assert.equal(pings(), true);
  });
});

describe("the new fields are checked", () => {
  const BAD = [
    ["without the command", { afterInstall: "setup" }],
    ["naming another command", { ...PINGS, afterInstall: "test" }],
  ];
  for (const [label, extra] of BAD) {
    test(`afterInstall ${label} is refused`, () => {
      const parsed = parseManifest(manifestText(manifestOf("pings", extra)));
      assert.equal(parsed.ok, false);
      assert.match(parsed.reason, /afterInstall/);
    });
  }

  for (const switches of [["on"], { notify: "yes" }, { "A B": "on" }]) {
    test(`switches ${JSON.stringify(switches)} fails the lock`, () => {
      const lock = {
        plugins: [{ name: "pings", switches }],
        entries: [],
        thirdParty: [],
      };
      assert.throws(() => assertValidLock(lock), /LOCK_INVALID|kit\.lock/);
    });
  }
});
