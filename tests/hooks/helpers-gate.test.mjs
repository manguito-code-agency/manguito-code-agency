import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import {
  claudeHookMarkers,
  claudeHooks,
} from "../../payload/core/lib/compiler/hooks/claude.mjs";
import { gates } from "../../payload/core/lib/hooks/gates/index.mjs";
import { sync } from "../../payload/core/lib/compiler/sync.mjs";
import { mergeHooks } from "../../src/installer/json-merge.mjs";
import {
  makeWorkspace,
  put,
  read,
  realCore,
} from "../helpers/compiler-fixture.mjs";
import { makeHookWorld, parseOut } from "../helpers/hooks-fixture.mjs";
import { posixOnly } from "../helpers/platform.mjs";

const MAP = ".agents/hooks.json";
const LISTS = {
  helpers: {
    planner: ["explorer", "researcher"],
    "ui-design-specialist": ["accessibility-auditor"],
    emptied: [],
  },
};

const worlds = [];
function world({ map = LISTS, kit } = {}) {
  const made = makeHookWorld({ kit });
  worlds.push(made);
  if (map !== null) {
    put(
      made.workspace,
      MAP,
      typeof map === "string" ? map : JSON.stringify(map),
    );
  }
  return made;
}
after(() => worlds.forEach((made) => made.cleanup()));

const PARENT = { agent_id: "agent-1", agent_type: "planner" };

function start(made, { caller = PARENT, type = "explorer", extra, env } = {}) {
  const stdin = made.fixture("claude", "pre-tool-agent", {
    ...caller,
    tool_input: { prompt: "go", subagent_type: type },
    ...extra,
  });
  return made.run("claude", "pre-tool", stdin, env);
}

function verdict(out) {
  return parseOut(out)?.hookSpecificOutput ?? null;
}

function denied(out, message) {
  const found = verdict(out);
  assert.equal(found?.permissionDecision, "deny");
  assert.match(found.permissionDecisionReason, message);
}

const ONLY = /^helpers: planner may start only explorer, researcher, /;
const UNLISTED = /may start no helper: \.agents\/hooks\.json lists none/;

describe("a subagent starts only the helpers its role lists", () => {
  const shared = world();

  for (const [name, call] of [
    ["the first listed helper", {}],
    ["the second listed helper", { type: "researcher" }],
    ["the older tool name", { extra: { tool_name: "Task" } }],
  ]) {
    test(`${name} is allowed`, () => {
      assert.equal(start(shared, call), "");
    });
  }

  for (const [name, type, echoed] of [
    ["a type that is not listed", "feature-engineer", /not "feature-engineer"/],
    ["another letter case", "Explorer", /not "Explorer"/],
    ["spaces around the name", " explorer ", /not " explorer "/],
    ["a built-in type", "general-purpose", /not "general-purpose"/],
    ["a built-in with a close name", "Explore", /not "Explore"/],
    ["a fork", "fork", /not "fork"/],
    ["no type", undefined, /without subagent_type means general-purpose/],
    ["an empty type", "", /without subagent_type/],
    ["a type that is a list", ["explorer"], /without subagent_type/],
  ]) {
    test(`${name} is denied`, () => {
      const out = start(shared, {
        extra: { tool_input: { prompt: "go", subagent_type: type } },
      });
      denied(out, ONLY);
      denied(out, echoed);
    });
  }

  for (const [name, input] of [
    ["is missing", undefined],
    ["is null", null],
    ["is text", "explorer"],
  ]) {
    test(`a call whose tool_input ${name} is denied`, () => {
      denied(start(shared, { extra: { tool_input: input } }), ONLY);
    });
  }

  for (const [name, caller, message] of [
    ["a parent with no list", { agent_type: "code-reviewer" }, UNLISTED],
    ["a parent with an empty list", { agent_type: "emptied" }, UNLISTED],
    ["the parent in another case", { agent_type: "Planner" }, UNLISTED],
    ["a parent with spaces", { agent_type: "planner " }, UNLISTED],
    ["a helper itself", { agent_type: "explorer" }, UNLISTED],
    ["a prototype key", { agent_type: "constructor" }, UNLISTED],
    ["the proto key", { agent_type: "__proto__" }, UNLISTED],
    ["no agent_type", { agent_type: undefined }, /with no agent_type/],
    ["a numeric agent_type", { agent_type: 7 }, /with no agent_type/],
    ["an empty agent_id", { agent_id: "", agent_type: "x" }, UNLISTED],
    ["a null agent_id", { agent_id: null, agent_type: "x" }, UNLISTED],
  ]) {
    test(`${name} is denied`, () => {
      denied(start(shared, { caller: { ...PARENT, ...caller } }), message);
    });
  }

  for (const [name, caller] of [
    ["the main thread", {}],
    ["a main thread run with --agent", { agent_type: "code-reviewer" }],
  ]) {
    test(`${name} starts any type`, () => {
      assert.equal(start(shared, { caller, type: "general-purpose" }), "");
    });
  }

  test("another tool call from a subagent is left alone", () => {
    const stdin = shared.fixture("claude", "pre-tool-bash", {
      agent_id: "agent-1",
      agent_type: "code-reviewer",
      tool_input: { command: "ls" },
    });
    assert.equal(shared.run("claude", "pre-tool", stdin), "");
  });

  test("Antigravity is not gated", () => {
    const stdin = shared.fixture("antigravity", "pre-tool-run-command", {
      toolCall: { name: "invoke_subagent", args: {} },
      agentId: "agent-1",
    });
    const out = shared.run("antigravity", "pre-tool", stdin);
    assert.equal(parseOut(out).decision, "allow");
  });
});

describe("the shipped roles' compiled map", () => {
  const compiled = makeWorkspace();
  sync({ workspace: compiled, coreDir: realCore });
  const shared = world({ map: read(compiled, MAP) });

  for (const type of ["explorer", "researcher"]) {
    test(`the planner may start ${type}`, () => {
      assert.equal(start(shared, { type }), "");
    });
  }

  for (const role of ["feature-engineer", "explorer", "researcher"]) {
    test(`${role} may not start researcher`, () => {
      const caller = { ...PARENT, agent_type: role };
      denied(start(shared, { caller, type: "researcher" }), UNLISTED);
    });
  }
});

describe("input that is not JSON", () => {
  const shared = world();
  const cut = (caller) =>
    `{"hook_event_name":"PreToolUse",${caller}"tool_name":"Agent","tool_input":{"pro`;

  const caller = '"agent_id":"agent-1","agent_type":"planner",';
  for (const [order, stdin] of [
    ["named first", cut(caller)],
    ["named last", `{"tool_name":"Agent",${caller}"tool_input":{"pro`],
    ["and no tool name", `{"hook_event_name":"PreToolUse",${caller}"tool_in`],
    ["and an escaped tool name", `{${caller}"tool_name":"\\u0041gent","to`],
  ]) {
    test(`a cut off helper start with the subagent ${order} is denied`, () => {
      denied(
        shared.run("claude", "pre-tool", stdin, {
          CLAUDE_PROJECT_DIR: shared.workspace,
        }),
        /input is not readable/,
      );
    });
  }

  for (const [name, stdin] of [
    ["a cut off call of another tool", `{${caller}"tool_name":"Bash","to`],
    ["a cut off main thread call", cut("")],
    ["text that names no caller", "not json"],
  ]) {
    test(`${name} passes as before`, () => {
      assert.equal(shared.run("claude", "pre-tool", stdin), "");
    });
  }
});

describe("a helper map that cannot be trusted denies every subagent", () => {
  const unreadable = /has no readable helpers map/;
  for (const [name, map, message] of [
    ["is missing", null, /hooks\.json is missing/],
    ["is not JSON", "{", unreadable],
    ["is null", "null", unreadable],
    ["has a list for the map", { helpers: [] }, unreadable],
    ["has text for the map", { helpers: "planner" }, unreadable],
    ["has text for a list", { helpers: { planner: "explorer" } }, unreadable],
    ["has a number in a list", { helpers: { planner: [1] } }, unreadable],
    ["has no helpers key", { "mca-stop": {} }, UNLISTED],
  ]) {
    test(`the file ${name}`, () => {
      const made = world({ map });
      denied(start(made), message);
      assert.equal(start(made, { caller: {} }), "");
    });
  }

  test("the file is a folder", () => {
    const made = world({ map: null });
    mkdirSync(join(made.workspace, MAP), { recursive: true });
    denied(start(made), /is a link or not a plain file/);
  });

  test("the file is a link", posixOnly("needs symlinks"), () => {
    const made = world({ map: null });
    put(made.home, "lists.json", JSON.stringify(LISTS));
    rmSync(join(made.workspace, MAP), { force: true });
    symlinkSync(join(made.home, "lists.json"), join(made.workspace, MAP));
    denied(start(made), /is a link or not a plain file/);
  });
});

describe("switches, order and wiring", () => {
  const unlisted = { type: "general-purpose" };

  test("MCA_SKIP_HELPERS=1 turns the gate off", () => {
    const env = { MCA_SKIP_HELPERS: "1" };
    assert.equal(start(world(), { ...unlisted, env }), "");
  });

  test("gates.helpers.enabled false turns the gate off", () => {
    const made = world({ kit: { gates: { helpers: { enabled: false } } } });
    assert.equal(start(made, unlisted), "");
  });

  test("the gate runs right after the guard", () => {
    assert.deepEqual(
      gates.slice(0, 2).map((gate) => gate.key),
      ["guard", "helpers"],
    );
  });

  test("the installed command denies through the CLI", () => {
    const made = world();
    const stdin = made.fixture("claude", "pre-tool-agent", PARENT);
    const listed = made.spawn("claude", "pre-tool", stdin);
    assert.deepEqual([listed.status, listed.stdout], [0, ""]);
    const other = made.fixture("claude", "pre-tool-agent", {
      ...PARENT,
      agent_type: "code-reviewer",
    });
    denied(made.spawn("claude", "pre-tool", other).stdout, UNLISTED);
  });

  const [{ matcher }] = claudeHooks().PreToolUse;
  for (const [tool, matched] of [
    ["Agent", true],
    ["Task", true],
    ["TaskCreate", false],
    ["TaskStop", false],
    ["SendMessage", false],
  ]) {
    test(`the PreToolUse matcher ${matched ? "takes" : "skips"} ${tool}`, () => {
      assert.equal(new RegExp(matcher).test(tool), matched);
    });
  }

  test("an update replaces the entry that had no Agent matcher", () => {
    const before = claudeHooks();
    before.PreToolUse[0].matcher = matcher.replace("^Agent$|^Task$|", "");
    const merged = mergeHooks(
      { hooks: before },
      claudeHooks(),
      claudeHookMarkers,
    );
    assert.deepEqual(merged.hooks, claudeHooks());
  });
});
