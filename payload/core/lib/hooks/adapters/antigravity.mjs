import { drainWarnings, enqueueWarnings } from "../queue.mjs";
import { blankEvent, firstText, json, parseObject, text } from "./shared.mjs";

export const id = "antigravity";

export const events = {
  PreToolUse: "pre-tool",
  PostToolUse: "post-tool",
  PostInvocation: "post-tool",
  PreInvocation: "prompt",
  Stop: "stop",
  SessionStart: "session-start",
};

const tools = {
  run_command: "shell",
  write_file: "write",
  write_to_file: "write",
  edit_file: "edit",
  replace_file_content: "edit",
  multi_replace_file_content: "edit",
  read_file: "read",
  search_web: "web",
  read_url_content: "web",
  invoke_subagent: "agents",
  send_message: "agents",
  manage_task: "agents",
  ask_question: "ask",
};

export function toolsFor(kinds) {
  return Object.keys(tools).filter((name) => kinds.includes(tools[name]));
}

const PATH_KEYS = ["Path", "AbsolutePath", "TargetFile", "file_path"];
const CONTENT_KEYS = [
  "CodeContent",
  "ReplacementContent",
  "Content",
  "content",
  "NewString",
  "new_string",
];

function editedContent(args) {
  const parts = [firstText(args, CONTENT_KEYS)];
  const chunks = args.ReplacementChunks;
  if (Array.isArray(chunks)) {
    for (const chunk of chunks) {
      parts.push(firstText(chunk, ["ReplacementContent", "NewString"]));
    }
  }
  return parts.filter((part) => part !== "").join("\n");
}

export function normalize(stdin) {
  const payload = parseObject(stdin);
  if (!payload) return null;
  const call = payload.toolCall ?? {};
  const args =
    call.args !== null && typeof call.args === "object" ? call.args : {};
  const name = text(call.name);
  const event = blankEvent(id);
  const file = firstText(args, PATH_KEYS);
  const workspaces = Array.isArray(payload.workspacePaths)
    ? payload.workspacePaths
    : [];
  event.harnessEvent = text(payload.hookEventName);
  event.event = events[event.harnessEvent] ?? "";
  event.tool = tools[name] ?? name;
  event.paths = file === "" ? [] : [file];
  event.command = firstText(args, ["CommandLine", "commandLine", "command"]);
  event.content =
    event.tool === "ask" ? text(args.question) : editedContent(args);
  event.prompt = text(payload.lastUserInput);
  event.sessionId = text(payload.conversationId);
  event.cwd = text(payload.cwd) || text(workspaces[0]);
  event.workspaceRoots = workspaces.map(text).filter(Boolean);
  event.transcriptPath = text(payload.transcriptPath);
  event.parentSessionId = text(payload.parentConversationId);
  event.continuation = payload.continuationActive === true;
  event.subagent = Boolean(
    payload.parentConversationId || payload.agentId || payload.agent_id,
  );
  event.turnStart =
    event.event === "prompt" &&
    !event.continuation &&
    !(Number(payload.invocationNum) > 0);
  return event;
}

const decisionOnPass = { "pre-tool": "allow", stop: "allow" };

export function passOutput(eventName) {
  const decision = decisionOnPass[eventName];
  return json(decision ? { decision } : {});
}

function injectSteps(messages, eventName) {
  if (messages.length === 0) return passOutput(eventName);
  return json({
    injectSteps: [{ systemMessage: { systemMessage: messages.join("\n\n") } }],
  });
}

export function emit(result, event, env = process.env) {
  const message =
    result && result.action !== "pass" ? (result.message ?? "") : "";
  const session = event.sessionId;
  if (event.event === "pre-tool") {
    if (message !== "" && result.action !== "warn") {
      return json({
        decision: result.action === "block" ? "deny" : "ask",
        reason: message,
      });
    }
    enqueueWarnings(session, [message], env);
    return passOutput(event.event);
  }
  if (event.event === "prompt") {
    if (message !== "" && result.action === "block") {
      return json({
        injectSteps: [{ errorMessage: { userMessage: message } }],
        terminationBehavior: "terminate",
      });
    }
    return injectSteps(
      [...drainWarnings(session, env), message].filter(Boolean),
      event.event,
    );
  }
  if (event.event === "session-start")
    return injectSteps(message ? [message] : [], event.event);
  enqueueWarnings(session, [message], env);
  if (event.event === "post-tool" && event.harnessEvent === "PostInvocation") {
    return injectSteps(drainWarnings(session, env), event.event);
  }
  return passOutput(event.event);
}
