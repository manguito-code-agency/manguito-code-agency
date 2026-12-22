const CLAUDE_EVENTS = new Set(
  "SessionStart Setup UserPromptSubmit UserPromptExpansion PreSkillShellCommand PreToolUse PermissionRequest PermissionDenied PostToolUse PostToolUseFailure PostToolBatch Notification MessageDisplay SubagentStart SubagentStop TaskCreated TaskCompleted Stop StopFailure Interrupt TeammateIdle InstructionsLoaded ConfigChange CwdChanged DirectoryAdded FileChanged WorktreeRemove PreCompact PostCompact PreModelSwitch PostModelSwitch Elicitation ElicitationResult SessionEnd".split(
    " ",
  ),
);

const ANTIGRAVITY_EVENTS = new Set([
  "SessionStart",
  "PreInvocation",
  "PostInvocation",
  "PostToolUse",
  "Stop",
]);

const WIRED_EVENTS = {
  claude: CLAUDE_EVENTS,
  antigravity: ANTIGRAVITY_EVENTS,
};

export function isWiredHook({ harness, event }) {
  return Object.hasOwn(WIRED_EVENTS, harness)
    ? WIRED_EVENTS[harness].has(event)
    : false;
}
