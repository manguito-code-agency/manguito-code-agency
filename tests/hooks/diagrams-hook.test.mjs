import { after, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeHookWorld, parseOut } from "../helpers/hooks-fixture.mjs";

const worlds = [];
after(() => worlds.forEach((made) => made.cleanup()));

for (const [name, kit, expected] of [
  ["warns after a write", {}, /Diagram gate: alpha\/README\.md/],
  ["is off when disabled", { gates: { diagrams: { enabled: false } } }, null],
]) {
  test(`diagrams: the registered gate ${name}`, () => {
    const w = makeHookWorld({ kit });
    worlds.push(w);
    execFileSync("git", ["-C", join(w.workspace, "alpha"), "init", "-q"]);
    const file = join(w.workspace, "alpha", "README.md");
    writeFileSync(file, "```mermaid\ngraph TD\n```\n");
    const stdin = w.fixture("claude", "post-tool-write-comment", {
      tool_input: { file_path: file, content: "x" },
    });
    const out = w.run("claude", "post-tool", stdin);
    if (expected === null) assert.equal(out, "");
    else {
      const context = parseOut(out).hookSpecificOutput.additionalContext;
      assert.match(context, expected);
    }
  });
}
