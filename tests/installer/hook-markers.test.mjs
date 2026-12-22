import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { mergeHooks } from "../../src/installer/json-merge.mjs";
import {
  claudeHookMarkers,
  claudeHooks,
} from "../../payload/core/lib/compiler/hooks/claude.mjs";

const SHELL = (script) => `node "$CLAUDE_PROJECT_DIR/${script}" hook`;
const ARGS = (command, script) => ({
  command,
  args: [script, "hook", "--harness", "claude", "--event", "pre-tool"],
});
const OWN = ".agents/core/bin/mca.mjs";
const OLD = ".agents/core/bin/agency.mjs";

const rows = [
  [
    "exec form, current script",
    ARGS("node", `\${CLAUDE_PROJECT_DIR}/${OWN}`),
    true,
  ],
  [
    "exec form, old script",
    ARGS("node", `\${CLAUDE_PROJECT_DIR}/${OLD}`),
    true,
  ],
  [
    "shell form, current script",
    { command: `${SHELL(OWN)} --event pre-tool` },
    true,
  ],
  [
    "shell form, old script",
    { command: `${SHELL(OLD)} --event pre-tool` },
    true,
  ],
  ["shell form with no arguments", { command: SHELL(OWN) }, true],
  ["exec form, another workspace", ARGS("node", `/other/${OWN}`), false],
  [
    "exec form, a different program",
    ARGS("bash", `\${CLAUDE_PROJECT_DIR}/${OWN}`),
    false,
  ],
  [
    "exec form, a different subcommand",
    {
      command: "node",
      args: [`\${CLAUDE_PROJECT_DIR}/${OWN}`, "doctor"],
    },
    false,
  ],
  [
    "shell form, another workspace",
    { command: `node "/other/${OWN}" hook --event pre-tool` },
    false,
  ],
  [
    "shell form, inside a compound command",
    { command: `echo start && ${SHELL(OWN)} --event pre-tool` },
    false,
  ],
  ...[
    "&& ./own-check.sh",
    "; ./own-check.sh",
    "|| ./own-check.sh",
    "| tee hook.log",
    "> hook.log",
    "$(./own-check.sh)",
    "\n./own-check.sh",
  ].map((tail) => [
    `shell form, chaining ${JSON.stringify(tail)}`,
    { command: `${SHELL(OWN)} --event pre-tool ${tail}` },
    false,
  ]),
  [
    "shell form, a script that only ends the same",
    { command: `node "$CLAUDE_PROJECT_DIR/x${OWN}" hook` },
    false,
  ],
];

const kit = claudeHooks();

describe("the kit hook is matched on its exact command", () => {
  for (const [name, hook, replaced] of rows) {
    test(`${name} is ${replaced ? "replaced" : "kept"}`, () => {
      const user = { hooks: [{ type: "command", ...hook }] };
      const merged = mergeHooks(
        { hooks: { PreToolUse: [user] } },
        { PreToolUse: kit.PreToolUse },
        claudeHookMarkers,
      );
      const kept = merged.hooks.PreToolUse.some(
        (group) =>
          group.hooks.length === 1 &&
          JSON.stringify(group.hooks[0]) === JSON.stringify(user.hooks[0]),
      );
      assert.equal(kept, !replaced);
      assert.equal(merged.hooks.PreToolUse.length, replaced ? 1 : 2);
    });
  }
});
