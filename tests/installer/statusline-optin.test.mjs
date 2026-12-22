import { describe, test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  STATUSLINE_QUESTION,
  statusLineCommand,
} from "../../src/installer/statusline.mjs";
import {
  anySkillFetcher,
  clonePackage,
  makeWorld,
  repoRelease,
} from "../helpers/mca-fixture.mjs";
import { posixOnly } from "../helpers/platform.mjs";

const SETTINGS = ".claude/settings.json";
const LOCAL = ".claude/settings.local.json";
const BASE = ["init", "--no-third-party"];
const QUIET = [...BASE, "--yes"];
const ON = [...QUIET, "--statusline", "on"];
const THEIRS = { type: "command", command: "~/bin/their-line.sh --secret" };

let world;
let asked;

function start(workspace) {
  world = makeWorld(workspace === undefined ? {} : { workspace });
  asked = [];
}

const cleanup = () => world.cleanup();

const managed = () => world.box.path("managed");

async function mca(argv, { answer = true, ...extra } = {}) {
  return world.mca(argv, {
    confirm: async (question) => {
      asked.push(question);
      return question === STATUSLINE_QUESTION ? answer : true;
    },
    pathOptions: { pathEnv: "", managedDirs: [managed()] },
    askStatusLine: true,
    fetcher: anySkillFetcher,
    ...extra,
  });
}

async function ok(argv, extra) {
  const result = await mca(argv, extra);
  assert.equal(result.code, 0, result.out + result.err);
  return result;
}

const timesAsked = () =>
  asked.filter((question) => question === STATUSLINE_QUESTION).length;
const line = () => world.json(SETTINGS).statusLine;
const record = () => world.entry(SETTINGS)?.target ?? null;
const ours = () => ({
  type: "command",
  command: statusLineCommand(world.ws),
});
const limits = () => join(world.home, ".claude", "mca", "usage-limits.json");
const saveLimits = () => {
  mkdirSync(join(limits(), ".."), { recursive: true, mode: 0o700 });
  writeFileSync(limits(), "{}\n");
};
const writeSettings = (rel, value) =>
  world.box.write(`ws/${rel}`, `${JSON.stringify(value, null, 2)}\n`);

describe("opting in", () => {
  beforeEach(() => start());
  afterEach(cleanup);

  test("--yes leaves it off, records nothing and says how to add it", async () => {
    const result = await ok(QUIET);
    assert.equal(line(), undefined);
    assert.equal(record(), null);
    assert.equal(timesAsked(), 0);
    assert.match(result.out, /rerun with --statusline on/);
  });

  for (const [answer, expected] of [
    [true, "on"],
    [false, "declined"],
  ]) {
    test(`the answer ${expected} is recorded and asked once`, async () => {
      await ok(BASE, { answer });
      assert.equal(timesAsked(), 1);
      assert.deepEqual(line(), answer ? ours() : undefined);
      assert.equal(record(), answer ? ours().command : "declined");
      await ok(BASE, { answer });
      await ok(["update"], { answer });
      assert.equal(timesAsked(), 1);
      assert.deepEqual(line(), answer ? ours() : undefined);
    });
  }

  test("update asks a workspace that was never asked", async () => {
    await ok(QUIET);
    await ok(["update"]);
    assert.equal(timesAsked(), 1);
    assert.deepEqual(line(), ours());
  });

  for (const argv of [
    ["update", "--yes"],
    ["update", "--yes", "--statusline", "off"],
  ]) {
    test(`${argv.join(" ")} adds nothing`, async () => {
      await ok(QUIET);
      await ok(argv, { interactive: false });
      assert.equal(timesAsked(), 0);
      assert.equal(line(), undefined);
    });
  }

  test("the flag adds and removes it without a terminal", async () => {
    await ok(QUIET, { interactive: false });
    await ok(["update", "--statusline", "on"], { interactive: false });
    assert.deepEqual(line(), ours());
    saveLimits();
    await ok(["update", "--statusline", "off"], { interactive: false });
    assert.equal(line(), undefined);
    assert.equal(record(), "declined");
    assert.equal(existsSync(join(limits(), "..")), false);
  });

  test("a bad flag value is a usage error", async () => {
    const result = await mca([...QUIET, "--statusline", "yes"]);
    assert.equal(result.code, 2);
    assert.match(result.err, /--statusline takes on or off/);
  });

  test("with only Antigravity the question is not asked", async () => {
    const result = await ok([
      ...BASE,
      "--harness",
      "antigravity",
      "--statusline",
      "on",
    ]);
    assert.equal(timesAsked(), 0);
    assert.match(result.out, /--statusline ignored/);
    assert.equal(world.exists(SETTINGS), false);
  });

  test("upgrade, rollback and re-init keep the entry", async () => {
    await ok(ON);
    const pkg = clonePackage(world.box, {
      version: "9.9.9",
      lists: [repoRelease],
    });
    for (const argv of [["upgrade"], ["upgrade", "--rollback", "--yes"]]) {
      await ok(argv, { packageRoot: pkg });
      assert.deepEqual(line(), ours(), argv.join(" "));
      assert.equal(record(), ours().command, argv.join(" "));
    }
    await ok(QUIET);
    assert.deepEqual(line(), ours());
  });

  test("re-init leaves an entry the user changed", async () => {
    await ok(ON);
    const changed = { ...ours(), padding: 0 };
    writeSettings(SETTINGS, { ...world.json(SETTINGS), statusLine: changed });
    const result = await ok(QUIET);
    assert.deepEqual(line(), changed);
    assert.match(result.out, /is not the one the kit wrote/);
  });

  test("turning Claude Code off removes the entry and its file", async () => {
    await ok(ON);
    saveLimits();
    const kit = world.json(".agents/kit.json");
    kit.harnesses = { claude: { enabled: false } };
    world.box.write("ws/.agents/kit.json", JSON.stringify(kit));
    await ok([...QUIET, "--trust-kit-json"]);
    assert.equal(world.exists(SETTINGS) && line(), false);
    assert.equal(existsSync(limits()), false);
  });

  test("a core without the command gets the entry removed", async () => {
    await ok(ON);
    const pkg = clonePackage(world.box, {
      version: "9.9.9",
      lists: [repoRelease],
    });
    const bin = join(pkg, "payload", "core", "bin", "mca.mjs");
    const importing =
      /import \{[^}]*\} from "\.\.\/lib\/statusline\/cli\.mjs";/;
    writeFileSync(
      bin,
      readFileSync(bin, "utf8").replace(
        importing,
        'const runStatuslineCommand = null;\nconst statuslineUsage = "";',
      ),
    );
    rmSync(join(pkg, "payload", "core", "lib", "statusline", "cli.mjs"));
    await ok(["upgrade"], { packageRoot: pkg });
    assert.equal(line(), undefined);
  });

  test("an entry the user removed is not put back", async () => {
    await ok(ON);
    const settings = world.json(SETTINGS);
    delete settings.statusLine;
    writeSettings(SETTINGS, settings);
    await ok(QUIET);
    assert.equal(line(), undefined);
    assert.equal(record(), "declined");
  });
});

describe("an existing status line", () => {
  beforeEach(() => start());
  afterEach(cleanup);

  const places = {
    user: () =>
      world.box.write(
        "home/.claude/settings.json",
        JSON.stringify({ statusLine: THEIRS }),
      ),
    project: () => writeSettings(SETTINGS, { statusLine: THEIRS }),
    local: () => writeSettings(LOCAL, { statusLine: THEIRS }),
    managed: () =>
      world.box.write(
        "managed/managed-settings.json",
        JSON.stringify({ statusLine: THEIRS }),
      ),
    "managed drop-in": () =>
      world.box.write(
        "managed/managed-settings.d/10-team.json",
        JSON.stringify({ statusLine: THEIRS }),
      ),
  };

  for (const [scope, place] of Object.entries(places)) {
    test(`${scope}: kept, never asked, wrapper printed without their command`, async () => {
      place();
      const result = await ok(
        [...BASE, "--trust-kit-json", "--statusline", "on"],
        {},
      );
      assert.equal(timesAsked(), 0);
      assert.match(result.out, /you already have one/);
      assert.match(
        result.out,
        /node ".*mca\.mjs" statusline --pass \| \(<your command>\)/,
      );
      const wrapper = result.out
        .split("\n")
        .filter((text) => text.includes("statusline --pass"));
      assert.doesNotMatch(wrapper.join("\n"), /their-line/);
      assert.notDeepEqual(world.exists(SETTINGS) ? line() : undefined, ours());
      assert.equal(record(), "offered");
    });
  }

  test("a shared one is offered the engine path, and update stays quiet", async () => {
    places.user();
    const first = await ok(BASE);
    assert.match(first.out, /engine\/current\/payload\/core\/bin\/mca\.mjs/);
    const second = await ok(["update"]);
    assert.doesNotMatch(second.out, /you already have one/);
  });

  test("settings that are not JSON block the question", async () => {
    world.box.write("home/.claude/settings.json", "{ // mine\n}");
    const result = await ok(BASE);
    assert.equal(timesAsked(), 0);
    assert.match(result.out, /cannot be read as JSON/);
  });

  for (const rel of [SETTINGS, LOCAL]) {
    test(`a folder that brings ${rel} with one needs review`, async () => {
      writeSettings(rel, { statusLine: THEIRS });
      const refused = await mca(QUIET);
      assert.equal(refused.code, 1);
      assert.match(refused.err, /KIT_JSON_UNTRUSTED/);
      assert.match(
        refused.out,
        /\[runs a command\] \.claude\/settings.*statusLine: "~\/bin\/their-line\.sh --secret"/,
      );
      await ok([...QUIET, "--trust-kit-json"]);
      await ok(QUIET);
      assert.deepEqual(world.json(rel).statusLine, THEIRS);
    });
  }
});

describe("uninstall", () => {
  beforeEach(async () => {
    start();
    await ok(ON);
    saveLimits();
  });
  afterEach(cleanup);

  test("removes the exact entry, the figures and the empty folder", async () => {
    await ok(["uninstall", "--yes"]);
    assert.equal(world.exists(SETTINGS), false);
    assert.equal(existsSync(join(limits(), "..")), false);
  });

  test("keeps the folder when something else is in it", async () => {
    const other = join(limits(), "..", "keep.txt");
    writeFileSync(other, "mine\n");
    await ok(["uninstall", "--yes"]);
    assert.equal(existsSync(limits()), false);
    assert.equal(existsSync(other), true);
  });

  test("leaves a changed entry and says so", async () => {
    const changed = { ...ours(), padding: 0 };
    writeSettings(SETTINGS, { ...world.json(SETTINGS), statusLine: changed });
    const result = await ok(["uninstall", "--yes"]);
    assert.match(result.out, /statusLine .* changed .*left as it is/);
    assert.deepEqual(world.json(SETTINGS), { statusLine: changed });
    assert.equal(existsSync(limits()), true);
  });

  test("restores the settings file the user had", async () => {
    await ok(["uninstall", "--yes"]);
    const mine = '{\n  "model": "sample"\n}\n';
    world.box.write(`ws/${SETTINGS}`, mine);
    await ok(ON);
    await ok(["uninstall", "--yes"]);
    assert.equal(world.read(SETTINGS), mine);
  });
});

describe("doctor", () => {
  beforeEach(() => start());
  afterEach(cleanup);

  const statusLineOf = async () => {
    const result = await mca(["doctor"]);
    return result.out.split("\n").filter((text) => /\bstatusline\b/.test(text));
  };

  for (const [title, argv, expected] of [
    ["on", ON, /^OK.*status line on/],
    ["not set up", QUIET, /^OK.*no kit status line/],
    ["declined", [...QUIET, "--statusline", "off"], /^OK.*declined/],
  ]) {
    test(`one line: ${title}`, async () => {
      await ok(argv);
      const lines = await statusLineOf();
      assert.equal(lines.length, 1);
      assert.match(lines[0], expected);
    });
  }

  test("warns when the entry points at a core that is gone", async () => {
    await ok(ON);
    const gone = statusLineCommand(world.box.path("moved"));
    writeSettings(SETTINGS, {
      ...world.json(SETTINGS),
      statusLine: { type: "command", command: gone },
    });
    assert.match((await statusLineOf())[0], /^WARN.*core that is gone/);
  });
});

describe("the command", () => {
  for (const [title, path, platform, expected] of [
    [
      "plain",
      "/w s",
      "linux",
      'node "/w s/.agents/core/bin/mca.mjs" statusline',
    ],
    [
      "quotes and dollar",
      `/a"b$c'd`,
      "darwin",
      `node '/a"b$c'\\''d/.agents/core/bin/mca.mjs' statusline`,
    ],
    [
      "Windows",
      "C:\\Work\\A B\\ws",
      "win32",
      'node "C:/Work/A B/ws/.agents/core/bin/mca.mjs" statusline',
    ],
  ]) {
    test(title, () => {
      assert.equal(statusLineCommand(path, platform), expected);
    });
  }

  for (const workspace of ["w s", `w "q" $HOME 'x' \`y\``]) {
    test(`runs through the shell in ${workspace}`, posixOnly, async () => {
      start(workspace);
      try {
        await ok(ON);
        const run = spawnSync("/bin/sh", ["-c", line().command], {
          input: JSON.stringify({
            rate_limits: {
              five_hour: {
                used_percentage: 12,
                resets_at: Math.floor(Date.now() / 1000) + 60,
              },
            },
          }),
          encoding: "utf8",
          env: {
            PATH: process.env.PATH,
            HOME: world.home,
            CLAUDE_CONFIG_DIR: join(world.home, ".claude"),
          },
        });
        assert.equal(run.stdout, "Session 12% used\n", run.stderr);
        await ok(["uninstall", "--yes"]);
        assert.equal(existsSync(limits()), false);
      } finally {
        rmSync(world.box.root, { recursive: true, force: true });
      }
    });
  }
});
