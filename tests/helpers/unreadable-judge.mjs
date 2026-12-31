import { parseOut } from "./hooks-fixture.mjs";

export function hookOutput(world, command, { tool = "Bash", cwd }) {
  const stdin = world.fixture("claude", "pre-tool-bash", {
    tool_name: tool,
    cwd,
    tool_input: { command },
  });
  const out = parseOut(world.run("claude", "pre-tool", stdin));
  return out?.hookSpecificOutput ?? null;
}
