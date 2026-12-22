import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const HARNESS_PATHS = [
  "claude-bash",
  "claude-powershell",
  "antigravity",
  "claude-bash-subfolder",
];

const SUBFOLDER = "sub";

function verdictOf(harness, output) {
  if (output === "") return "pass";
  const parsed = JSON.parse(output);
  const decision =
    harness === "antigravity"
      ? parsed.decision
      : parsed.hookSpecificOutput?.permissionDecision;
  return decision === "deny" || decision === "ask" ? decision : "pass";
}

export function expandPlaceholders(command, world) {
  return command
    .split("{ws}")
    .join(world.workspace)
    .split("{home}")
    .join(world.home);
}

export async function createJudge(coreRoot, world) {
  const { runHook } = await import(
    pathToFileURL(join(coreRoot, "payload", "core", "lib", "hooks", "run.mjs"))
      .href
  );
  const ws = world.workspace;
  const sub = join(ws, SUBFOLDER);
  mkdirSync(sub, { recursive: true });
  const transcript = join(world.home, "transcript.jsonl");
  const env = { ...process.env, ...world.env };
  const subfolderEnv = { ...env, CLAUDE_PROJECT_DIR: ws };
  const claude = (command, cwd, toolName) =>
    JSON.stringify({
      session_id: "sess-guard",
      transcript_path: transcript,
      cwd,
      hook_event_name: "PreToolUse",
      tool_name: toolName,
      tool_input: { command },
    });
  const stdins = {
    "claude-bash": (command) => claude(command, ws, "Bash"),
    "claude-powershell": (command) => claude(command, ws, "PowerShell"),
    "claude-bash-subfolder": (command) => claude(command, sub, "Bash"),
    antigravity: (command) =>
      JSON.stringify({
        conversationId: "conv-guard",
        hookEventName: "PreToolUse",
        cwd: ws,
        workspacePaths: [ws],
        transcriptPath: transcript,
        stepIdx: 3,
        toolCall: {
          id: "x",
          name: "run_command",
          args: { CommandLine: command },
        },
      }),
  };
  return (harnessPath, command) => {
    const harness = harnessPath === "antigravity" ? "antigravity" : "claude";
    const output = runHook({
      harness,
      event: "pre-tool",
      stdin: stdins[harnessPath](command),
      env: harnessPath === "claude-bash-subfolder" ? subfolderEnv : env,
    });
    return verdictOf(harness, output);
  };
}
