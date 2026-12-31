import { blankEvent, firstText, json, parseObject, text } from "./shared.mjs";

export const id = "claude";

export const events = {
  PreToolUse: "pre-tool",
  PostToolUse: "post-tool",
  UserPromptSubmit: "prompt",
  Stop: "stop",
  SessionStart: "session-start",
};

const tools = {
  Bash: "shell",
  PowerShell: "shell",
  Monitor: "shell",
  Write: "write",
  Edit: "edit",
  MultiEdit: "edit",
  NotebookEdit: "edit",
  Read: "read",
  Grep: "search",
  Glob: "search",
  WebFetch: "web",
  WebSearch: "web",
  Agent: "agents",
  Task: "agents",
  AskUserQuestion: "ask",
};

export const matcherExtras = {
  "pre-tool": ["^Agent$", "^Task$", "mcp__.*"],
  "post-tool": ["AskUserQuestion"],
};

const AGENT_TASKS = new Set(["subagent", "workflow"]);

const CUT_OFF_HELPER = /"agent_id"/;
const CUT_OFF_TOOL = /"tool_name"\s*:\s*"([A-Za-z0-9_-]+)"/g;

const MCP_PATH_KEY = /path|file|dir|dest|target|source|src|uri/i;
const MCP_CONTENT_KEYS = ["content", "text", "contents", "new_string"];
const MCP_DESTINATION_KEY =
  /dest|output|save|target|write|to_path|to_file|(?:^|[^a-z])out(?:[^a-z]|$)/i;
const MCP_READ_VERBS = new Set([
  "read",
  "get",
  "list",
  "search",
  "find",
  "view",
  "stat",
  "describe",
  "fetch",
  "show",
  "query",
]);
const MCP_JOINERS = new Set(["and", "or", "then", "with", "into", "as"]);
const MCP_WRITE_WORDS = new Set([
  "write",
  "edit",
  "delete",
  "remove",
  "create",
  "move",
  "update",
  "patch",
  "set",
  "save",
  "put",
  "insert",
  "replace",
  "rename",
  "copy",
  "append",
  "upload",
  "download",
  "apply",
  "commit",
  "exec",
  "run",
  "install",
  "mkdir",
  "mk",
  "make",
  "store",
  "overwrite",
  "truncate",
  "import",
  "export",
]);

function writesByName(words) {
  return (
    words.some((word) => MCP_WRITE_WORDS.has(word)) ||
    words.some((word, at) => word === "to" && words[at + 1] === "file")
  );
}

function mcpPaths(input) {
  return Object.entries(input)
    .filter(
      ([key, value]) =>
        (MCP_PATH_KEY.test(key) || MCP_DESTINATION_KEY.test(key)) &&
        value !== "",
    )
    .flatMap(([, value]) => (Array.isArray(value) ? value : [value]))
    .filter((value) => typeof value === "string" && value !== "");
}

function filled(value) {
  if (Array.isArray(value)) return value.length > 0;
  return value !== null && value !== undefined && value !== "";
}

function carriesPayload(input) {
  return (
    MCP_CONTENT_KEYS.some((key) => filled(input[key])) ||
    Object.entries(input).some(
      ([key, value]) => MCP_DESTINATION_KEY.test(key) && filled(value),
    )
  );
}

function mcpKind(name, input, event) {
  const tool = name.split("__").pop();
  const words = tool
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  const readLike =
    MCP_READ_VERBS.has(words[0]) &&
    !words.some((word) => MCP_JOINERS.has(word)) &&
    !writesByName(words) &&
    !carriesPayload(input);
  if (event.command !== "") return "shell";
  return readLike ? "read" : "write";
}

function normalizeMcp(name, input, event) {
  event.paths = mcpPaths(input);
  event.command = text(input.command);
  event.content = MCP_CONTENT_KEYS.map((key) => text(input[key]))
    .filter((part) => part !== "")
    .join("\n");
  event.tool = mcpKind(name, input, event);
}

export function toolsFor(kinds) {
  return Object.keys(tools).filter((name) => kinds.includes(tools[name]));
}

function editedContent(input) {
  const parts = [text(input.content), text(input.new_string)];
  if (Array.isArray(input.edits)) {
    for (const edit of input.edits) parts.push(text(edit?.new_string));
  }
  return parts.filter((part) => part !== "").join("\n");
}

function questionText(input) {
  const first = Array.isArray(input.questions) ? input.questions[0] : null;
  return firstText(first, ["header", "question"]);
}

function askCall(payload, input) {
  return {
    id: text(payload.tool_use_id),
    input,
    response: payload.tool_response,
  };
}

function namesOnlyOtherTools(stdin) {
  const names = Array.from(stdin.matchAll(CUT_OFF_TOOL), ([, name]) => name);
  return names.length > 0 && names.every((name) => tools[name] !== "agents");
}

function unreadableHelperStart(stdin) {
  if (!CUT_OFF_HELPER.test(stdin) || namesOnlyOtherTools(stdin)) return null;
  return {
    ...blankEvent(id),
    tool: "agents",
    fromSubagent: true,
    unreadable: true,
  };
}

function hasRunningAgents(tasks) {
  return (
    Array.isArray(tasks) && tasks.some((task) => AGENT_TASKS.has(task?.type))
  );
}

export function normalize(stdin, env = process.env) {
  const payload = parseObject(stdin);
  if (!payload) return unreadableHelperStart(stdin);
  const input = payload.tool_input ?? {};
  const name = text(payload.tool_name);
  const event = blankEvent(id);
  const file = firstText(input, ["file_path", "notebook_path", "path"]);
  event.harnessEvent = text(payload.hook_event_name);
  event.event = events[event.harnessEvent] ?? "";
  event.tool = tools[name] ?? name;
  event.paths = file === "" ? [] : [file];
  event.command = text(input.command);
  event.shellDialect = name === "PowerShell" ? "powershell" : "bash";
  event.content =
    event.tool === "ask" ? questionText(input) : editedContent(input);
  if (name.startsWith("mcp__")) normalizeMcp(name, input, event);
  event.prompt = text(payload.prompt);
  event.promptSource = text(payload.source);
  event.promptId = text(payload.prompt_id);
  event.sessionId = text(payload.session_id);
  event.cwd = text(payload.cwd) || text(env.CLAUDE_PROJECT_DIR);
  event.transcriptPath = text(payload.transcript_path);
  event.lastMessage = text(payload.last_assistant_message);
  event.continuation = payload.stop_hook_active === true;
  event.subagent = Boolean(payload.agent_id);
  event.fromSubagent = payload.agent_id !== undefined;
  event.agentType = text(payload.agent_type);
  event.helperType = text(input.subagent_type);
  event.turnStart = event.event === "prompt";
  event.agentsRunning = hasRunningAgents(payload.background_tasks);
  if (name === "AskUserQuestion") event.ask = askCall(payload, input);
  return event;
}

export function passOutput() {
  return "";
}

function claudeName(event) {
  if (event.harnessEvent) return event.harnessEvent;
  return Object.keys(events).find((name) => events[name] === event.event) ?? "";
}

export function emit(result, event) {
  const message = result?.message ?? "";
  if (!result || result.action === "pass" || message === "") return "";
  const name = claudeName(event);
  if (event.event === "pre-tool" && result.action !== "warn") {
    return json({
      hookSpecificOutput: {
        hookEventName: name,
        permissionDecision: result.action === "block" ? "deny" : "ask",
        permissionDecisionReason: message,
      },
    });
  }
  if (
    (event.event === "prompt" || event.event === "stop") &&
    result.action === "block"
  ) {
    return json({ decision: "block", reason: message });
  }
  if (event.event === "stop") return json({ systemMessage: message });
  return json({
    hookSpecificOutput: { hookEventName: name, additionalContext: message },
  });
}
