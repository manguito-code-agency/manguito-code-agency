import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { clonePackage, makeWorld } from "../helpers/mca-fixture.mjs";
import {
  editJson,
  fixtureJson,
  fixtureText,
  kitHooks,
  quiet,
} from "../helpers/config-fixture.mjs";
import { claudeHooks } from "../../payload/core/lib/compiler/hooks/claude.mjs";
import { fakeClaude } from "../helpers/fake-claude.mjs";
import { jsonText, posixOnly } from "../helpers/platform.mjs";

const claudeEvents = [
  "PreToolUse",
  "PostToolUse",
  "UserPromptSubmit",
  "Stop",
  "SessionStart",
];

let world;

beforeEach(() => {
  world = makeWorld();
});

afterEach(() => world.cleanup());

function kitCounts(settings) {
  return claudeEvents.map((event) => kitHooks(settings, event).length);
}

function runEngine(args, { cwd = world.ws, extraEnv = {}, input } = {}) {
  return spawnSync(args[0], args.slice(1), {
    cwd,
    input,
    encoding: "utf8",
    env: {
      PATH: process.env.PATH,
      HOME: world.home,
      MCA_ENGINE_HOME: world.engine,
      MCA_HOOKS_DIR: join(world.home, "queue"),
      ...extraEnv,
    },
  });
}

test("Claude hook entries are generated exactly", async () => {
  await world.mca(quiet);
  assert.deepEqual(
    world.json(".claude/settings.json").hooks,
    fixtureJson("claude-hooks.json"),
  );
});

const onFailureTable = [
  ["an older release", "2.1.294", undefined],
  ["the minimum release", "2.1.295", "block"],
  ["a newer release", "2.1.326", "block"],
  ["no detected release", null, undefined],
];

for (const [name, claudeVersion, expected] of onFailureTable) {
  test(`onFailure is written on the PreToolUse entry only for a supporting release: ${name}`, () => {
    const hooks = claudeHooks({ claudeVersion });
    assert.equal(hooks.PreToolUse[0].hooks[0].onFailure, expected);
    for (const event of claudeEvents.filter((e) => e !== "PreToolUse")) {
      assert.equal(hooks[event][0].hooks[0].onFailure, undefined);
    }
  });
}

test(
  "init writes onFailure when Claude Code supports it, upgrade keeps it, and an older release drops it",
  posixOnly("the fake claude is a shell script"),
  async () => {
    const supported = fakeClaude(world.box, "2.1.326 (Claude Code)");
    await world.mca(quiet, { pathOptions: { pathEnv: supported } });
    const entry = () =>
      world.json(".claude/settings.json").hooks.PreToolUse[0].hooks[0];
    assert.equal(entry().onFailure, "block");
    await world.mca(["upgrade"], {
      pathOptions: { pathEnv: supported },
    });
    assert.equal(entry().onFailure, "block");
    await world.mca(["permissions", "on"], {
      pathOptions: { pathEnv: supported },
    });
    assert.equal(entry().onFailure, "block");
    const older = fakeClaude(world.box, "2.1.100 (Claude Code)", "older-bin");
    await world.mca(["upgrade"], {
      pathOptions: { pathEnv: older },
    });
    assert.equal(entry().onFailure, undefined);
  },
);

test("Antigravity hooks.json is generated exactly and stays byte-stable across re-init and upgrade", async () => {
  await world.mca(quiet);
  assert.deepEqual(world.json(".agents/hooks.json"), {
    ...fixtureJson("antigravity-hooks.json"),
    helpers: {
      planner: ["explorer", "researcher"],
      "ui-design-specialist": ["copywriter"],
    },
  });
  const first = world.read(".agents/hooks.json");
  await world.mca(quiet);
  assert.equal(world.read(".agents/hooks.json"), first);
  const pkg = clonePackage(world.box, { version: "9.9.9" });
  const upgraded = await world.mca(["upgrade"], { packageRoot: pkg });
  assert.equal(upgraded.code, 0, upgraded.err);
  assert.equal(world.read(".agents/hooks.json"), first);
});

test("user hooks and keys survive; kit entries are added once and never duplicated", async () => {
  const mine = fixtureText("user-settings.json");
  world.box.write("ws/.claude/settings.json", mine);
  await world.mca(quiet);
  const merged = world.json(".claude/settings.json");
  assert.deepEqual(
    merged.hooks.Notification,
    JSON.parse(mine).hooks.Notification,
  );
  assert.deepEqual(
    merged.hooks.PreToolUse[0],
    JSON.parse(mine).hooks.PreToolUse[0],
  );
  assert.equal(merged.hooks.PreToolUse.length, 2);
  assert.deepEqual(kitCounts(merged), [1, 1, 1, 1, 1]);
  const settled = world.read(".claude/settings.json");
  await world.mca(quiet);
  await world.mca(["connectors", "on", "chrome-devtools"]);
  await world.mca(["connectors", "off", "chrome-devtools"]);
  assert.equal(world.read(".claude/settings.json"), settled);
});

test("a user entry added after install keeps its place and the kit entry stays single", async () => {
  await world.mca(quiet);
  editJson(world, ".claude/settings.json", (settings) => {
    settings.hooks.PreToolUse.push({
      hooks: [{ type: "command", command: "node ./late.mjs" }],
    });
  });
  await world.mca(quiet);
  const list = world.json(".claude/settings.json").hooks.PreToolUse;
  assert.equal(list.length, 2);
  assert.equal(list[0].hooks[0].args.at(-1), "pre-tool");
  assert.equal(list[1].hooks[0].command, "node ./late.mjs");
});

test("hooks.json keeps user groups and uninstall removes only the kit groups", async () => {
  const mine = fixtureText("user-hooks.json");
  world.box.write("ws/.agents/hooks.json", mine);
  await world.mca(quiet);
  const merged = world.json(".agents/hooks.json");
  assert.deepEqual(merged["mine-stop"], JSON.parse(mine)["mine-stop"]);
  assert.equal(Object.keys(merged).length, 7);
  await world.mca(["uninstall", "--yes"]);
  assert.equal(world.read(".agents/hooks.json"), mine);
});

test("uninstall removes kit hooks but keeps user edits made after install", async () => {
  await world.mca(quiet);
  editJson(world, ".claude/settings.json", (settings) => {
    settings.hooks.Notification = [
      { hooks: [{ type: "command", command: "x" }] },
    ];
    settings.model = "opus";
  });
  await world.mca(["uninstall", "--yes"]);
  assert.deepEqual(world.json(".claude/settings.json"), {
    hooks: { Notification: [{ hooks: [{ type: "command", command: "x" }] }] },
    model: "opus",
  });
});

test("doctor flags a missing kit hook entry in each harness config", async () => {
  await world.mca(quiet);
  const healthy = await world.mca(["doctor"]);
  assert.match(healthy.out, /^OK {3}hooks-claude:/m);
  assert.match(healthy.out, /^OK {3}hooks-antigravity:/m);
  editJson(world, ".claude/settings.json", (settings) => {
    delete settings.hooks.Stop;
  });
  editJson(world, ".agents/hooks.json", (hooks) => {
    delete hooks["mca-prompt"];
  });
  const broken = await world.mca(["doctor"]);
  assert.equal(broken.code, 1);
  assert.match(broken.out, /^FAIL hooks-claude:.*Stop/m);
  assert.match(
    broken.out,
    /^FAIL hooks-antigravity:.*mca-prompt\.PreInvocation/m,
  );
});

test("doctor flags a pre-tool matcher that lacks the mcp tools", async () => {
  await world.mca(quiet);
  editJson(world, ".claude/settings.json", (settings) => {
    const group = settings.hooks.PreToolUse[0];
    group.matcher = group.matcher.replace("|mcp__.*", "");
  });
  const broken = await world.mca(["doctor"]);
  assert.equal(broken.code, 1);
  assert.match(broken.out, /^FAIL hooks-claude:.*PreToolUse/m);
});

test("doctor flags a stale memory lock and an index older than its entries", async () => {
  await world.mca(quiet);
  world.box.write(
    "ws/.agents/memory/.lock",
    JSON.stringify({ pid: 1, host: "other", token: "t", createdAt: 0 }),
  );
  const stale = await world.mca(["doctor"]);
  assert.match(stale.out, /^WARN memory:.*stale .*\.lock/m);
  world.box.write(
    "ws/.agents/memory/entries/note.md",
    "---\nname: note\n---\n",
  );
  const older = await world.mca(["doctor"]);
  assert.match(older.out, /^WARN memory:.*MEMORY\.md is older/m);
});

test("mca.mjs doctor runs from the workspace without mca", async () => {
  await world.mca(quiet);
  const run = runEngine([
    process.execPath,
    ".agents/core/bin/mca.mjs",
    "doctor",
  ]);
  assert.equal(run.status, 0, run.stdout + run.stderr);
  for (const id of [
    "hooks-claude",
    "hooks-antigravity",
    "auto-memory",
    "memory",
    "links",
  ]) {
    assert.match(run.stdout, new RegExp(`^OK {3}${id}:`, "m"));
  }
  editJson(world, ".claude/settings.json", (settings) => {
    delete settings.hooks.SessionStart;
  });
  const broken = runEngine([
    process.execPath,
    ".agents/core/bin/mca.mjs",
    "doctor",
  ]);
  assert.equal(broken.status, 1);
  assert.match(broken.stdout, /^FAIL hooks-claude:.*SessionStart/m);
});

test("the generated Claude exec-form hook denies a recorded force push to main", async () => {
  await world.mca(quiet);
  const [group] = world.json(".claude/settings.json").hooks.PreToolUse;
  const payload = fixtureText("claude-pre-tool-force-push.json").replaceAll(
    "__WS__",
    jsonText(world.ws),
  );
  const { command, args } = group.hooks[0];
  const run = runEngine(
    [
      command,
      ...args.map((arg) => arg.replace("${CLAUDE_PROJECT_DIR}", world.ws)),
    ],
    { extraEnv: { CLAUDE_PROJECT_DIR: world.ws }, input: payload },
  );
  assert.equal(run.status, 0, run.stderr);
  const output = JSON.parse(run.stdout).hookSpecificOutput;
  assert.equal(output.permissionDecision, "deny");
  assert.equal(output.hookEventName, "PreToolUse");
});

test(
  "the generated Antigravity command answers a clean event with an explicit allow",
  posixOnly("the generated command runs under sh"),
  async () => {
    await world.mca(quiet);
    const hooks = world.json(".agents/hooks.json");
    const command = hooks["mca-pre-tool"].PreToolUse[0].hooks[0].command;
    const payload = fixtureText("antigravity-pre-tool-benign.json").replaceAll(
      "__WS__",
      jsonText(world.ws),
    );
    const run = runEngine(["sh", "-c", command], {
      cwd: join(world.ws, ".agents"),
      input: payload,
    });
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(JSON.parse(run.stdout), { decision: "allow" });
  },
);

const userBefore = {
  hooks: [{ type: "command", command: "node ./before.mjs" }],
};
const userAfter = { hooks: [{ type: "command", command: "node ./after.mjs" }] };
const userInGroup = { type: "command", command: "node ./shared.mjs" };

function zeroOneZeroSettings() {
  const hooks = fixtureJson("claude-hooks-0.1.0.json");
  hooks.PreToolUse = [userBefore, ...hooks.PreToolUse, userAfter];
  hooks.Stop[0].hooks.push(userInGroup);
  hooks.Notification = [userAfter];
  return { hooks, model: "opus" };
}

test("a 0.1.0 settings file is migrated in place: one exec-form entry per event, user hooks untouched", async () => {
  world.box.write(
    "ws/.claude/settings.json",
    JSON.stringify(zeroOneZeroSettings()),
  );
  await world.mca(quiet);
  const merged = world.json(".claude/settings.json");
  const expected = fixtureJson("claude-hooks.json");
  assert.deepEqual(kitCounts(merged), [1, 1, 1, 1, 1]);
  assert.doesNotMatch(
    JSON.stringify(merged),
    /CLAUDE_PROJECT_DIR"? hook|node \\"/,
  );
  assert.deepEqual(merged.hooks.PreToolUse, [
    userBefore,
    ...expected.PreToolUse,
    userAfter,
  ]);
  assert.deepEqual(merged.hooks.Stop, [
    ...expected.Stop,
    { hooks: [userInGroup] },
  ]);
  assert.deepEqual(merged.hooks.Notification, [userAfter]);
  assert.equal(merged.model, "opus");
  const settled = world.read(".claude/settings.json");
  await world.mca(quiet);
  assert.equal(world.read(".claude/settings.json"), settled);
});

test("uninstall removes exec-form and leftover shell-form kit entries and keeps user hooks", async () => {
  world.box.write(
    "ws/.claude/settings.json",
    JSON.stringify(zeroOneZeroSettings()),
  );
  await world.mca(quiet);
  await world.mca(["uninstall", "--yes"]);
  const left = world.json(".claude/settings.json");
  assert.deepEqual(kitCounts(left), [0, 0, 0, 0, 0]);
  assert.deepEqual(left.hooks.PreToolUse, [userBefore, userAfter]);
  assert.deepEqual(left.hooks.Stop, [{ hooks: [userInGroup] }]);
});

test("doctor flags a shell-form entry left by 0.1.0 as missing", async () => {
  await world.mca(quiet);
  editJson(world, ".claude/settings.json", (settings) => {
    settings.hooks = fixtureJson("claude-hooks-0.1.0.json");
  });
  const broken = await world.mca(["doctor"]);
  assert.equal(broken.code, 1);
  assert.match(broken.out, /^FAIL hooks-claude:.*PreToolUse.*run mca init/m);
});

const MATCHER_BEFORE_MONITOR = "Bash|PowerShell|Write|Edit";

function withOldMatcher(settings) {
  const group = settings.hooks.PreToolUse.find((entry) =>
    entry.matcher?.startsWith("Bash|PowerShell|Monitor"),
  );
  group.matcher = group.matcher.replace("|Monitor", "");
  return group.matcher;
}

test("a settings file from before Monitor was guarded gets the new matcher on the next init, and doctor flags it first", async () => {
  await world.mca(quiet);
  let oldMatcher = "";
  editJson(world, ".claude/settings.json", (settings) => {
    oldMatcher = withOldMatcher(settings);
  });
  assert.ok(oldMatcher.startsWith(MATCHER_BEFORE_MONITOR));
  const broken = await world.mca(["doctor"]);
  assert.equal(broken.code, 1);
  assert.match(broken.out, /^FAIL hooks-claude:.*PreToolUse.*run mca init/m);
  await world.mca(quiet);
  const merged = world.json(".claude/settings.json");
  assert.deepEqual(merged.hooks, fixtureJson("claude-hooks.json"));
  assert.match(
    merged.hooks.PreToolUse[0].matcher,
    /^Bash\|PowerShell\|Monitor\|/,
  );
});
