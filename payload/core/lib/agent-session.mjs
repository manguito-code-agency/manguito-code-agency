const AGENT_MARKERS = [
  "CLAUDE_CODE_CHILD_SESSION",
  "CLAUDE_CODE_SESSION_ID",
  "ANTIGRAVITY_AGENT",
  "ANTIGRAVITY_CONVERSATION_ID",
];

export function agentMarkers(env) {
  return AGENT_MARKERS.filter((name) => Boolean(env[name]));
}

export const listed = (names) =>
  names.length < 3
    ? names.join(" and ")
    : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

export function agentNote(markers) {
  return `This session carries ${listed(markers)}, so it counts as an agent's; open a new terminal that no agent started.`;
}
