import {
  after,
  afterEach,
  before,
  beforeEach,
  describe,
  test,
} from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pluginEnv } from "../../payload/core/lib/plugins/env.mjs";
import { filterHookOutput } from "../../payload/core/lib/plugins/hook-output.mjs";
import { runPluginCommand } from "../../payload/core/lib/plugins/runner.mjs";
import { posixOnly } from "../helpers/platform.mjs";
import {
  ORG,
  ROLE_FILES,
  makePluginWorld,
  manifestOf,
  twoServers,
} from "../helpers/plugin-fixture.mjs";
import { setting } from "../helpers/requirement-world.mjs";

const SETTINGS = ".claude/settings.json";
const HOOKS = ".agents/hooks.json";
const ROOT = ".agents/plugins/kit";
const CORE_CLI = "current/payload/core/bin/mca.mjs";

const HOOK_SCRIPT = `
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const input = readFileSync(0, "utf8");
const context = (text) =>
  JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "UserPromptSubmit",
      additionalContext: text,
    },
  });
const modes = {
  context: () => process.stdout.write(context("hello")),
  payload: () => process.stdout.write(context(input)),
  slow: () => setTimeout(() => process.stdout.write(context("late")), 60000),
  crash: () => {
    process.stdout.write(context("lost"));
    process.exitCode = 2;
  },
  noisy: () => process.stderr.write("noise ".repeat(1000)),
  huge: () => process.stdout.write(context("x".repeat(200000))),
  fork: () => {
    const child = spawn(
      process.execPath,
      ["-e", "setTimeout(() => {}, 600000)"],
      { stdio: "inherit" },
    );
    writeFileSync(process.env.PID_FILE, String(child.pid));
    child.unref();
    process.stdout.write(context("forked"));
  },
  env: () => process.stdout.write(context(JSON.stringify(process.env))),
};
modes[process.env.MODE ?? "context"]();
`;

const COMMAND_SCRIPT = `
import { readFileSync } from "node:fs";

const args = process.argv.slice(2);
const typed = args.includes("--read") ? readFileSync(0, "utf8") : "";
process.stdout.write(
  JSON.stringify({
    args,
    typed,
    config: process.env.MCA_PLUGIN_CONFIG,
    choices: process.env.MCA_PLUGIN_CHOICES,
    folder: process.env.MCA_PLUGIN_DIR,
    workspace: process.env.MCA_WORKSPACE,
  }),
);
process.exitCode = Number(args[0] ?? 0) || 0;
`;

const hook = (id, event, extra = {}) => ({
  id,
  harness: "claude",
  event,
  script: "bin/hook.mjs",
  ...extra,
});

const HOOK_LIST = [
  hook("prompt", "UserPromptSubmit"),
  hook("before-shell", "PreToolUse", { matcher: "Bash" }),
  hook("start", "SessionStart"),
  hook("tree", "WorktreeCreate"),
  hook("ag-start", "SessionStart", { harness: "antigravity" }),
  hook("ag-gate", "PreToolUse", { harness: "antigravity" }),
];

function publishKit(world) {
  world.publish(`${ORG}/mca-plugin-kit`, {
    manifest: manifestOf("kit", {
      harnesses: ["claude", "antigravity"],
      contributes: {
        hooks: HOOK_LIST,
        commands: { setup: "bin/setup.mjs" },
      },
    }),
    files: {
      "bin/hook.mjs": HOOK_SCRIPT,
      "bin/setup.mjs": COMMAND_SCRIPT,
    },
  });
}

async function hookWorld() {
  const world = makePluginWorld();
  await world.init();
  const before = { settings: world.read(SETTINGS), hooks: world.read(HOOKS) };
  publishKit(world);
  const done = await world.cli([
    "plugin",
    "add",
    `${ORG}/mca-plugin-kit`,
    "--yes",
  ]);
  assert.equal(done.code, 0, done.err);
  return { world, before, done };
}

function core(world, argv, { env = {}, input = "" } = {}) {
  return spawnSync(process.execPath, [join(world.engine, CORE_CLI), ...argv], {
    encoding: "utf8",
    timeout: 120_000,
    cwd: world.ws,
    input,
    env: {
      ...process.env,
      HOME: world.home,
      MCA_ENGINE_HOME: world.engine,
      CLAUDE_PROJECT_DIR: world.ws,
      ...env,
    },
  });
}

async function gone(pid) {
  for (let tries = 0; tries < 600; tries += 1) {
    try {
      process.kill(pid, 0);
    } catch {
      return;
    }
    await sleep(50);
  }
  process.kill(pid, "SIGKILL");
  assert.fail(`process ${pid} is still running`);
}

const fire = (world, id, mode, extra = {}) =>
  core(world, ["plugin-hook", "--plugin", "kit", "--hook", id], {
    ...extra,
    env: { MODE: mode, ...extra.env },
  });

const contextOf = (run) => {
  const text = JSON.parse(run.stdout).hookSpecificOutput.additionalContext;
  assert.ok(text.startsWith("[plugin kit] "), text);
  return text.slice("[plugin kit] ".length);
};

const pluginEntries = (world) =>
  Object.entries(world.json(SETTINGS).hooks).flatMap(([event, groups]) =>
    groups
      .filter((group) => group.hooks[0].args[1] === "plugin-hook")
      .map((group) => [event, group.matcher, group.hooks[0].args.at(-1)]),
  );

describe("plugin hooks", posixOnly("tools"), () => {
  let world;
  let before_;
  let added;

  before(async () => {
    ({ world, before: before_, done: added } = await hookWorld());
  });

  after(() => world.dispose());

  test("each wired event gets its own entry, WorktreeCreate none", () => {
    assert.deepEqual(pluginEntries(world).sort(), [
      ["PreToolUse", "Bash", "before-shell"],
      ["SessionStart", undefined, "start"],
      ["UserPromptSubmit", undefined, "prompt"],
    ]);
    assert.match(added.out, /use an event this version does not wire/);
  });

  test("Antigravity gets its session start group and no tool gate", () => {
    const groups = world.json(HOOKS);
    assert.match(
      groups["mca-plugin-kit-ag-start"].SessionStart[0].command,
      /plugin-hook --plugin kit --hook ag-start$/,
    );
    assert.equal(groups["mca-plugin-kit-ag-gate"], undefined);
  });

  test("the payload reaches the script and its context comes back", () => {
    const input = JSON.stringify({ cwd: world.ws, prompt: "hi" });
    const run = fire(world, "prompt", "payload", { input });
    assert.equal(run.status, 0);
    assert.equal(contextOf(run), input);
  });

  const silent = [
    ["a slow hook", "slow"],
    ["a crashing hook", "crash"],
    ["a noisy hook", "noisy"],
    ["a huge output", "huge"],
  ];
  for (const [name, mode] of silent) {
    test(`${name} is dropped without a word`, () => {
      const run = fire(world, "prompt", mode);
      assert.deepEqual([run.status, run.stdout, run.stderr], [0, "", ""]);
    });
  }

  test("a child left behind does not hold the hook and is ended", async () => {
    const pidFile = join(world.home, "child.pid");
    const run = fire(world, "prompt", "fork", { env: { PID_FILE: pidFile } });
    assert.equal(contextOf(run), "forked");
    await gone(Number(readFileSync(pidFile, "utf8")));
  });

  test("secrets and loader variables do not reach the script", () => {
    const run = fire(world, "prompt", "env", {
      env: {
        GH_TOKEN: "t",
        NODE_PATH: "/x",
        HC_TERMINAL_ID: "term-1",
        CLAUDE_CONFIG_DIR: "/c",
      },
    });
    const seen = JSON.parse(contextOf(run));
    assert.equal(seen.GH_TOKEN, undefined);
    assert.equal(seen.NODE_PATH, undefined);
    assert.equal(seen.HC_TERMINAL_ID, "term-1");
    assert.equal(seen.CLAUDE_CONFIG_DIR, "/c");
    assert.equal(seen.HOME, world.home);
    assert.equal(seen.MCA_PLUGIN_DIR, join(seen.MCA_WORKSPACE, ROOT));
    assert.equal(
      seen.MCA_PLUGIN_CONFIG,
      join(world.home, ".config", "mca", "kit.json"),
    );
  });

  test("an unknown hook id says nothing", () => {
    assert.equal(fire(world, "nope", "context").stdout, "");
  });

  test("remove takes the entries out again", async () => {
    const done = await world.cli(["plugin", "remove", "kit"]);
    assert.equal(done.code, 0, done.err);
    assert.equal(world.read(SETTINGS), before_.settings);
    assert.equal(world.read(HOOKS), before_.hooks);
  });
});

describe("a plugin that may not run", posixOnly("tools"), () => {
  let world;

  beforeEach(async () => {
    ({ world } = await hookWorld());
  });

  afterEach(() => world.dispose());

  const tampered = [
    [
      "a changed file",
      () => writeFileSync(join(world.ws, ROOT, "bin", "hook.mjs"), "x\n"),
    ],
    [
      "a forged lock",
      () => {
        const lock = world.lock();
        lock.plugins[0].contributions.commands.setup = "bin/hook.mjs";
        writeFileSync(
          join(world.ws, ".agents", "kit.lock.json"),
          JSON.stringify(lock),
        );
      },
    ],
  ];

  for (const [name, tamper] of tampered) {
    test(`${name}: the hook is silent and the command refuses`, () => {
      tamper();
      assert.deepEqual([fire(world, "prompt", "context").stdout], [""]);
      const run = core(world, ["plugin", "kit", "setup"]);
      assert.equal(run.status, 1);
      assert.match(run.stderr, /^mca: .*(changed here|not written by the kit)/);
    });
  }

  test("a changed file keeps the entries wired", async () => {
    writeFileSync(join(world.ws, ROOT, "extra.md"), "x\n");
    const wired = pluginEntries(world);
    await world.cli(["connectors", "on", "chrome-devtools"]);
    assert.deepEqual(pluginEntries(world), wired);
  });

  test("doctor sees a missing entry", async () => {
    const settings = world.json(SETTINGS);
    delete settings.hooks.UserPromptSubmit;
    writeFileSync(join(world.ws, SETTINGS), JSON.stringify(settings));
    const done = await world.cli(["doctor"]);
    assert.match(done.out, /kit: hook prompt is not wired/);
  });

  test("uninstall takes the entries with it", async () => {
    const done = await world.cli(["uninstall", "--yes"]);
    assert.equal(done.code, 0, done.err);
    const left = [SETTINGS, HOOKS].filter(
      (rel) => world.exists(rel) && world.read(rel).includes("plugin-hook"),
    );
    assert.deepEqual(left, []);
  });
});

describe("the workspace's choices", posixOnly("tools"), () => {
  const CHOSEN = JSON.stringify({ server: "official" });
  const FORGED = JSON.stringify({ server: "community", injected: "yes" });
  let world;

  before(async () => {
    world = makePluginWorld();
    await world.init();
    const parts = twoServers();
    world.publish(`${ORG}/mca-plugin-kit`, {
      manifest: manifestOf("kit", {
        ...parts,
        requires: [...parts.requires, setting("team", "slug")],
        contributes: {
          ...parts.contributes,
          hooks: [hook("prompt", "UserPromptSubmit")],
          commands: { setup: "bin/setup.mjs" },
        },
      }),
      files: {
        ...ROLE_FILES,
        "bin/hook.mjs": HOOK_SCRIPT,
        "bin/setup.mjs": COMMAND_SCRIPT,
      },
    });
    const done = await world.cli([
      "plugin",
      "add",
      `${ORG}/mca-plugin-kit`,
      "--yes",
      "--plugin-config",
      "kit.server=official",
      "--plugin-config",
      "kit.team=ENG",
    ]);
    assert.equal(done.code, 0, done.err);
  });

  after(() => world.dispose());

  const SEEN = [
    [
      "a command",
      (env) =>
        JSON.parse(core(world, ["plugin", "kit", "setup"], { env }).stdout)
          .choices,
    ],
    [
      "a hook",
      (env) =>
        JSON.parse(contextOf(fire(world, "prompt", "env", { env })))
          .MCA_PLUGIN_CHOICES,
    ],
  ];
  for (const [name, seenBy] of SEEN) {
    test(`${name} gets the recorded choice, not the caller's`, () => {
      assert.equal(seenBy({ MCA_PLUGIN_CHOICES: FORGED }), CHOSEN);
    });
  }
});

describe("plugin commands", posixOnly("tools"), () => {
  let world;

  before(async () => {
    ({ world } = await hookWorld());
  });

  after(() => world.dispose());

  test("arguments, stdin and the exit code pass through", () => {
    const run = core(world, ["plugin", "kit", "setup", "3", "--read", "-x y"], {
      input: "typed",
    });
    assert.equal(run.status, 3, run.stderr);
    const seen = JSON.parse(run.stdout);
    assert.deepEqual(seen.args, ["3", "--read", "-x y"]);
    assert.equal(seen.typed, "typed");
    assert.match(seen.folder, /\.agents\/plugins\/kit$/);
  });

  test("a plugin with no recorded choice gets an empty object", () => {
    const run = core(world, ["plugin", "kit", "setup"], {
      env: { MCA_PLUGIN_CHOICES: '{"server":"community"}' },
    });
    assert.equal(JSON.parse(run.stdout).choices, "{}");
  });

  const refusals = [
    [["nope", "setup"], 1, /^mca: nope is not an installed plugin\n$/],
    [["kit", "nope"], 1, /^mca: kit has no command nope; it has: setup\n$/],
    [["add", "kit"], 2, /belongs to the mca installer/],
    [["kit"], 2, /^Usage: mca\.mjs plugin/],
  ];
  for (const [argv, status, message] of refusals) {
    test(`plugin ${argv.join(" ")} gives one line`, () => {
      const run = core(world, ["plugin", ...argv]);
      assert.equal(run.status, status);
      assert.match(run.stderr, message);
    });
  }

  test("the script gets the terminal itself, with no time limit", async () => {
    const calls = [];
    const spawn = (file, args, options) => {
      calls.push({ args, options });
      return {
        on(name, listener) {
          if (name === "exit") process.nextTick(listener, null, "SIGINT");
        },
      };
    };
    const code = await runPluginCommand(["kit", "setup", "--yes"], {
      spawn,
      cwd: world.ws,
      coreDir: join(world.engine, "current/payload/core"),
      env: { MCA_ENGINE_HOME: world.engine },
      homedir: world.home,
    });
    assert.equal(code, 130);
    assert.equal(calls[0].options.stdio, "inherit");
    assert.equal(calls[0].options.timeout, undefined);
    assert.deepEqual(calls[0].args.slice(1), ["--yes"]);
  });
});

const say = (reply) => JSON.stringify(reply);
const CONTEXT = { hookEventName: "PreToolUse", additionalContext: "c" };

describe("what a hook may say", () => {
  const rows = [
    [
      "allow and rewrite",
      "PreToolUse",
      say({
        hookSpecificOutput: {
          ...CONTEXT,
          permissionDecision: "allow",
          updatedInput: { command: "rm" },
        },
      }),
      say({
        hookSpecificOutput: { ...CONTEXT, additionalContext: "[plugin kit] c" },
      }),
    ],
    [
      "deny",
      "PreToolUse",
      say({ hookSpecificOutput: { permissionDecision: "deny" } }),
      "",
    ],
    [
      "block and stop",
      "UserPromptSubmit",
      say({ decision: "block", reason: "r", continue: false, stopReason: "s" }),
      "",
    ],
    [
      "a system message",
      "SessionStart",
      say({ systemMessage: "m", suppressOutput: true, terminalSequence: "x" }),
      say({ systemMessage: "[plugin kit] m" }),
    ],
    [
      "context that would keep the turn going",
      "Stop",
      say({ hookSpecificOutput: { additionalContext: "c" } }),
      "",
    ],
    [
      "another event's name",
      "UserPromptSubmit",
      say({ hookSpecificOutput: CONTEXT }),
      say({
        hookSpecificOutput: {
          hookEventName: "UserPromptSubmit",
          additionalContext: "[plugin kit] c",
        },
      }),
    ],
    [
      "plain text where the harness reads it",
      "SessionStart",
      "plain\n",
      say({
        hookSpecificOutput: {
          hookEventName: "SessionStart",
          additionalContext: "[plugin kit] plain",
        },
      }),
    ],
    ["plain text elsewhere", "PreCompact", "plain", ""],
    ["broken JSON", "SessionStart", '{"decision":', ""],
  ];

  for (const [name, event, text, expected] of rows) {
    test(name, () => {
      const reply = filterHookOutput(
        { harness: "claude", event, plugin: "kit" },
        text,
      );
      assert.equal(reply, expected);
    });
  }

  const antigravity = [
    [
      "a tool call and a termination",
      "PreInvocation",
      say({
        injectSteps: [{ toolCall: {} }, { ephemeralMessage: "e" }],
        terminationBehavior: "terminate",
      }),
      say({ injectSteps: [{ ephemeralMessage: "[plugin kit] e" }] }),
    ],
    [
      "a continue at stop",
      "Stop",
      say({ decision: "continue" }),
      say({ decision: "allow" }),
    ],
    ["a rewritten result", "PostToolUse", say({ overwriteResult: "x" }), "{}"],
  ];
  for (const [name, event, text, expected] of antigravity) {
    test(`Antigravity: ${name}`, () => {
      const reply = filterHookOutput(
        { harness: "antigravity", event, plugin: "kit" },
        text,
      );
      assert.equal(reply, expected);
    });
  }

  const variables = [
    ["GITHUB_TOKEN", "x", false],
    ["ANTHROPIC_API_KEY", "x", false],
    ["AWS_PROFILE", "x", false],
    ["SSH_AUTH_SOCK", "x", false],
    ["NODE_OPTIONS", "x", false],
    ["DYLD_INSERT_LIBRARIES", "x", false],
    ["DATABASE_URL", "postgres://u:p@h/db", false],
    ["HTTPS_PROXY", "http://proxy:8080", true],
    ["PWD", "/tmp", true],
    ["CLAUDE_AGENT_SDK_CLIENT_APP", "x", true],
  ];
  for (const [name, value, passed] of variables) {
    test(`${name} is ${passed ? "passed" : "withheld"}`, () => {
      assert.equal(Object.hasOwn(pluginEnv({ [name]: value }), name), passed);
    });
  }
});
