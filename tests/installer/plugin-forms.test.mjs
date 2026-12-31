import { afterEach, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { pluginConfigPath } from "../../payload/core/lib/plugins/config-store.mjs";
import { ESC } from "../helpers/fake-terminal.mjs";
import { onWindows, posixOnly } from "../helpers/platform.mjs";
import {
  ORG,
  makePluginWorld,
  manifestOf,
} from "../helpers/plugin-fixture.mjs";
import { setting } from "../helpers/requirement-world.mjs";
import { ENTER, screenTerminal } from "../helpers/screen-terminal.mjs";

const repoOf = (name) => `${ORG}/mca-plugin-${name}`;

let world;

const publish = (name, extra = {}) =>
  world.publish(repoOf(name), {
    manifest: manifestOf(name, {
      contributes: {
        connectors: [
          {
            name: `${name}-http`,
            type: "http",
            url: "https://mcp.example.com/mcp",
          },
        ],
      },
      ...extra,
    }),
  });

const run = (argv, extra = {}) =>
  world.cli(argv, { fetch: world.listing, ...extra });

async function ok(argv, extra) {
  const result = await run(argv, extra);
  assert.equal(result.code, 0, `${result.err}\n${result.out}`);
  return result;
}

const versions = () =>
  Object.fromEntries(world.plugins().map((item) => [item.name, item.version]));
const installed = () => Object.keys(versions()).sort();
const install = (name) => ok(["plugin", "add", repoOf(name), "--yes"]);
const labelsOf = (screen) =>
  [...screen.matchAll(/\[.\] ([a-z]+)/g)].map((match) => match[1]);

describe("plugin forms without a name", posixOnly("tools"), () => {
  beforeEach(async () => {
    world = makePluginWorld();
    await world.init();
    publish("alpha", { recommend: { tool: "gh" } });
    publish("beta");
    await install("alpha");
  });

  afterEach(() => world.dispose());

  const FORMS = [
    ["bare", ["plugin"], ["alpha", "beta"], /Plugins: tick what you want/],
    ["add", ["plugin", "add"], ["beta"], /Add plugins/],
    ["remove", ["plugin", "remove"], ["alpha"], /untick what to remove/],
  ];
  for (const [name, argv, rows, title] of FORMS) {
    test(`${name} lists the plugins that fit and esc changes nothing`, async () => {
      const before = world.tree();
      const term = screenTerminal({ keys: [ESC] });
      const result = await ok(argv, term.extra);
      assert.deepEqual(labelsOf(term.screens[0]), rows);
      assert.match(term.screens[0], title);
      assert.match(result.out, /Plugins left as they were\./);
      assert.deepEqual(world.tree(), before);
    });
  }

  const SCRIPTED = [
    ["plugin", ["plugin"], {}],
    ["add", ["plugin", "add"], {}],
    ["remove", ["plugin", "remove"], {}],
    ["add --yes", ["plugin", "add", "--yes"], screenTerminal().extra],
  ];
  for (const [name, argv, extra] of SCRIPTED) {
    test(`${name} without a person is the usage and exit 2`, async () => {
      const result = await run(argv, { interactive: false, ...extra });
      assert.equal(result.code, 2);
      assert.match(result.err, /Usage: mca plugin add </);
    });
  }

  const OUTSIDE = [
    ["plugin"],
    ["plugin", "add"],
    ["plugin", "remove"],
    ["plugins"],
  ];
  for (const argv of OUTSIDE) {
    test(`${argv.join(" ")} outside a workspace says so once and exits 1`, async () => {
      const cwd = world.box.mkdir("elsewhere");
      const result = await run(argv, { cwd, ...screenTerminal().extra });
      assert.equal(result.code, 1);
      assert.equal(result.out, "");
      assert.match(result.err, /^mca: [^\n]*\[NOT_A_WORKSPACE\]\n?$/);
    });
  }

  test("add installs what is ticked and records no refusal", async () => {
    const term = screenTerminal({
      keys: [" ", ENTER],
      reply: () => "y",
    });
    await ok(["plugin", "add"], term.extra);
    assert.deepEqual(installed(), ["alpha", "beta"]);
    assert.deepEqual(world.json(".agents/kit.json").plugins?.declined, []);
  });

  test("remove drops what is unticked", async () => {
    const term = screenTerminal({ keys: [" ", ENTER], reply: () => "y" });
    await ok(["plugin", "remove"], term.extra);
    assert.deepEqual(installed(), []);
  });

  const EMPTY = [
    ["remove", ["alpha"], /No plugins installed\./],
    ["add", [], /No plugin left to add\./],
  ];
  for (const [form, removed, line] of EMPTY) {
    test(`${form} with nothing to show says so`, async () => {
      for (const name of removed) await ok(["plugin", "remove", name]);
      if (form === "add") await install("beta");
      const term = screenTerminal();
      const result = await ok(["plugin", form], term.extra);
      assert.match(result.out, line);
      assert.equal(term.screens.length, 0);
    });
  }

  const UPDATES = [
    ["all ticked", [ENTER], { alpha: "0.2.0", beta: "0.1.0" }],
    ["one unticked", [" ", ENTER], { alpha: "0.1.0", beta: "0.1.0" }],
    ["esc", [ESC], { alpha: "0.1.0", beta: "0.1.0" }],
  ];
  for (const [name, keys, want] of UPDATES) {
    test(`update lists only newer releases: ${name}`, async () => {
      await install("beta");
      publish("alpha", { version: "0.2.0" });
      const term = screenTerminal({ keys, reply: () => "y" });
      await ok(["plugin", "update"], term.extra);
      assert.deepEqual(labelsOf(term.screens[0]), ["alpha"]);
      assert.match(term.screens[0], /0\.1\.0 -> 0\.2\.0/);
      assert.deepEqual(versions(), want);
    });
  }

  test("update with nothing newer opens no list", async () => {
    const term = screenTerminal();
    const result = await ok(["plugin", "update"], term.extra);
    assert.equal(term.screens.length, 0);
    assert.match(result.out, /alpha: up to date/);
  });
});

describe("plugin settings on the screen", posixOnly("tools"), () => {
  const ADD = ["plugin", "add", repoOf("ping")];
  const when = { config: "transport", is: "ntfy" };
  const requires = [
    setting("transport", "choice", {
      choices: ["webhook", "ntfy"],
      default: "ntfy",
      labels: { ntfy: "free app, nothing to sign up for" },
    }),
    setting("topic", "slug", { generate: true, when }),
  ];

  beforeEach(async () => {
    world = makePluginWorld();
    await world.init();
    publish("ping", { requires });
  });

  afterEach(() => world.dispose());

  const file = (name) => pluginConfigPath(name, { homedir: world.home });
  const json = (name) => JSON.parse(readFileSync(file(name), "utf8"));
  const term = (lists) => screenTerminal({ lists, reply: () => "y" });

  test("enter through the pickers stores the usual choice", async () => {
    const screen = term();
    await ok(ADD, screen.extra);
    const stored = json("ping");
    assert.equal(stored.transport, "ntfy");
    assert.match(stored.topic, /^mca-[a-hj-km-np-z2-9]{20}$/);
    assert.match(screen.screens[0], /● ntfy +free app/);
    assert.equal(existsSync(file("ping.answers")), false);
  });

  test("a stop keeps the answers and a second run uses them", async () => {
    const first = await run(ADD, term([[ENTER], [ESC]]).extra);
    assert.equal(first.code, 1);
    assert.match(first.err, /Nothing was changed/);
    const { values } = json("ping.answers");
    if (!onWindows) {
      assert.equal(statSync(file("ping.answers")).mode & 0o777, 0o600);
    }
    await ok(ADD, term().extra);
    assert.equal(json("ping").topic, values.topic);
  });
});
