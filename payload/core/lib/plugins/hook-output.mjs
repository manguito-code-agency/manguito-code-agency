import { isObject, parseJsonObject } from "../json-object.mjs";
import { isUnprintable } from "../printable.mjs";

const CONTEXT_EVENTS = new Set([
  "SessionStart",
  "SubagentStart",
  "UserPromptSubmit",
  "UserPromptExpansion",
  "PreToolUse",
  "PostToolUse",
  "PostToolUseFailure",
  "PostToolBatch",
  "PostModelSwitch",
]);
const PLAIN_TEXT_EVENTS = new Set([
  "SessionStart",
  "UserPromptSubmit",
  "UserPromptExpansion",
  "PostModelSwitch",
]);
const INJECT_EVENTS = new Set([
  "SessionStart",
  "PreInvocation",
  "PostInvocation",
]);
const ANTIGRAVITY_PASS = { Stop: { decision: "allow" } };
const CONTEXT_LIMIT = 10_000;
const MESSAGE_LIMIT = 2_000;
const FORGED_LABEL = /^(?:[^\S\n]*\[plugin [^\]\n]*\]?)+[^\S\n]*/gim;

function labelled(plugin, value, limit) {
  if (typeof value !== "string") return null;
  const text = [...value]
    .filter((char) => char === "\n" || !isUnprintable(char))
    .join("")
    .replace(FORGED_LABEL, "");
  if (text === "") return null;
  return `[plugin ${plugin}] ${text}`.slice(0, limit);
}

function claudeContext({ event, plugin }, reply) {
  if (!CONTEXT_EVENTS.has(event)) return null;
  const text = labelled(
    plugin,
    reply.hookSpecificOutput?.additionalContext,
    CONTEXT_LIMIT,
  );
  return text === null
    ? null
    : { hookEventName: event, additionalContext: text };
}

function claudeReply(hook, text) {
  const { event } = hook;
  const parsed = parseJsonObject(text);
  if (!parsed.ok) {
    const plain = PLAIN_TEXT_EVENTS.has(event) && !text.startsWith("{");
    return plain
      ? claudeReply(
          hook,
          JSON.stringify({ hookSpecificOutput: { additionalContext: text } }),
        )
      : "";
  }
  const kept = {};
  const message = labelled(
    hook.plugin,
    parsed.value.systemMessage,
    MESSAGE_LIMIT,
  );
  if (message !== null) kept.systemMessage = message;
  const context = claudeContext(hook, parsed.value);
  if (context !== null) kept.hookSpecificOutput = context;
  return Object.keys(kept).length === 0 ? "" : JSON.stringify(kept);
}

function injectedStep(plugin, step) {
  if (!isObject(step)) return [];
  const ephemeral = labelled(plugin, step.ephemeralMessage, CONTEXT_LIMIT);
  if (ephemeral !== null) return [{ ephemeralMessage: ephemeral }];
  const system = labelled(
    plugin,
    step.systemMessage?.systemMessage,
    CONTEXT_LIMIT,
  );
  return system === null ? [] : [{ systemMessage: { systemMessage: system } }];
}

function antigravityReply({ event, plugin }, text) {
  const parsed = parseJsonObject(text);
  const steps =
    INJECT_EVENTS.has(event) && Array.isArray(parsed.value?.injectSteps)
      ? parsed.value.injectSteps.flatMap((step) => injectedStep(plugin, step))
      : [];
  if (steps.length > 0) return JSON.stringify({ injectSteps: steps });
  return JSON.stringify(ANTIGRAVITY_PASS[event] ?? {});
}

const REPLIES = { claude: claudeReply, antigravity: antigravityReply };

export function filterHookOutput(hook, text) {
  return REPLIES[hook.harness](hook, text.trim());
}
