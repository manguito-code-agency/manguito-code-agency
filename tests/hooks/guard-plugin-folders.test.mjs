import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { makeHookWorld } from "../helpers/hooks-fixture.mjs";

const PLUGIN = ".agents/plugins/example";
let world;

before(() => {
  world = makeHookWorld({});
  const dir = join(world.workspace, PLUGIN, "bin");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "hook.mjs"), "");
});

after(() => world.cleanup());

function verdict(tool_name, tool_input) {
  const payload = {
    hook_event_name: "PreToolUse",
    session_id: "plugin-folders",
    cwd: world.workspace,
    tool_name,
    tool_input,
  };
  const out = world.run("claude", "pre-tool", JSON.stringify(payload));
  return typeof out === "string" ? out : JSON.stringify(out);
}

const denied = [
  ["Write", { file_path: `${PLUGIN}/bin/hook.mjs`, content: "x" }],
  ["Write", { file_path: `${PLUGIN}/new.md`, content: "x" }],
  ["Bash", { command: `echo x > ${PLUGIN}/bin/hook.mjs` }],
  ["Bash", { command: `rm -rf ${PLUGIN}` }],
  ["Bash", { command: "rm -rf .agents/plugins" }],
];

for (const [tool, input] of denied) {
  test(`${tool} ${JSON.stringify(input)} is denied`, () => {
    assert.match(verdict(tool, input), /"permissionDecision":"deny"/);
  });
}

test("the message names the plugin commands", () => {
  const [tool, input] = denied[0];
  assert.match(verdict(tool, input), /bin\/mca\.mjs[\\"]+ plugin update/);
});

test("reading a plugin file passes", () => {
  const command = `cat ${PLUGIN}/bin/hook.mjs`;
  assert.doesNotMatch(verdict("Bash", { command }), /permissionDecision/);
});
