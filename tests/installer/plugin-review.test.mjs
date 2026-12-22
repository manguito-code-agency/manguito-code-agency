import { afterEach, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
  realpathSync,
} from "node:fs";
import { dirname, join } from "node:path";
import {
  openSession,
  pruneEmpty,
  writeLock,
} from "../../src/installer/apply.mjs";
import { moveAside } from "../../src/installer/backup.mjs";
import { currentVersion } from "../../src/installer/engine.mjs";
import {
  reconfigurePlugin,
  removePlugin,
} from "../../payload/core/lib/plugins/install.mjs";
import { pluginConfigPath } from "../../payload/core/lib/plugins/config-store.mjs";
import { forgeVersion } from "../helpers/engine-plant.mjs";
import { DIAGRAM, diagramFiles, fakeFetcher } from "../helpers/mca-fixture.mjs";
import { posixOnly } from "../helpers/platform.mjs";
import {
  ORG,
  ROLE_FILES,
  makePluginWorld,
  manifestOf,
  publishExample,
  twoServers,
  unwrapped,
} from "../helpers/plugin-fixture.mjs";
import { setting } from "../helpers/requirement-world.mjs";
import { DOWN, ENTER, screenTerminal } from "../helpers/screen-terminal.mjs";

const INIT = ["init", "--yes", "--no-third-party", "--statusline", "off"];
const SETUP_HINT =
  /Next: node \.agents\/core\/bin\/mca\.mjs plugin example setup/;

let world;

const repoOf = (name) => `${ORG}/mca-plugin-${name}`;
const run = (argv, extra = {}) =>
  world.cli(argv, { fetch: world.listing, ...extra });

async function ok(argv, extra) {
  const result = await run(argv, extra);
  assert.equal(result.code, 0, `${result.err}\n${result.out}`);
  return result;
}

function withSkillSource() {
  const skills = fakeFetcher({ files: diagramFiles() });
  return {
    ...world.fetcher,
    fetch: (request) =>
      request.repo === DIAGRAM.repo
        ? skills.fetch(request)
        : world.fetcher.fetch(request),
  };
}

const installed = () =>
  world
    .plugins()
    .map((item) => item.name)
    .sort();
const declined = () => world.json(".agents/kit.json").plugins?.declined ?? [];
const said = ({ out, err }) => unwrapped(`${out}\n${err}`);

function connector(name, extra = {}) {
  return {
    contributes: {
      connectors: [{ name, type: "http", url: "https://mcp.example.com/mcp" }],
    },
    ...extra,
  };
}

function publish(name, parts = connector(`${name}-http`), tag) {
  world.publish(repoOf(name), {
    manifest: manifestOf(name, parts),
    ...(tag ? { tag } : {}),
  });
}

function publishServers(version, extra = {}) {
  const parts = twoServers();
  world.publish(repoOf("example"), {
    manifest: manifestOf("example", {
      ...parts,
      ...extra,
      requires: [...parts.requires, ...(extra.requires ?? [])],
      version,
    }),
    files: ROLE_FILES,
  });
}

const choose = (server) => ["--plugin-config", `example.server=${server}`];
const add = (server) => [
  "plugin",
  "add",
  repoOf("example"),
  "--yes",
  ...choose(server),
];
const serversOf = (ws) =>
  Object.keys(
    JSON.parse(readFileSync(join(ws, ".mcp.json"), "utf8")).mcpServers,
  ).filter((name) => name.startsWith("example-"));
const settingsPath = () =>
  pluginConfigPath("example", { homedir: world.home, env: {} });
const shared = () => JSON.parse(readFileSync(settingsPath(), "utf8"));

async function secondWorkspace(argv) {
  const cwd = world.addWorkspace("ws2");
  await ok(["init", "--yes", "--no-third-party"], { cwd });
  if (argv) await ok(argv, { cwd });
  return cwd;
}

function assertEveryEntryExists() {
  const missing = world
    .lock()
    .entries.map((entry) => entry.path)
    .filter((path) => !world.exists(path));
  assert.deepEqual(missing, []);
}

describe("plugin review fixes", posixOnly("tools"), () => {
  beforeEach(async () => {
    world = makePluginWorld();
    await world.init();
  });

  afterEach(() => world.dispose());

  describe("the choice this workspace recorded", () => {
    let other;

    beforeEach(async () => {
      publishServers("0.1.0");
      await ok(add("community"));
      other = await secondWorkspace(add("official"));
      publishServers("0.2.0");
    });

    for (const argv of [
      ["plugin", "update", "--yes"],
      ["update", "--yes"],
    ]) {
      test(`${argv.join(" ")} keeps it`, async () => {
        const result = await ok(argv);
        assert.equal(world.plugins()[0].version, "0.2.0");
        assert.deepEqual(serversOf(world.ws), ["example-a"]);
        assert.deepEqual(serversOf(other), ["example-b"]);
        assert.equal(shared().server, "official");
        assert.doesNotMatch(result.out, /->.*official/);
      });
    }

    test("a change that is asked for is printed", async () => {
      const result = await ok([
        "plugin",
        "update",
        "--yes",
        ...choose("official"),
      ]);
      assert.match(result.out, /example server: community -> official/);
      assert.deepEqual(serversOf(world.ws), ["example-b"]);
    });
  });

  test("doctor judges the recorded choice", async () => {
    publishServers("0.1.0", {
      requires: [
        {
          ...setting("team", "slug"),
          when: { config: "server", is: "official" },
        },
      ],
    });
    await ok(add("community"));
    writeFileSync(settingsPath(), '{ "server": "official" }\n');
    const result = await run(["doctor"]);
    assert.doesNotMatch(result.out, /setting team/);
  });

  for (const argv of [
    ["update", "--plugins", "one,two"],
    [...INIT, "--plugins", "one,two"],
  ]) {
    test(`${argv[0]}: the second of two clashing plugins is refused`, async () => {
      publish("one", connector("shared"));
      publish("two", connector("shared"));
      const result = await run(argv);
      assert.equal(result.code, 1, result.out);
      assert.deepEqual(installed(), ["one"]);
      assert.match(result.out, /Left out two: .*shared/);
      assert.doesNotMatch(said(result), /Installed two/);
      assert.ok(!world.exists(".agents/plugins/two"));
    });
  }

  const BROKEN = [
    ["remove", (session, record, deps) => removePlugin(session, record, deps)],
    [
      "reconfigure",
      (session, name, deps) =>
        reconfigurePlugin(session, session.manifest.pluginGet(name), deps),
    ],
  ];
  for (const [name, work] of BROKEN) {
    test(`a ${name} whose activation throws leaves no missing entry`, async () => {
      publishExample(world);
      await ok(
        add("x").slice(0, 4).concat("--plugin-config", "example.topic=a"),
      );
      const before = world.tree();
      const session = openSession({
        workspace: world.ws,
        engineDir: world.engine,
      });
      const activate = (current) => {
        current.manifest.upsert({
          path: ".claude/agents/never-written.md",
          mode: "created",
          sha256: null,
          backup: null,
        });
        writeLock(current);
        throw new Error("activation failed");
      };
      assert.throws(
        () =>
          work(session, "example", {
            writeLock,
            moveAside,
            pruneEmpty,
            activate,
          }),
        /activation failed/,
      );
      assertEveryEntryExists();
      assert.deepEqual(world.tree(), before);
    });
  }

  test("an engine that cannot be vouched for is refused before writing", async () => {
    publishExample(world);
    forgeVersion(world.engine, currentVersion(world.engine));
    const before = world.tree();
    const argv = [
      "plugin",
      "add",
      repoOf("example"),
      "--yes",
      "--plugin-config",
      "example.topic=a",
    ];
    const result = await run(argv, { interactive: false });
    assert.equal(result.code, 1);
    assert.match(result.err, /VERSION_UNVOUCHED/);
    assert.deepEqual(world.tree(), before);
    assert.ok(!existsSync(dirname(settingsPath())));
  });

  const limited = async () =>
    new globalThis.Response("", {
      status: 403,
      headers: {
        "x-ratelimit-remaining": "0",
        "x-ratelimit-reset": "3600",
      },
    });
  const offline = async () => {
    throw new TypeError("fetch failed");
  };
  const UNCHECKED = [
    ["a used-up limit", limited, /limit.*Try again after \d\d:\d\d/],
    ["no network", offline, /could not be reached.*Try again later/],
  ];
  for (const [name, fetch, line] of UNCHECKED) {
    for (const argv of [
      ["plugin", "add", repoOf("example"), "--yes"],
      ["update", "--plugins", repoOf("example")],
    ]) {
      test(`${argv[0]} with ${name} never calls the organization's plugin outside`, async () => {
        publishExample(world);
        const result = await run(argv, { fetch, interactive: false });
        assert.equal(result.code, 1);
        assert.match(said(result), line);
        assert.doesNotMatch(said(result), /trust-plugin|Not from|OUTSIDE/);
        assert.deepEqual(installed(), []);
      });
    }
  }

  for (const argv of [
    [...INIT, "--plugins", "example"],
    ["update", "--plugins", "example"],
  ]) {
    test(`${argv[0]}: a setting for an installed plugin names the command`, async () => {
      publishExample(world);
      await ok([
        "plugin",
        "add",
        repoOf("example"),
        "--yes",
        "--plugin-config",
        "example.topic=a",
      ]);
      const result = await ok([...argv, "--plugin-config", "example.topic=b"], {
        interactive: false,
      });
      assert.match(
        result.out,
        /already installed, so run: mca plugin update example --plugin-config example\.topic=b/,
      );
      assert.doesNotMatch(result.out, /nothing is installed for example/);
    });
  }

  test("a setting that nothing will take is not dropped silently", async () => {
    const result = await ok(["update", "--plugin-config", "gone.topic=b"], {
      interactive: false,
    });
    assert.match(result.out, /nothing is installed for gone/);
  });

  test("the summary names every need in full", async () => {
    const names = ["transport", "workspace", "mcp-team", "one-more-setting"];
    publish("alpha", {
      ...connector("alpha-http"),
      requires: names.map((key, at) => ({
        ...setting(key, "slug"),
        ...(at > 0 ? { when: { config: "transport", is: "x" } } : {}),
      })),
    });
    const term = screenTerminal({ keys: [" ", ENTER], replies: ["n"] });
    const result = await ok(["update"], term.extra);
    const summary = result.out.replace(/\n {8}/g, " ");
    for (const key of names) assert.ok(summary.includes(`setting ${key}`), key);
    assert.match(
      summary,
      /setting one-more-setting \(depending on your answers\)/,
    );
  });

  test("cancel writes nothing, removals and declines included", async () => {
    publish("alpha");
    publish("beta");
    publish("gamma", {
      ...connector("gamma-http"),
      requires: [setting("topic", "slug")],
    });
    await ok(["update", "--plugins", "alpha"], { interactive: false });
    const before = world.tree();
    const term = screenTerminal({
      keys: [" ", DOWN, " ", DOWN, " ", ENTER],
      reply: (question) => {
        if (question.startsWith("Apply")) return "y";
        if (question.startsWith("Install")) return "y";
        return question.startsWith("[r]e-check") ? "c" : "a b";
      },
    });
    const result = await ok(["plugins"], term.extra);
    assert.match(result.out, /Plugins left as they were\./);
    assert.ok(term.questions.some((q) => q.includes("[c]ancel all")));
    assert.deepEqual(installed(), ["alpha"]);
    assert.deepEqual(world.tree(), before);
  });

  test("a no at the question is remembered", async () => {
    publish("alpha", { ...connector("alpha-http"), recommend: { tool: "gh" } });
    const term = screenTerminal({
      reply: (question) => (question.startsWith("Install") ? "n" : "y"),
    });
    await ok(["update"], term.extra);
    assert.deepEqual(declined(), ["alpha"]);
    const again = screenTerminal({ keys: ["q"] });
    await ok(["update"], again.extra);
    assert.match(again.screens.join(""), /\[ \] alpha/);
  });

  test("i on an installed row shows what it added", async () => {
    publish("alpha");
    await ok(["update", "--plugins", "alpha"], { interactive: false });
    const term = screenTerminal({ keys: ["i", "q"] });
    const result = await ok(["plugins"], term.extra);
    assert.match(result.out, /Plugin alpha 0\.1\.0/);
    assert.match(result.out, /connector alpha-http connects to/);
  });

  for (const argv of [
    ["plugin", "add", repoOf("example"), "--yes"],
    ["update", "--plugins", "example"],
  ]) {
    test(`${argv[0]} says how to run the setup`, async () => {
      publishExample(world);
      const result = await ok([...argv, "--plugin-config", "example.topic=a"]);
      assert.match(result.out, SETUP_HINT);
    });
  }

  test("an unmet choice names the choices and the command", async () => {
    publishServers("0.1.0");
    const result = await run(["update", "--plugins", "example"], {
      interactive: false,
    });
    assert.equal(result.code, 1);
    assert.match(
      said(result),
      /run mca update --plugins example --plugin-config example\.server=<community\|official>/,
    );
  });

  test("update --all touches plugins in this workspace only", async () => {
    publish("alpha");
    const argv = ["plugin", "add", repoOf("alpha"), "--yes"];
    await ok(argv);
    const other = await secondWorkspace(argv);
    publish("alpha", {
      ...connector("alpha-http"),
      version: "0.2.0",
    });
    const result = await ok(["update", "--all", "--yes"], {
      fetcher: withSkillSource(),
    });
    assert.ok(result.out.includes(`Skills in ${realpathSync(other)}`));
    assert.equal(world.plugins()[0].version, "0.2.0");
    const lock = readFileSync(join(other, ".agents/kit.lock.json"), "utf8");
    assert.equal(JSON.parse(lock).plugins[0].version, "0.1.0");
    assert.equal(
      result.out.match(/plugins are checked and offered in the current/g)
        .length,
      1,
    );
  });

  test("a removal that is refused in the list does not stop the others", async () => {
    publish("alpha");
    publish("beta");
    publish("gamma");
    await ok(["update", "--plugins", "alpha,beta"], { interactive: false });
    const folder = join(world.ws, ".agents/plugins/alpha");
    rmSync(folder, { recursive: true });
    writeFileSync(folder, "mine\n");
    const term = screenTerminal({
      keys: [" ", DOWN, " ", DOWN, " ", ENTER],
    });
    const result = await run(["plugins"], term.extra);
    assert.equal(result.code, 1, result.out);
    assert.match(said(result), /alpha: .*move it aside first/);
    assert.deepEqual(installed(), ["alpha", "gamma"]);
  });

  const LOCAL = [
    ["a long path", `${"long-folder-name-".repeat(6)}end`, (path) => path],
    ["a path with a space", "my plugins", (path) => `'${path}'`],
    [
      "a path with a quote",
      "it's here",
      (path) => `'${path.replace("'", "'\\''")}'`,
    ],
    [
      "a path with a hidden character",
      "odd\u200bname",
      (path) => path.replace("\u200b", ""),
    ],
  ];
  for (const [name, folder, shown] of LOCAL) {
    test(`the suggested command prints ${name} whole`, async () => {
      const { dir } = world.publish(repoOf("alpha"), {
        manifest: manifestOf("alpha", {
          ...connector("alpha-http"),
          requires: [setting("topic", "slug")],
        }),
      });
      const path = join(world.home, folder, "mca-plugin-alpha");
      cpSync(dir, path, { recursive: true });
      const result = await run(
        ["update", "--yes", "--plugins", path, "--trust-plugin"],
        screenTerminal().extra,
      );
      assert.ok(
        said(result).includes(
          `run mca update --plugins ${shown(path)} --trust-plugin --plugin-config alpha.topic=<value>`,
        ),
        said(result),
      );
    });
  }

  test("search shows the license the manifest declares", async () => {
    publish("alpha");
    const result = await ok(["plugin", "search"]);
    assert.match(result.out, /alpha {2}v0\.1\.0 {2}MIT/);
  });

  test("a folder that is not a git repository says so", async () => {
    const folder = join(dirname(world.ws), "loose");
    mkdirSync(folder);
    const result = await run(["plugin", "add", folder, "--yes"], {
      interactive: false,
    });
    assert.equal(result.code, 1);
    assert.match(result.err, /is not a git repository/);
    assert.doesNotMatch(said(result), /fatal/);
  });

  for (const argv of [
    ["plugin", "add", "nope", "--yes"],
    ["update", "--plugins", "nope"],
  ]) {
    test(`${argv[0]} with a mistyped name says there is none`, async () => {
      const result = await run(argv, { interactive: false });
      assert.equal(result.code, 1);
      assert.match(said(result), /No plugin named nope; mca plugin search/);
      assert.doesNotMatch(said(result), /fatal|<repo>/);
    });
  }
});
