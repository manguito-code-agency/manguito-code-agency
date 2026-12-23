import { afterEach, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { SIGNED_IN, fakeSpawn } from "../helpers/fake-spawn.mjs";
import { ESC } from "../helpers/fake-terminal.mjs";
import { posixOnly } from "../helpers/platform.mjs";
import {
  ORG,
  makePluginWorld,
  manifestOf,
} from "../helpers/plugin-fixture.mjs";
import { auth, setting, tool } from "../helpers/requirement-world.mjs";
import { DOWN, ENTER, screenTerminal } from "../helpers/screen-terminal.mjs";

const INIT = ["init", "--yes", "--no-third-party", "--statusline", "off"];
const HAS_GH = { tool: "gh" };
const LEFT = "Plugins left as they were.";
const INSTALL_PLAN = /Apply this plan/;

let world;

const repoOf = (name) => `${ORG}/mca-plugin-${name}`;

function publish(name, extra = {}, fullName = repoOf(name)) {
  world.publish(fullName, {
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
}

const run = (argv, extra = {}) =>
  world.cli(argv, { fetch: world.listing, ...extra });

async function ok(argv, extra) {
  const result = await run(argv, extra);
  assert.equal(result.code, 0, `${result.err}\n${result.out}`);
  return result;
}

const installed = () =>
  world
    .plugins()
    .map((item) => item.name)
    .sort();
const declined = () => world.json(".agents/kit.json").plugins?.declined ?? [];

const screen = (options) =>
  screenTerminal({
    reply: (question) => (INSTALL_PLAN.test(question) ? "y" : undefined),
    ...options,
  });

function spyFetch() {
  const urls = [];
  const fetch = (url) => {
    urls.push(url);
    return world.listing(url);
  };
  return { urls, fetch };
}

function trio() {
  publish("alpha", { recommend: HAS_GH });
  publish("beta");
  publish("gamma", {
    recommend: HAS_GH,
    requires: [setting("topic", "slug")],
  });
  publish("delta", { recommend: HAS_GH }, "acme/mca-plugin-delta");
}

describe("plugin list", posixOnly("tools"), () => {
  beforeEach(async () => {
    world = makePluginWorld();
    await world.init();
    const { extra } = screenTerminal({ keys: [" ", ENTER] });
    const fetch = () => Promise.reject(new Error("offline"));
    await ok(["update"], { ...extra, fetch });
  });

  afterEach(() => world.dispose());

  describe("without a screen", () => {
    beforeEach(trio);

    for (const argv of [INIT, ["update", "--yes"]]) {
      test(`${argv[0]} --yes installs the recommended ones only`, async () => {
        const result = await ok(argv);
        assert.deepEqual(installed(), ["alpha"]);
        assert.deepEqual(declined(), []);
        assert.match(result.out, /Installed alpha 0\.1\.0\./);
        assert.match(
          result.out,
          /Left out gamma: missing setting topic; run mca update --plugins gamma --plugin-config gamma\.topic=<value>/,
        );
        assert.doesNotMatch(result.out, /Install beta/);
      });

      test(`${argv[0]} --yes takes a setting from --plugin-config`, async () => {
        await ok([...argv, "--plugin-config", "gamma.topic=alerts"]);
        assert.deepEqual(installed(), ["alpha", "gamma"]);
      });
    }

    const QUIET = [
      ["--no-plugins", ["update", "--yes", "--no-plugins"], {}],
      ["no terminal", ["update"], { interactive: false }],
      ["init --no-plugins", [...INIT, "--no-plugins"], {}],
    ];
    for (const [name, argv, extra] of QUIET) {
      test(`${name} never searches`, async () => {
        const spy = spyFetch();
        await ok(argv, { fetch: spy.fetch, ...extra });
        assert.deepEqual(spy.urls, []);
        assert.deepEqual(installed(), []);
      });
    }

    test("--plugins installs exactly those names and no other", async () => {
      await ok(["update", "--plugins", "beta"], { interactive: false });
      assert.deepEqual(installed(), ["beta"]);
    });

    test("one unmet --plugins name does not stop the others", async () => {
      const result = await run(["update", "--plugins", "gamma,beta"], {
        interactive: false,
      });
      assert.equal(result.code, 1);
      assert.match(result.out, /Plugins installed: beta/);
      assert.match(result.out, /gamma\.topic=<value>/);
      assert.deepEqual(installed(), ["beta"]);
    });

    const OUTSIDE = [
      ["alone", [], 1, []],
      ["with --trust-plugin", ["--trust-plugin", "--yes"], 0, ["delta"]],
    ];
    for (const [name, flags, code, want] of OUTSIDE) {
      test(`an outside name ${name}`, async () => {
        const result = await run(
          ["update", "--plugins", "acme/mca-plugin-delta", ...flags],
          { interactive: flags.length > 0 },
        );
        assert.equal(result.code, code, result.out);
        assert.deepEqual(installed(), want);
      });
    }

    test("--plugins with --no-plugins is a usage error", async () => {
      const result = await run(["update", "--plugins", "a", "--no-plugins"]);
      assert.equal(result.code, 2);
    });
  });

  const answers = (status, headers) => async () =>
    new globalThis.Response("", { status, headers });
  const UNAVAILABLE = [
    [
      "no network",
      () => Promise.reject(new Error("ENOTFOUND")),
      /Plugin list unavailable \(GitHub could not be reached\); later: mca plugins/,
    ],
    [
      "a rate limit",
      answers(403, { "x-ratelimit-remaining": "0" }),
      /Plugin list unavailable \(GitHub's request limit is used up\)/,
    ],
    [
      "a missing organization",
      answers(404),
      /Plugin list unavailable \(no GitHub organization named/,
    ],
    [
      "an empty organization",
      async () => globalThis.Response.json([]),
      /No plugins in manguito-code-agency yet; later: mca plugins/,
    ],
  ];
  for (const [name, fetch, line] of UNAVAILABLE) {
    for (const argv of [INIT, ["update", "--yes"]]) {
      test(`${argv[0]} carries on with ${name}`, async () => {
        const result = await ok(argv, { fetch });
        assert.equal(result.out.match(/later: mca plugins/g).length, 1);
        assert.match(result.out, line);
      });
    }
  }

  describe("on the screen", () => {
    beforeEach(trio);

    const UNTICK_ALPHA = [" ", ENTER];

    test("rows carry licence, risks and needs, pre-ticked by recommend", async () => {
      const term = screen({ keys: ["q"] });
      const spawn = fakeSpawn(SIGNED_IN);
      const result = await ok(["update"], { ...term.extra, spawn });
      const [rows] = term.screens;
      assert.match(rows, /\[x\] alpha/);
      assert.match(rows, /\[ \] beta/);
      assert.match(rows, /\[x\] gamma/);
      assert.match(rows, /license MIT {2}adds servers/);
      assert.match(rows, /needs: setting topic/);
      assert.equal(spawn.calls.length, 0);
      assert.ok(result.out.includes(LEFT));
      assert.deepEqual([installed(), declined()], [[], []]);
    });

    test("a plugin for other systems is shown but cannot be ticked", async () => {
      const here = { darwin: "macos", linux: "linux", win32: "windows" };
      publish("delta", {
        systems: Object.values(here).filter(
          (name) => name !== here[process.platform],
        ),
        recommend: HAS_GH,
      });
      const term = screen({ keys: ["q"] });
      await ok(["update"], term.extra);
      const [rows] = term.screens;
      assert.match(rows, /\[-\] delta\n.*not for this OS/);
      const quiet = await ok(["init", "--yes", "--no-third-party"]);
      assert.doesNotMatch(quiet.out, /delta/);
      assert.ok(!installed().includes("delta"));
    });

    for (const argv of [["update"], ["init", "--no-third-party"]]) {
      test(`${argv[0]}: one summary, then each plugin asks`, async () => {
        const term = screen({
          reply: (question) => {
            if (INSTALL_PLAN.test(question)) return "y";
            return question.startsWith("gamma:") ? "alerts" : "";
          },
        });
        const result = await ok(argv, term.extra);
        assert.deepEqual(installed(), ["alpha", "gamma"]);
        assert.deepEqual(declined(), ["beta"]);
        assert.match(result.out, /To add:/);
        assert.match(
          result.out,
          /gamma \(license MIT; adds servers; needs setting topic\)/,
        );
        assert.match(result.out, /Not wanted: beta/);
        const asked = term.questions.filter((q) =>
          /^(Apply\?|Install)/.test(q),
        );
        assert.deepEqual(asked, [
          "Apply? [Y/n]",
          "Install alpha? [Y/n]",
          "Install gamma? [Y/n]",
        ]);
      });
    }

    const NOTHING = [
      ["q", { keys: ["q"] }],
      ["Esc", { keys: [ESC] }],
      ["no at the summary", { replies: ["n"] }],
    ];
    for (const [name, options] of NOTHING) {
      test(`${name} records and installs nothing`, async () => {
        const before = world.read(".agents/kit.json");
        const term = screenTerminal(options);
        const result = await ok(["update"], term.extra);
        assert.ok(result.out.includes(LEFT));
        assert.equal(world.read(".agents/kit.json"), before);
        assert.deepEqual(installed(), []);
      });
    }

    test("a declined one is not pre-ticked, and ticking it clears it", async () => {
      const untick = () =>
        screenTerminal({
          keys: UNTICK_ALPHA,
          reply: (question) =>
            question.startsWith("gamma:") ? "alerts" : undefined,
        }).extra;
      await ok(["update"], untick());
      assert.ok(declined().includes("alpha"));
      const again = screenTerminal({ keys: ["q"] });
      await ok(["update"], again.extra);
      assert.match(again.screens[0], /\[ \] alpha/);
      await ok(["update"], untick());
      assert.ok(installed().includes("alpha"));
      assert.ok(!declined().includes("alpha"));
    });

    test("a list that changes nothing asks nothing the next time", async () => {
      const { extra } = screenTerminal({ keys: ["n", ENTER] });
      await ok(["update"], extra);
      assert.deepEqual(declined(), ["alpha", "beta", "gamma"]);
      const again = screenTerminal();
      await ok(["update"], again.extra);
      assert.match(again.screens[0], /0 of 3 ticked/);
      assert.deepEqual(again.questions, []);
    });

    const LEFT_OUT = [
      [
        "a no at its consent",
        /^Install alpha/,
        "n",
        "alerts",
        /alpha: you said no/,
      ],
      ["skip", /^\[r\]e-check/, "s", "a b", /gamma: you skipped what it needs/],
    ];
    for (const [name, at, reply, topic, line] of LEFT_OUT) {
      test(`${name} leaves that one out and installs the rest`, async () => {
        const term = screenTerminal({
          reply: (question) => {
            if (at.test(question)) return reply;
            return question.startsWith("gamma:") ? topic : "";
          },
        });
        const result = await ok(["update"], term.extra);
        assert.match(result.out, line);
        assert.equal(installed().length, 1);
      });
    }

    test("the i key shows the consent screen before anything", async () => {
      const term = screenTerminal({ keys: ["i"] });
      const result = await ok(["update"], term.extra);
      assert.match(result.out, /Plugin alpha 0\.1\.0/);
      assert.match(result.out, /connector alpha-http connects to/);
    });

    test("without single keys the numbered list is used", async () => {
      const term = screenTerminal({
        raw: false,
        reply: (question) => {
          if (question.startsWith("Numbers")) return "";
          return question.startsWith("gamma:") ? "alerts" : "";
        },
      });
      await ok(["update"], term.extra);
      assert.ok(installed().includes("alpha"));
    });

    test("a plugin for a newer kit cannot be ticked", async () => {
      publish("omega", { minKit: "99.0.0", recommend: HAS_GH });
      const term = screenTerminal({ keys: ["a", "q"] });
      await ok(["plugins"], term.extra);
      assert.match(term.screens[0], /\[-\] omega/);
      assert.match(term.screens[0], /needs kit 99\.0\.0/);
    });
  });

  describe("mca plugins", () => {
    beforeEach(trio);

    test("ticks add, unticking removes and records it", async () => {
      const add = screenTerminal({ keys: [" ", ENTER] });
      const first = await ok(["plugins"], add.extra);
      assert.match(add.screens[0], /\[ \] alpha/);
      assert.match(first.out, /Installed alpha/);
      assert.deepEqual([installed(), declined()], [["alpha"], []]);
      const drop = screenTerminal({ keys: [" ", ENTER] });
      const second = await ok(["plugins"], drop.extra);
      assert.match(drop.screens[0], /\[x\] alpha/);
      assert.match(drop.screens[0], /installed/);
      assert.match(
        second.out,
        /To remove:\n {2}alpha \(license MIT; adds servers\)/,
      );
      assert.match(second.out, /Removed alpha\./);
      assert.deepEqual([installed(), declined()], [[], ["alpha"]]);
    });

    test("leaving it all as it is asks nothing", async () => {
      const term = screenTerminal();
      await ok(["plugins"], term.extra);
      assert.deepEqual(term.questions, []);
      assert.deepEqual(declined(), []);
    });

    test("installed plugins stay removable without a network", async () => {
      await ok(["update", "--plugins", "beta"], { interactive: false });
      const term = screenTerminal({ keys: [" ", ENTER] });
      const fetch = () => Promise.reject(new Error("ENOTFOUND"));
      await ok(["plugins"], { ...term.extra, fetch });
      assert.deepEqual(installed(), []);
    });

    test("needs a terminal", async () => {
      const result = await run(["plugins"], { interactive: false });
      assert.equal(result.code, 1);
      assert.match(result.err, /mca plugins needs a terminal/);
    });

    const REMOVED = [
      ["alpha", ["alpha"]],
      ["beta", []],
    ];
    for (const [name, want] of REMOVED) {
      test(`plugin remove ${name} records ${want.length} name(s)`, async () => {
        await ok(["update", "--plugins", name], { interactive: false });
        await ok(["plugin", "remove", name]);
        assert.deepEqual(declined(), want);
        await ok(["update", "--yes"]);
        assert.ok(!installed().includes(name));
      });
    }
  });

  test("a failed sign-in leaves only that plugin out under --yes", async () => {
    publish("alpha", { recommend: HAS_GH });
    publish("gated", {
      recommend: HAS_GH,
      requires: [tool(), auth({ help: { any: { command: "gh auth login" } } })],
    });
    const spawn = fakeSpawn({ ...SIGNED_IN, "gh auth status": { code: 1 } });
    const result = await ok(["update", "--yes"], { spawn });
    assert.match(result.out, /says, run: gh auth login/);
    assert.match(result.out, /Left out gated: its needs are not met/);
    assert.deepEqual(installed(), ["alpha"]);
  });

  test("the second row is the one ticked", async () => {
    publish("alpha");
    publish("beta");
    const term = screenTerminal({ keys: [DOWN, " ", ENTER] });
    await ok(["plugins"], term.extra);
    assert.deepEqual(installed(), ["beta"]);
  });
});

describe("a plugin that clashes with your own server", () => {
  const SETTINGS = '{ "mcpServers": { "linear": { "command": "x" } } }\n';
  const ownFile = () =>
    join(world.home, ".gemini", "config", "mcp_config.json");
  const trackerParts = {
    harnesses: ["claude", "antigravity"],
    recommend: HAS_GH,
    requires: [
      setting("adapter", "choice", { choices: ["github", "linear-mcp"] }),
    ],
    contributes: {
      connectors: [
        {
          name: "linear",
          type: "http",
          url: "https://mcp.example.com/mcp",
          when: { config: "adapter", is: "linear-mcp" },
        },
      ],
    },
  };
  const WITH = (adapter) => ["--plugin-config", `tracker.adapter=${adapter}`];
  const COMMANDS = [
    ["init", [...INIT]],
    ["update", ["update", "--yes"]],
  ];

  beforeEach(async () => {
    world = makePluginWorld();
    publish("tracker", trackerParts);
    publish("beta", { recommend: HAS_GH });
    await ok([...INIT, "--no-plugins"]);
    mkdirSync(dirname(ownFile()), { recursive: true });
    writeFileSync(ownFile(), SETTINGS);
  });
  afterEach(() => world.dispose());

  test("switching to the clashing adapter later is refused", async () => {
    await ok([...INIT, "--plugins", "tracker", ...WITH("github")]);
    const result = await run([
      "plugin",
      "update",
      "tracker",
      "--yes",
      ...WITH("linear-mcp"),
    ]);
    assert.equal(result.code, 1, result.out);
    assert.match(
      result.err,
      /tracker: connector linear is also a server of your own Antigravity settings .*adapter=github.* \[PLUGIN_REFUSED\]/,
    );
    assert.equal(world.plugins()[0].choices.adapter, "github");
    assert.match(result.out, /Updated 0 plugin\(s\)\./);
  });

  for (const [command, argv] of COMMANDS) {
    test(`${command} --plugins installs the rest and names the way out`, async () => {
      const result = await run([
        ...argv,
        "--plugins",
        "tracker,beta",
        ...WITH("linear-mcp"),
      ]);
      assert.equal(result.code, 1, result.out);
      assert.deepEqual(installed(), ["beta"]);
      assert.match(result.out, /Plugins installed: beta/);
      assert.match(
        result.out,
        /Left out tracker: connector linear is also a server of your own Antigravity settings \(~[\\/]\.gemini[\\/]config[\\/]mcp_config\.json\); fix: add --plugin-config tracker\.adapter=github, or remove your own "linear" entry from that file \(the kit never edits it\)/,
      );
      assert.equal(readFileSync(ownFile(), "utf8"), SETTINGS);
    });

    test(`${command} installs the other adapter beside your own server`, async () => {
      await ok([...argv, "--plugins", "tracker", ...WITH("github")]);
      assert.deepEqual(installed(), ["tracker"]);
      const doctor = await run(["doctor"]);
      assert.doesNotMatch(doctor.out, /also a server/);
    });

    test(`${command} leaves a recommended one out without failing`, async () => {
      const result = await ok([...argv, ...WITH("linear-mcp")]);
      assert.deepEqual(installed(), ["beta"]);
      assert.match(result.out, /Left out tracker: connector linear/);
    });
  }
});
