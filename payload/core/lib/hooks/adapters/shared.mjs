export function blankEvent(harness) {
  return {
    harness,
    event: "",
    harnessEvent: "",
    tool: "",
    paths: [],
    command: "",
    shellDialect: "bash",
    content: "",
    prompt: "",
    promptSource: "",
    promptId: "",
    sessionId: "",
    cwd: "",
    workspaceRoots: [],
    workspaceDir: "",
    transcriptPath: "",
    lastMessage: "",
    continuation: false,
    subagent: false,
    parentSessionId: "",
    agentsRunning: false,
    turnStart: false,
  };
}

export function parseObject(stdin) {
  try {
    const parsed = JSON.parse(stdin);
    return parsed !== null &&
      typeof parsed === "object" &&
      !Array.isArray(parsed)
      ? parsed
      : null;
  } catch {
    return null;
  }
}

export function text(value) {
  return typeof value === "string" ? value : "";
}

export function firstText(source, keys) {
  for (const key of keys) {
    if (typeof source?.[key] === "string" && source[key] !== "") {
      return source[key];
    }
  }
  return "";
}

export function json(value) {
  return JSON.stringify(value);
}
