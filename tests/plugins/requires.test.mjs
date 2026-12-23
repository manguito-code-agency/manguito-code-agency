import { afterEach, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  OUTPUT_LIMIT,
  checkEnv,
  resolveProgram,
  runProgram,
} from "../../payload/core/lib/plugins/check-run.mjs";
import {
  pluginConfigPath,
  readPluginConfig,
  stagePluginConfig,
} from "../../payload/core/lib/plugins/config-store.mjs";
import {
  CHOICE_QUESTION,
  applies,
  checkRequirement,
  configProblem,
  findUnmet,
  helpLines,
  settleRequirements,
} from "../../payload/core/lib/plugins/requires.mjs";
import { posixOnly } from "../helpers/platform.mjs";
import {
  auth,
  makeRequirementWorld,
  mcp,
  pathList,
  plugin,
  scriptedUi,
  setting,
  testPlatforms,
  tool,
} from "../helpers/requirement-world.mjs";

const version = (text) => ({ "gh --version": { stdout: text } });
const adbTool = tool({ name: "adb", versionArg: "version", min: "1.0.40" });

describe("each kind of requirement", () => {
  const cases = [
    ["a newer tool", tool(), version("gh version 2.40.0 (x)\n"), null],
    ["a two-part minimum met", tool(), version("gh 2.41\n"), null],
    [
      "an older tool",
      tool({ min: "2.40.0" }),
      version("gh version 2.39.9\n"),
      /found gh 2\.39\.9/,
    ],
    [
      "the version line of adb",
      adbTool,
      {
        "adb version": {
          stdout: "Android Debug Bridge version 1.0.41\nVersion 34.0.4\n",
        },
      },
      null,
    ],
    [
      "a version on stderr",
      tool(),
      { "gh --version": { stderr: "gh 3.0.0\n" } },
      null,
    ],
    ["no version", tool(), version("hello\n"), /printed no version number/],
    ["a failing tool", tool(), {}, /exited with code 127/],
    [
      "a tool that is not there",
      tool({ name: "absent" }),
      {},
      /absent was not found on PATH outside the workspace/,
    ],
    ["a signed-in check", auth(), { "gh auth status": {} }, null],
    [
      "a signed-out check",
      auth(),
      { "gh auth status": { code: 1, stderr: "secret detail" } },
      /^not signed in: gh exited with code 1$/,
    ],
    ["a harness sign-in", mcp(), {}, /after the install/],
    ["a stored value", setting("topic", "slug"), {}, null, { topic: "a-1" }],
    ["a missing value", setting("topic", "slug"), {}, /has no value/],
  ];
  for (const platform of testPlatforms) {
    for (const [name, requirement, answers, reason, values = {}] of cases) {
      test(`${name} on ${platform}`, async () => {
        const world = makeRequirementWorld(answers);
        try {
          const context = world.context({ values, platform });
          const result = await checkRequirement(requirement, context);
          assert.equal(result.ok, reason === null, result.reason);
          if (reason !== null) assert.match(result.reason, reason);
        } finally {
          world.cleanup();
        }
      });
    }
  }
});

const choice = setting("mode", "choice", { choices: ["one", "two"] });

const forms = [
  [choice, "one", true],
  [choice, "three", false],
  [setting("k", "slug"), "Team_1-a", true],
  [setting("k", "slug"), "a b", false],
  [setting("k", "slug"), "-a", false],
  [setting("k", "url"), "https://example.com/x", true],
  [setting("k", "url"), "http://localhost:8080", true],
  [setting("k", "url"), "ftp://example.com", false],
  [setting("k", "url"), "https://a:b@example.com", false],
  [setting("k", "email"), "dev@example.com", true],
  [setting("k", "email"), "dev@example", false],
  [setting("k", "text"), "two words", true],
  [setting("k", "text"), "", false],
  [setting("k", "text"), "a\u001b[2Jb", false],
  [setting("k", "text"), "a\u202eb", false],
  [setting("k", "text"), "a\u200bb", false],
  [setting("k", "text", { max: 3 }), "abcd", false],
  [setting("k", "text"), "x".repeat(513), false],
  [setting("k", "text"), 7, false],
];

test("a config value is judged by its type", () => {
  for (const [requirement, value, valid] of forms) {
    const problem = configProblem(requirement, value);
    assert.equal(problem === null, valid, `${requirement.type} ${value}`);
  }
});

test("os and when decide whether a requirement applies", () => {
  const when = { config: "mode", is: "one" };
  const table = [
    [{}, {}, true],
    [{ os: ["linux"] }, {}, true],
    [{ os: ["win32"] }, {}, false],
    [{ when }, { mode: "one" }, true],
    [{ when }, { mode: "two" }, false],
    [{ when }, {}, false],
    [{ when: { config: "toString", is: "one" } }, {}, false],
  ];
  for (const [requirement, values, expected] of table) {
    assert.equal(applies(requirement, values, "linux"), expected);
  }
});

const help = {
  darwin: { link: "https://example.com/mac", command: "brew install gh" },
  any: { link: "https://example.com/any" },
};

test("help is picked for the system or the harness and cleaned", () => {
  const harnesses = ["claude", "antigravity"];
  const lines = (requirement, platform) =>
    helpLines("example", requirement, { harnesses, platform });
  assert.deepEqual(lines(tool({ help }), "darwin"), [
    "example says, link: https://example.com/mac",
    "example says, run: brew install gh",
  ]);
  assert.deepEqual(lines(tool({ help }), "linux"), [
    "example says, link: https://example.com/any",
  ]);
  assert.deepEqual(lines(tool(), "linux"), []);
  assert.deepEqual(
    lines(auth({ help: { any: { command: "a\u001b[31m\u202eb" } } }), "linux"),
    ["example says, run: a[31mb"],
  );
  const steps = lines(mcp({ help: { claude: { command: "/mcp" } } }), "linux");
  assert.match(steps[0], /Claude Code: run \/mcp .* example-http/);
  assert.equal(steps[1], "example says, run: /mcp");
  assert.match(steps[2], /Antigravity: sign in to example-http/);
  assert.deepEqual(lines(setting("topic", "slug"), "linux"), [
    "Set it with --plugin-config example.topic=<value>",
  ]);
});

describe("finding a program", () => {
  let world;

  beforeEach(() => {
    world = makeRequirementWorld();
    mkdirSync(join(world.workspace, "bin"));
  });

  afterEach(() => world.cleanup());

  const find = (name, path, extra) =>
    resolveProgram(name, world.context({ env: { PATH: path }, ...extra }));

  for (const platform of testPlatforms) {
    test(`relative, empty and workspace PATH entries are never searched on ${platform}`, () => {
      world.write("ws/bin/gh", "");
      world.write("ws/bin/gh.exe", "");
      const inside = join(world.workspace, "bin");
      const skipped = pathList(platform, "", ".", "bin", "", inside);
      const result = find("gh", skipped, { platform });
      assert.match(result.reason, /not found/);
      const both = pathList(platform, inside, world.bin);
      const next = find("gh", both, { platform });
      const program = platform === "win32" ? "gh.exe" : "gh";
      assert.equal(next.file, join(world.bin, program));
      const env = { PATH: pathList(platform, ".", inside, world.bin) };
      assert.equal(checkEnv(world.context({ env, platform })).PATH, world.bin);
    });
  }

  test("a link into the workspace is refused", posixOnly, () => {
    const target = world.write("ws/bin/real", "");
    mkdirSync(world.box.path("linked"));
    world.link(target, "linked/gh");
    const result = find("gh", `${world.box.path("linked")}:${world.bin}`);
    assert.match(result.reason, /link into the workspace/);
  });

  test("a PATH entry that links into the workspace", posixOnly, () => {
    world.write("ws/bin/gh", "");
    world.link(join(world.workspace, "bin"), "shortcut");
    const result = find("gh", world.box.path("shortcut"));
    assert.match(result.reason, /not found/);
  });

  test("a file that cannot be run, or a path as a name", posixOnly, () => {
    mkdirSync(world.box.path("plain"));
    world.write("plain/gh", "", 0o644);
    assert.equal(find("gh", world.box.path("plain")).ok, false);
    assert.equal(find("../bin/gh", world.bin).ok, false);
  });

  const windows = [
    ["gh.exe", null],
    ["gh.cmd", /a batch file \(\.cmd\)/],
    ["gh.bat", /a batch file \(\.bat\)/],
  ];
  for (const [file, reason] of windows) {
    test(`on Windows ${file}`, () => {
      mkdirSync(world.box.path("win"));
      world.write(`win/${file}`, "");
      const result = find("gh", world.box.path("win"), { platform: "win32" });
      assert.equal(result.ok, reason === null);
      if (reason !== null) assert.match(result.reason, reason);
    });
  }
});

describe("running a check", () => {
  let world;

  beforeEach(() => {
    world = makeRequirementWorld();
  });

  afterEach(() => world.cleanup());

  const script = (body) => world.write("bin/probe", `#!/bin/sh\n${body}\n`);
  const run = (file, extra) =>
    runProgram(file, ["--version"], {
      env: {
        PATH: "/usr/bin:/bin",
        HOME: world.home,
        GITHUB_TOKEN: "t",
        HTTPS_PROXY: "p",
      },
      platform: process.platform,
      workspace: world.workspace,
      ...extra,
    });
  const alive = (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  async function assertGone(pidFile) {
    const pid = Number(readFileSync(pidFile, "utf8"));
    for (let tries = 0; tries < 50 && alive(pid); tries += 1) await sleep(100);
    assert.equal(alive(pid), false);
  }

  test("a real program sees a trimmed environment", posixOnly, async () => {
    const file = script(
      'echo "probe 3.2.1 $1"; /usr/bin/env; pwd; read line || echo closed',
    );
    const result = await run(file);
    assert.equal(result.status, 0);
    assert.match(result.output, /probe 3\.2\.1 --version/);
    assert.match(result.output, /^HOME=/m);
    assert.doesNotMatch(result.output, /GITHUB_TOKEN|HTTPS_PROXY/);
    assert.match(result.output, /mca-check-/);
    assert.match(result.output, /closed/);
  });

  const stuck = [
    ["hangs with a child", "wait", { timeoutMs: 500 }, true],
    ["leaves a child running", "echo 1.0.0", {}, false],
  ];
  for (const [name, after, extra, timedOut] of stuck) {
    test(`a program that ${name} is ended`, posixOnly, async () => {
      const pidFile = world.box.path("pid");
      const file = script(`sleep 30 &\necho $! > "${pidFile}"\n${after}`);
      const result = await run(file, extra);
      assert.equal(result.timedOut, timedOut);
      await assertGone(pidFile);
    });
  }

  test("endless output is capped and stopped", posixOnly, async () => {
    const file = script("exec /usr/bin/yes 1.0.0");
    const result = await run(file, { timeoutMs: 500 });
    assert.equal(result.timedOut, true);
    assert.equal(result.output.length, OUTPUT_LIMIT);
  });

  test("a program that cannot start", async () => {
    const result = await run(world.box.path("absent"));
    assert.equal(result.failed, true);
  });

  test("a check that never answers is unmet", async () => {
    const hanging = makeRequirementWorld({ "gh --version": { hang: true } });
    try {
      const result = await checkRequirement(
        tool(),
        hanging.context({ timeoutMs: 20 }),
      );
      assert.match(result.reason, /did not finish within 0\.02 s/);
      const [{ options }] = hanging.spawn.calls;
      assert.equal(options.shell, false);
      assert.deepEqual(options.stdio, ["ignore", "pipe", "pipe"]);
    } finally {
      hanging.cleanup();
    }
  });
});

describe("settling several plugins", () => {
  let world;
  let signedIn;

  beforeEach(() => {
    signedIn = false;
    world = makeRequirementWorld({
      "gh --version": { stdout: "2.50.0" },
      "gh auth status": () => ({ code: signedIn ? 0 : 1 }),
    });
  });

  afterEach(() => world.cleanup());

  const two = [
    plugin([auth({ help: { any: { command: "gh auth login" } } })]),
    plugin([tool()], { name: "other" }),
  ];
  const settle = (plugins, ui) =>
    settleRequirements(plugins, world.context({ ui }));
  const names = (list) => list.map((item) => item.name);

  test("re-check turns a requirement met", async () => {
    const ui = scriptedUi([
      () => {
        signedIn = true;
        return "r";
      },
    ]);
    const result = await settle(two, ui);
    assert.equal(result.outcome, "settled");
    assert.deepEqual(names(result.ready), ["example", "other"]);
    assert.deepEqual(ui.asked, [CHOICE_QUESTION]);
    assert.ok(ui.said.includes("  example says, run: gh auth login"));
  });

  const answers = [
    ["skip drops one plugin", ["s"], "settled", ["other"], ["example"]],
    ["cancel stops all", ["c"], "cancelled", [], []],
    ["no usable answer cancels", ["", "x", ""], "cancelled", [], []],
  ];
  for (const [name, replies, outcome, ready, skipped] of answers) {
    test(name, async () => {
      const result = await settle(two, scriptedUi(replies));
      assert.equal(result.outcome, outcome);
      assert.deepEqual(names(result.ready), ready);
      assert.deepEqual(names(result.skipped), skipped);
    });
  }

  const modes = [
    ["a named plugin refuses", true, "refused", [], ["example"], []],
    [
      "a pre-ticked one is skipped",
      false,
      "settled",
      ["other"],
      [],
      ["example"],
    ],
  ];
  for (const [name, named, outcome, ready, refused, skipped] of modes) {
    test(`without a person, ${name}`, async () => {
      const [first, second] = two;
      const result = await settle([{ ...first, named }, second], null);
      assert.equal(result.outcome, outcome);
      assert.deepEqual(names(result.ready), ready);
      assert.deepEqual(names(result.refused), refused);
      assert.deepEqual(names(result.skipped), skipped);
    });
  }

  test("every missing requirement is listed", async () => {
    const found = await findUnmet(
      plugin([setting("topic", "slug"), auth(), mcp()]),
      world.context(),
    );
    assert.deepEqual(
      found.map((item) => item.label),
      ["setting topic", "gh sign-in", "sign-in for connector example-http"],
    );
    assert.deepEqual(
      (
        await findUnmet(plugin([auth(), mcp()]), world.context(), {
          kinds: ["tool", "config"],
        })
      ).length,
      0,
    );
  });

  test("config is asked first and steers when", async () => {
    const requires = [
      tool({ name: "absent", when: { config: "mode", is: "two" } }),
      choice,
      mcp({ when: { config: "mode", is: "one" } }),
    ];
    const ui = scriptedUi(["nope", "r", "one", "r"]);
    const result = await settle([plugin(requires)], ui);
    assert.deepEqual(result.ready, [
      { name: "example", values: { mode: "one" } },
    ]);
    assert.equal(ui.asked[0], "example: Which mode? (one, two)");
    assert.equal(world.spawn.calls.length, 0);
  });

  test("a preset value is used without asking", async () => {
    const ui = scriptedUi([]);
    const preset = plugin([choice], { values: { mode: "two", other: "x" } });
    const result = await settle([preset], ui);
    assert.deepEqual(result.ready[0].values, { mode: "two" });
    assert.deepEqual(ui.asked, []);
  });

  test("a value for a setting that does not apply is dropped", async () => {
    const requires = [
      choice,
      setting("extra", "slug", { when: { config: "mode", is: "two" } }),
    ];
    const values = { mode: "one", extra: "x" };
    const result = await settle([plugin(requires, { values })], null);
    assert.deepEqual(result.ready[0].values, { mode: "one" });
  });
});

describe("the per-user config file", () => {
  let world;
  let options;
  let path;

  beforeEach(() => {
    world = makeRequirementWorld();
    options = {
      homedir: world.home,
      platform: process.platform,
      workspace: world.workspace,
      env: {},
    };
    path = pluginConfigPath("example", options);
  });

  afterEach(() => world.cleanup());

  const save = (values, extra) =>
    stagePluginConfig("example", values, { ...options, ...extra }).commit();
  const prepare = (text) => {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeFileSync(path, text);
  };

  test("it lives under the home folder or APPDATA", () => {
    const at = { homedir: world.home, env: {} };
    assert.equal(
      pluginConfigPath("example", { ...at, platform: "linux" }),
      join(world.home, ".config", "mca", "example.json"),
    );
    assert.equal(
      pluginConfigPath("example", { ...at, platform: "win32" }),
      join(world.home, "AppData", "Roaming", "mca", "example.json"),
    );
    const env = { APPDATA: world.box.path("roaming") };
    assert.equal(
      pluginConfigPath("example", { ...at, env, platform: "win32" }),
      join(env.APPDATA, "mca", "example.json"),
    );
  });

  test("nothing is written until commit", () => {
    const staged = stagePluginConfig("example", { topic: "a" }, options);
    assert.equal(existsSync(path), false);
    staged.discard();
    assert.equal(existsSync(`${path}.${process.pid}.tmp`), false);
  });

  test("values are merged into a private file", posixOnly, () => {
    prepare('{"own": 1, "topic": "old", "__proto__": {"polluted": true}}');
    save({ topic: "new" });
    assert.equal(statSync(path).mode & 0o777, 0o600);
    const { values } = readPluginConfig("example", options);
    assert.equal(values.topic, "new");
    assert.equal(values.own, 1);
    assert.equal({}.polluted, undefined);
  });

  const broken = [
    ["a list", "[1]", /not a JSON object/],
    ["not JSON", "{", /not a JSON object/],
    ["a huge file", `"${"x".repeat(70_000)}"`, /too large/],
  ];
  for (const [name, text, reason] of broken) {
    test(`${name} is left alone`, () => {
      prepare(text);
      assert.throws(() => save({ topic: "a" }), reason);
      assert.equal(readFileSync(path, "utf8"), text);
    });
  }

  test("a config file that is a link", posixOnly, () => {
    const target = world.write("elsewhere.json", "{}", 0o600);
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    world.link(target, join("home", ".config", "mca", "example.json"));
    assert.throws(() => save({ topic: "a" }), /link or not a regular file/);
    assert.equal(readFileSync(target, "utf8"), "{}");
    assert.ok(lstatSync(path).isSymbolicLink());
  });

  test("a config folder that is a link", posixOnly, () => {
    const target = world.box.mkdir("elsewhere");
    mkdirSync(join(world.home, ".config"));
    world.link(target, join("home", ".config", "mca"));
    assert.throws(() => save({ topic: "a" }), /is a link or not a folder/);
    assert.equal(existsSync(join(target, "example.json")), false);
  });

  test("a config folder inside the workspace", () => {
    const homedir = world.workspace;
    assert.throws(
      () => save({ topic: "a" }, { homedir }),
      /inside the workspace/,
    );
    assert.equal(existsSync(join(homedir, ".config")), false);
  });
});
