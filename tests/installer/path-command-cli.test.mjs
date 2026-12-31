import { afterEach, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { makeWorld, snapshotTree } from "../helpers/mca-fixture.mjs";
import { posixOnly } from "../helpers/platform.mjs";
import { DOWN, ENTER, screenTerminal } from "../helpers/screen-terminal.mjs";

const INIT = ["init", "--yes", "--no-third-party"];
const AGENT = { CLAUDE_CODE_SESSION_ID: "x" };
const QUESTION = /Add mca to your PATH/;

let world;

const env = (extra = {}) => ({
  MCA_ENGINE_HOME: world.engine,
  MCA_HOOKS_DIR: world.box.path("hooks"),
  SHELL: "/bin/zsh",
  PATH: "/usr/bin",
  ...extra,
});
const mca = (argv, { agent, ...extra } = {}) =>
  world.mca(argv, {
    env: env(agent ? AGENT : {}),
    platform: "linux",
    ...extra,
  });
const homeFiles = () =>
  [...snapshotTree(world.home)]
    .filter(([rel, value]) => value.startsWith("file:") && OURS.test(rel))
    .map(([rel]) => rel);
const OURS = /(^|\/)(mca|mca-kit|\.zshrc)$/;
const ADDED = [".local/bin/mca", ".zshrc"];

describe("mca path through the CLI", posixOnly("shell launchers"), () => {
  beforeEach(() => {
    world = makeWorld();
  });

  afterEach(() => world.cleanup());

  const SILENT = [
    ["--yes without a terminal", {}, /^$/],
    [
      "an agent",
      { agent: true },
      /run in your own terminal: node ".*" path on/,
    ],
  ];
  for (const [name, extra, line] of SILENT) {
    test(`init by ${name} adds nothing`, async () => {
      const done = await mca(INIT, { interactive: false, ...extra });
      assert.equal(done.code, 0, done.err);
      assert.deepEqual(homeFiles(), []);
      const said = done.out.split("\n").filter((text) => /path on/.test(text));
      assert.match(said.join("\n"), line);
    });
  }

  const ANSWERS = [
    ["enter means yes", [ENTER], ADDED],
    ["the second row means no", [DOWN, ENTER], []],
  ];
  const PERSON = [
    ...["init", "--no-third-party", "--no-plugins"],
    ...["--permissions", "off", "--statusline", "off"],
  ];
  for (const [name, keys, files] of ANSWERS) {
    test(`init in a terminal asks once; ${name}`, async () => {
      const run = async () => {
        const term = screenTerminal({ keys, reply: () => "y" });
        const done = await mca(PERSON, term.extra);
        assert.equal(done.code, 0, done.err);
        return term.screens.join("\n");
      };
      assert.match(await run(), QUESTION);
      assert.deepEqual(homeFiles(), files);
      assert.doesNotMatch(await run(), QUESTION);
      assert.deepEqual(homeFiles(), files);
    });
  }

  const FLAGS = [
    ["--path on from a script", ["--path", "on"], {}, 0, ADDED],
    ["--path off", ["--path", "off"], {}, 0, []],
    ["--path on from an agent", ["--path", "on"], { agent: true }, 2, []],
    ["--path maybe", ["--path", "maybe"], {}, 2, []],
    ["--path on with --dry-run", ["--path", "on", "--dry-run"], {}, 0, []],
  ];
  for (const [name, flags, extra, code, files] of FLAGS) {
    test(`init ${name}`, async () => {
      const done = await mca([...INIT, ...flags], {
        interactive: false,
        ...extra,
      });
      assert.equal(done.code, code, done.err);
      assert.deepEqual(homeFiles(), files);
    });
  }

  test("path on, status and off; an agent may not switch it on", async () => {
    await mca(INIT, { interactive: false });
    const refused = await mca(["path", "on"], { agent: true });
    assert.equal(refused.code, 2);
    assert.deepEqual(homeFiles(), []);
    assert.equal((await mca(["path", "on"])).code, 0);
    assert.deepEqual(homeFiles(), ADDED);
    const status = await mca(["path"]);
    assert.ok(status.out.includes(join(world.engine)), status.out);
    assert.equal((await mca(["path", "off"])).code, 0);
    assert.deepEqual(homeFiles(), []);
    assert.equal((await mca(["path", "sideways"])).code, 2);
  });

  test("path on run from the engine's own copy uses that engine", async () => {
    await mca(INIT, { interactive: false });
    const done = await mca(["path", "on"], {
      env: { ...env(), MCA_ENGINE_HOME: undefined },
      packageRoot: realpathSync(join(world.engine, "current")),
    });
    assert.equal(done.code, 0, done.err);
    const status = await mca(["path"]);
    assert.ok(status.out.includes(realpathSync(world.engine)), status.out);
    assert.deepEqual(homeFiles(), ADDED);
  });

  const UNINSTALLS = [
    ["a plain uninstall keeps it and says so", [], ADDED, /stays on your PATH/],
    ["--remove-engine takes it out", ["--remove-engine"], [], /Removed ~/],
  ];
  for (const [name, flags, files, line] of UNINSTALLS) {
    test(name, async () => {
      await mca([...INIT, "--path", "on"], { interactive: false });
      const done = await mca(["uninstall", "--yes", ...flags]);
      assert.equal(done.code, 0, done.err);
      assert.match(done.out, line);
      assert.deepEqual(homeFiles(), files);
    });
  }
});
