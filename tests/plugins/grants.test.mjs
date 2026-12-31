import { afterEach, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseManifest } from "../../payload/core/lib/plugins/manifest.mjs";
import { posixOnly } from "../helpers/platform.mjs";
import {
  ORG,
  makePluginWorld,
  manifestOf,
  roleText,
  unwrapped,
} from "../helpers/plugin-fixture.mjs";

const SETTINGS = ".claude/settings.json";
const EXPLORER = ".claude/agents/explorer.md";
const ANTIGRAVITY_EXPLORER = ".agents/agents/explorer/agent.md";
const DENIED = "mcp__sym__edit_code";
const GRANTED = "mcp__sym__find_symbol";
const ANTIGRAVITY_MCP = ".agents/mcp_config.json";
const OWN_DENY = "Read(./private/**)";

const connector = (extra = {}) => ({
  name: "sym",
  type: "stdio",
  command: "uvx",
  args: ["sym@1.0.0"],
  ...extra,
});

const manifest = ({
  version = "0.1.0",
  harnesses = ["claude", "antigravity"],
  contributes,
  requires,
} = {}) =>
  manifestOf("sym", {
    version,
    harnesses,
    requires,
    contributes: contributes ?? {
      connectors: [connector({ deny: ["edit_code"] })],
      roleUses: { explorer: { connectors: { sym: ["find_symbol"] } } },
    },
  });

const ADD = ["plugin", "add", `${ORG}/mca-plugin-sym`, "--yes"];

const release = (world, options, files = {}) =>
  world.publish(`${ORG}/mca-plugin-sym`, {
    manifest: manifest(options),
    files,
  });

function put(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

describe("denied tools and explorer grants", posixOnly("tools"), () => {
  let world;

  beforeEach(async () => {
    world = makePluginWorld();
    await world.init();
    const settings = world.json(SETTINGS);
    settings.permissions = { deny: [OWN_DENY] };
    put(join(world.ws, SETTINGS), settings);
  });

  afterEach(() => world.dispose());

  async function install(options, extra = []) {
    release(world, options);
    const done = await world.cli([...ADD, ...extra]);
    assert.equal(done.code, 0, done.err);
    return done;
  }

  const denyList = () => world.json(SETTINGS).permissions.deny;

  test("from install to removal", async () => {
    const explorer = world.read(EXPLORER);
    const settings = world.read(SETTINGS);
    const done = await install();
    assert.match(
      unwrapped(done.out),
      /connector sym: your agent app is told to refuse these tools: edit_code\n/,
    );
    assert.match(
      unwrapped(done.out),
      /the kit's read-only explorer, which planner starts, may also use connector sym: find_symbol/,
    );
    assert.deepEqual(denyList(), [OWN_DENY, DENIED]);
    assert.ok(world.read(EXPLORER).includes(GRANTED));
    assert.ok(!world.read(ANTIGRAVITY_EXPLORER).includes("find_symbol"));
    const removed = await world.cli(["plugin", "remove", "sym"]);
    assert.equal(removed.code, 0, removed.err);
    assert.doesNotMatch(removed.out, /permission rule/);
    assert.equal(world.read(SETTINGS), settings);
    assert.equal(world.read(EXPLORER), explorer);
  });

  const server = () => world.json(ANTIGRAVITY_MCP).mcpServers.sym;

  test("Antigravity withholds the denied tools, beside your own", async () => {
    const mine = { command: "mine", disabledTools: ["other"] };
    put(join(world.ws, ANTIGRAVITY_MCP), { mcpServers: { mine } });
    await install();
    assert.deepEqual(server().disabledTools, ["edit_code"]);
    const config = world.json(ANTIGRAVITY_MCP);
    delete config.mcpServers.sym.disabledTools;
    put(join(world.ws, ANTIGRAVITY_MCP), config);
    await world.cli(["connectors", "on", "chrome-devtools"]);
    assert.deepEqual(server().disabledTools, ["edit_code"]);
    await world.cli(["plugin", "remove", "sym"]);
    assert.deepEqual(world.json(ANTIGRAVITY_MCP).mcpServers, { mine });
  });

  const ownServer = () =>
    put(join(world.home, ".claude.json"), {
      mcpServers: { sym: { command: "mine" } },
    });

  test("the explorer is not widened onto your own server", async () => {
    ownServer();
    const done = await install();
    assert.match(done.out, /Note: the kit's read-only explorer is not given/);
    assert.match(
      done.out,
      /Skipped .*explorer is not given tools on connector/,
    );
    assert.ok(!world.read(EXPLORER).includes("find_symbol"));
    assert.deepEqual(denyList(), [OWN_DENY, DENIED]);
  });

  test("a server of yours added later takes the grant away", async () => {
    await install();
    ownServer();
    const done = await world.cli(["connectors", "on", "chrome-devtools"]);
    assert.match(done.out, /explorer is not given tools on connector sym/);
    assert.ok(!world.read(EXPLORER).includes("find_symbol"));
    assert.deepEqual(denyList(), [OWN_DENY, DENIED]);
    rmSync(join(world.home, ".claude.json"));
    await world.cli(["connectors", "off", "chrome-devtools"]);
    assert.ok(world.read(EXPLORER).includes(GRANTED));
  });

  test("removal under unreviewed settings takes deny and grant out", async () => {
    const explorer = world.read(EXPLORER);
    await install();
    const kit = join(world.ws, ".agents/kit.json");
    writeFileSync(kit, `${world.read(".agents/kit.json")}\n`);
    const removed = await world.cli(["plugin", "remove", "sym"]);
    assert.equal(removed.code, 0, removed.err);
    assert.deepEqual(denyList(), [OWN_DENY]);
    assert.equal(world.read(EXPLORER), explorer);
  });

  test("a deny entry taken out by hand comes back", async () => {
    await install();
    const settings = world.json(SETTINGS);
    settings.permissions.deny = [OWN_DENY];
    put(join(world.ws, SETTINGS), settings);
    await world.cli(["connectors", "on", "chrome-devtools"]);
    assert.deepEqual(denyList(), [OWN_DENY, DENIED]);
  });

  test("your own identical entry stays yours", async () => {
    const settings = world.json(SETTINGS);
    settings.permissions.deny = [DENIED];
    put(join(world.ws, SETTINGS), settings);
    await install();
    await world.cli(["plugin", "remove", "sym"]);
    assert.deepEqual(denyList(), [DENIED]);
  });

  test("a plugin that changed on disk keeps its deny and grant", async () => {
    await install();
    writeFileSync(join(world.ws, ".agents/plugins/sym/extra.md"), "x\n");
    await world.cli(["connectors", "on", "chrome-devtools"]);
    assert.ok(denyList().includes(DENIED));
    assert.ok(world.read(EXPLORER).includes(GRANTED));
  });

  test("uninstall takes the deny entry and leaves yours", async () => {
    await install();
    const done = await world.cli(["uninstall", "--yes"]);
    assert.equal(done.code, 0, done.err);
    assert.deepEqual(denyList(), [OWN_DENY]);
  });

  const claudeFile = (value) => (w) => put(join(w.home, ".claude.json"), value);
  const antigravityFile = (w) =>
    put(join(w.home, ".gemini/config/mcp_config.json"), {
      mcpServers: { sym: {} },
    });
  const user = { mcpServers: { sym: { command: "mine" } } };

  const scopes = [
    [
      "a user-level Claude server",
      claudeFile(user),
      ["claude"],
      0,
      /also have a server named sym\. In this workspace the plugin's entry wins/,
      { connectors: [connector()] },
    ],
    [
      "a local-scope server",
      (w) => claudeFile({ projects: { [w.ws]: user } })(w),
      ["claude"],
      1,
      /also a local-scope server/,
    ],
    [
      "a project server",
      (w) => put(join(w.ws, ".mcp.json"), user),
      ["claude"],
      1,
      /already in this workspace's connector files/,
    ],
    [
      "a user-level Antigravity server, for an Antigravity plugin",
      antigravityFile,
      ["claude", "antigravity"],
      1,
      /of your own Antigravity settings/,
    ],
    [
      "a user-level Antigravity server, for a Claude plugin",
      antigravityFile,
      ["claude"],
      0,
      /Installed sym/,
    ],
  ];

  for (const [name, prepare, harnesses, code, message, contributes] of scopes) {
    test(name, async () => {
      prepare(world);
      release(world, { harnesses, contributes });
      const done = await world.cli(ADD);
      assert.equal(done.code, code, done.err);
      assert.match(code === 0 ? done.out : done.err, message);
    });
  }

  const texts = [
    [
      "a rule that imports a file",
      { rules: ["rules/r.md"] },
      { "rules/r.md": "Read @~/notes.md first.\n" },
      /holds an @path import/,
    ],
    [
      "a path rule that imports a file",
      { pathRules: ["path-rules/r.md"] },
      { "path-rules/r.md": '---\npaths: "**/*"\n---\n\n@docs/a.md\n' },
      /holds an @path import/,
    ],
    [
      "a skill that runs a command when it loads",
      { skills: ["skills/s"] },
      { "skills/s/SKILL.md": "---\nname: s\n---\nNow: !`date`\n" },
      /may not run commands when it loads/,
    ],
  ];

  for (const [name, contributes, files, message] of texts) {
    test(`${name} is refused`, async () => {
      release(world, { contributes }, files);
      const done = await world.cli(ADD);
      assert.equal(done.code, 1, done.out);
      assert.match(done.err, message);
    });
  }

  test("an @ name in backticks is not an import", async () => {
    release(
      world,
      { contributes: { rules: ["rules/r.md"] } },
      { "rules/r.md": "Pin `@types/node`, mail someone@example.com.\n" },
    );
    assert.equal((await world.cli(ADD)).code, 0);
  });

  test("a new setting applies without a new release", async () => {
    const when = (is) => ({ when: { config: "mode", is } });
    const options = {
      requires: [
        {
          kind: "config",
          key: "mode",
          type: "choice",
          choices: ["one", "two"],
          prompt: "Which?",
        },
      ],
      contributes: {
        connectors: [
          connector(when("one")),
          connector({ name: "other", ...when("two") }),
        ],
      },
    };
    await install(options, ["--plugin-config", "sym.mode=one"]);
    const done = await world.cli([
      "plugin",
      "update",
      "sym",
      "--yes",
      "--plugin-config",
      "sym.mode=two",
    ]);
    assert.equal(done.code, 0, done.err);
    assert.match(done.out, /Updated 1 plugin/);
    assert.deepEqual(world.plugins()[0].choices, { mode: "two" });
    assert.deepEqual(Object.keys(world.json(".mcp.json").mcpServers), [
      "other",
    ]);
  });
});

const MAKER = ".claude/agents/sym-maker.md";
const SERVER_NOTE = /server named sym\./;
const REACHES = /these roles of the plugin reach your own server: sym-maker\./;
const CHOICE = {
  kind: "config",
  key: "server",
  type: "choice",
  choices: ["mine", "other"],
  prompt: "Which server?",
};
const uses = { sym: ["find_symbol"], alt: ["look"] };
const chosenWhen = (is) => ({ when: { config: "server", is } });

describe(
  "a server of your own with a connector's name",
  posixOnly("tools"),
  () => {
    let world;

    beforeEach(async () => {
      world = makePluginWorld();
      await world.init();
    });

    afterEach(() => world.dispose());

    const publish = (version = "0.1.0") =>
      release(
        world,
        {
          version,
          harnesses: ["claude"],
          requires: [CHOICE],
          contributes: {
            roles: ["roles/*.md"],
            connectors: [
              connector(chosenWhen("mine")),
              connector({ name: "alt", ...chosenWhen("other") }),
            ],
            roleUses: {
              "sym-maker": { connectors: uses },
              explorer: { connectors: uses },
            },
          },
        },
        { "roles/sym-maker.md": roleText("sym-maker") },
      );
    const own = () =>
      put(join(world.home, ".claude.json"), {
        mcpServers: { sym: { command: "mine" } },
      });
    const cli = async (argv) => {
      const done = await world.cli(argv);
      assert.equal(done.code, 0, done.err);
      return unwrapped(done.out);
    };
    const add = (choice) =>
      cli([...ADD, "--plugin-config", `sym.server=${choice}`]);
    const update = (...extra) => cli(["plugin", "update", "sym", ...extra]);
    const resync = () => cli(["connectors", "on", "chrome-devtools"]);

    test("before install: the role keeps its tools and is named", async () => {
      own();
      publish();
      const out = await add("mine");
      assert.match(out, SERVER_NOTE);
      assert.match(out, REACHES);
      assert.equal(out.match(/Note: your user settings/g).length, 1);
      assert.ok(out.indexOf("Note: your user") < out.indexOf("Installed sym"));
      assert.ok(world.read(MAKER).includes(GRANTED));
      assert.ok(!world.read(EXPLORER).includes(GRANTED));
    });

    test("a server you did not pick never matters", async () => {
      own();
      publish();
      const out = await add("other");
      assert.doesNotMatch(out, SERVER_NOTE);
      assert.doesNotMatch(out, /is not given tools/);
      assert.ok(world.read(EXPLORER).includes("mcp__alt__look"));
    });

    test("added later, then removed again", async () => {
      publish();
      assert.doesNotMatch(await add("mine"), SERVER_NOTE);
      own();
      assert.match(
        await resync(),
        /explorer is not given tools on connector sym/,
      );
      assert.ok(world.read(MAKER).includes(GRANTED));
      assert.ok(!world.read(EXPLORER).includes(GRANTED));
      rmSync(join(world.home, ".claude.json"));
      await cli(["connectors", "off", "chrome-devtools"]);
      assert.ok(world.read(EXPLORER).includes(GRANTED));
    });

    test("an update under --yes prints it and goes on", async () => {
      publish();
      await add("mine");
      own();
      publish("0.2.0");
      const out = await update("--yes");
      assert.match(out, REACHES);
      assert.match(out, /Updated 1 plugin/);
    });

    test("switching the choice to your server's name says so", async () => {
      own();
      publish();
      await add("other");
      const out = await update("--yes", "--plugin-config", "sym.server=mine");
      assert.match(out, REACHES);
    });

    const stored = () => join(world.home, ".config", "mca", "sym.json");
    const store = (value) => put(stored(), { server: value });
    const USED = /Using your stored setting server from .*sym\.json/;

    test("add reads a valid stored setting and says from where", async () => {
      publish();
      store("other");
      assert.match(await cli(ADD), USED);
      assert.deepEqual(world.plugins()[0].choices, { server: "other" });
    });

    test("a flag wins over the stored setting without a word", async () => {
      publish();
      store("other");
      assert.doesNotMatch(await add("mine"), USED);
      assert.deepEqual(world.plugins()[0].choices, { server: "mine" });
    });

    test("a stored value that is not valid is not used", async () => {
      publish();
      store("neither");
      const done = await world.cli(ADD);
      assert.equal(done.code, 1, done.out);
      assert.doesNotMatch(done.out, USED);
      assert.match(done.out, /setting server: must be one of mine, other/);
    });
  },
);

describe("manifest rules for deny and explorer", () => {
  const uses = (role, value, extra = {}) => ({
    connectors: [connector(extra)],
    roleUses: { [role]: value },
  });
  const rows = [
    [
      "explorer with a helper",
      uses("explorer", { helpers: ["researcher"] }),
      /helpers/,
    ],
    [
      "a granted tool that is denied",
      uses(
        "explorer",
        { connectors: { sym: ["edit_code"] } },
        { deny: ["edit_code"] },
      ),
      /which the connector denies/,
    ],
    [
      "a wildcard in deny",
      { connectors: [connector({ deny: ["*"] })] },
      /exact tool name/,
    ],
    ["an empty deny", { connectors: [connector({ deny: [] })] }, /empty/],
  ];

  for (const [name, contributes, message] of rows) {
    test(name, () => {
      const read = parseManifest(JSON.stringify(manifest({ contributes })));
      assert.equal(read.ok, false);
      assert.match(read.reason, message);
    });
  }
});

describe("another core role", posixOnly("tools"), () => {
  let world;

  beforeEach(async () => {
    world = makePluginWorld();
    await world.init();
  });

  afterEach(() => world.dispose());

  test("stays refused", async () => {
    release(world, {
      contributes: {
        connectors: [connector()],
        roleUses: { planner: { connectors: { sym: ["find_symbol"] } } },
      },
    });
    const done = await world.cli(ADD);
    assert.equal(done.code, 1, done.out);
    assert.match(done.err, /roleUses\.planner/);
  });
});
