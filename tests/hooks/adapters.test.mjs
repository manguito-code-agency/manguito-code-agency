import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as antigravity from "../../payload/core/lib/hooks/adapters/antigravity.mjs";
import * as claude from "../../payload/core/lib/hooks/adapters/claude.mjs";
import { hooksDir } from "../../payload/core/lib/hooks/queue.mjs";
import { makeHookWorld, parseOut } from "../helpers/hooks-fixture.mjs";

const world = makeHookWorld();
const ws = world.workspace;

const claudeCases = [
  [
    "pre-tool-bash",
    "pre-tool",
    { tool: "shell", command: "git status --short", cwd: `${ws}/alpha` },
  ],
  [
    "pre-tool-write",
    "pre-tool",
    {
      tool: "write",
      paths: [`${ws}/alpha/src/feature.mjs`],
      content: "export const feature = 1;\n",
    },
  ],
  [
    "post-tool-multiedit-clean",
    "post-tool",
    { tool: "edit", content: "export const b = 2;\nexport const d = 4;" },
  ],
  ["prompt", "prompt", { prompt: "continue with the plan", turnStart: true }],
  [
    "stop",
    "stop",
    { lastMessage: "Blocked: waiting on a decision", continuation: false },
  ],
  ["session-start", "session-start", { sessionId: "sess-c1" }],
  ["pre-tool-ask", "pre-tool", { tool: "ask", content: "Pick a database" }],
];

for (const [name, event, expected] of claudeCases) {
  test(`claude normalizes ${name}`, () => {
    const normalized = claude.normalize(world.fixture("claude", name), {});
    assert.equal(normalized.harness, "claude");
    assert.equal(normalized.event, event);
    assert.equal(claude.events[normalized.harnessEvent], event);
    assert.deepEqual(
      Object.fromEntries(
        Object.keys(expected).map((key) => [key, normalized[key]]),
      ),
      expected,
    );
    assert.equal(normalized.transcriptPath, world.transcript);
  });
}

const antigravityCases = [
  [
    "pre-tool-run-command",
    "pre-tool",
    {
      tool: "shell",
      command: "git push --force origin main",
      sessionId: "conv-a1",
    },
  ],
  [
    "pre-tool-write-file",
    "pre-tool",
    { tool: "write", paths: ["alpha/src/feature.mjs"], cwd: ws },
  ],
  [
    "post-tool-multi-replace",
    "post-tool",
    { tool: "edit", content: "export const b = 2;\nexport const d = 4;" },
  ],
  [
    "post-invocation",
    "post-tool",
    { tool: "", harnessEvent: "PostInvocation" },
  ],
  [
    "pre-invocation",
    "prompt",
    { prompt: "continue with the plan", turnStart: true },
  ],
  ["pre-invocation-later", "prompt", { turnStart: false }],
  ["session-start", "session-start", { cwd: ws }],
  ["stop", "stop", { continuation: false }],
];

for (const [name, event, expected] of antigravityCases) {
  test(`antigravity normalizes ${name}`, () => {
    const normalized = antigravity.normalize(
      world.fixture("antigravity", name),
    );
    assert.equal(normalized.harness, "antigravity");
    assert.equal(normalized.event, event);
    assert.deepEqual(
      Object.fromEntries(
        Object.keys(expected).map((key) => [key, normalized[key]]),
      ),
      expected,
    );
  });
}

test("antigravity reads read_url_content as a web tool", () => {
  const stdin = JSON.stringify({ toolCall: { name: "read_url_content" } });
  assert.equal(antigravity.normalize(stdin).tool, "web");
  assert.deepEqual(antigravity.toolsFor(["web"]), [
    "search_web",
    "read_url_content",
  ]);
});

test("both adapters return null for unparseable stdin", () => {
  for (const adapter of [claude, antigravity]) {
    for (const bad of ["", "not json", "[]", "null", "42"]) {
      assert.equal(adapter.normalize(bad, {}), null);
    }
  }
});

test("claude falls back to CLAUDE_PROJECT_DIR when the payload has no cwd", () => {
  const normalized = claude.normalize(
    JSON.stringify({ hook_event_name: "Stop" }),
    { CLAUDE_PROJECT_DIR: "/project" },
  );
  assert.equal(normalized.cwd, "/project");
});

const claudeEmits = [
  [
    "pre-tool",
    "block",
    (out) => [
      out.hookSpecificOutput.permissionDecision,
      out.hookSpecificOutput.permissionDecisionReason,
    ],
    ["deny", "no"],
  ],
  [
    "pre-tool",
    "ask",
    (out) => out.hookSpecificOutput.permissionDecision,
    "ask",
  ],
  ["pre-tool", "warn", (out) => out.hookSpecificOutput.additionalContext, "no"],
  [
    "post-tool",
    "warn",
    (out) => [
      out.hookSpecificOutput.hookEventName,
      out.hookSpecificOutput.additionalContext,
    ],
    ["PostToolUse", "no"],
  ],
  ["prompt", "block", (out) => [out.decision, out.reason], ["block", "no"]],
  ["prompt", "warn", (out) => out.hookSpecificOutput.additionalContext, "no"],
  ["stop", "warn", (out) => out.systemMessage, "no"],
  [
    "session-start",
    "warn",
    (out) => out.hookSpecificOutput.hookEventName,
    "SessionStart",
  ],
];

for (const [event, action, pick, expected] of claudeEmits) {
  test(`claude emits ${action} on ${event}`, () => {
    const out = claude.emit({ action, message: "no" }, { event });
    assert.deepEqual(pick(parseOut(out)), expected);
  });
}

test("claude emits nothing for a pass or an empty message", () => {
  assert.equal(
    claude.emit({ action: "pass", message: "" }, { event: "pre-tool" }),
    "",
  );
  assert.equal(
    claude.emit({ action: "warn", message: "" }, { event: "stop" }),
    "",
  );
});

test("antigravity denies and asks on pre-tool, injects on session-start", () => {
  const event = { event: "pre-tool", sessionId: "conv-x" };
  const env = world.env;
  assert.deepEqual(
    parseOut(antigravity.emit({ action: "block", message: "no" }, event, env)),
    {
      decision: "deny",
      reason: "no",
    },
  );
  assert.deepEqual(
    parseOut(antigravity.emit({ action: "ask", message: "sure?" }, event, env)),
    {
      decision: "ask",
      reason: "sure?",
    },
  );
  const start = antigravity.emit(
    { action: "warn", message: "hello" },
    { event: "session-start", sessionId: "conv-x" },
    env,
  );
  assert.deepEqual(parseOut(start).injectSteps, [
    { systemMessage: { systemMessage: "hello" } },
  ]);
});

test("antigravity blocks a prompt through errorMessage and terminate", () => {
  const out = parseOut(
    antigravity.emit(
      { action: "block", message: "idle" },
      { event: "prompt", sessionId: "conv-x" },
      world.env,
    ),
  );
  assert.deepEqual(out, {
    injectSteps: [{ errorMessage: { userMessage: "idle" } }],
    terminationBehavior: "terminate",
  });
});

test("antigravity queues warnings instead of printing them on post-tool", () => {
  const event = {
    event: "post-tool",
    harnessEvent: "PostToolUse",
    sessionId: "conv-q",
  };
  assert.equal(
    antigravity.emit({ action: "warn", message: "queued" }, event, world.env),
    antigravity.passOutput("post-tool"),
  );
  const dir = hooksDir(world.env);
  assert.ok(existsSync(dir));
  const files = readdirSync(dir).filter((name) => name.startsWith("conv-q~"));
  assert.equal(files.length, 1);
  assert.equal(readFileSync(join(dir, files[0]), "utf8"), "queued");
});

const shellTools = [
  ["Bash", "bash"],
  ["PowerShell", "powershell"],
  ["Monitor", "bash"],
];

for (const [tool, dialect] of shellTools) {
  test(`the Claude ${tool} tool is a shell call that runs its command field`, () => {
    const event = claude.normalize(
      JSON.stringify({
        hook_event_name: "PreToolUse",
        tool_name: tool,
        tool_input: { command: "tail -f log" },
      }),
    );
    assert.equal(event.tool, "shell");
    assert.equal(event.command, "tail -f log");
    assert.equal(event.shellDialect, dialect);
  });
}

test("the Claude pre-tool matcher names every shell tool once", () => {
  assert.deepEqual(claude.toolsFor(["shell"]), [
    "Bash",
    "PowerShell",
    "Monitor",
  ]);
});
