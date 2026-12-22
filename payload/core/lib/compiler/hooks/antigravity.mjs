import * as adapter from "../../hooks/adapters/antigravity.mjs";
import { HOOK_SCRIPT, commandEntry, matcherFor } from "./shared.mjs";

export const antigravityGroupPrefix = "mca-";

export function antigravityCommand(event) {
  return `node ./${HOOK_SCRIPT.slice(".agents/".length)} hook --harness antigravity --event ${event}`;
}

export function antigravityHooks() {
  const groups = {};
  for (const [harnessEvent, event] of Object.entries(adapter.events)) {
    const matcher = matcherFor(adapter, harnessEvent, event);
    const entry = commandEntry(antigravityCommand(event));
    const name = `${antigravityGroupPrefix}${event}`;
    groups[name] ??= {};
    groups[name][harnessEvent] = [
      matcher === null ? entry : { matcher, hooks: [entry] },
    ];
  }
  return groups;
}

export const antigravityPluginPrefix = `${antigravityGroupPrefix}plugin-`;

const TOOL_EVENTS = new Set(["PostToolUse"]);

export function antigravityPluginHooks(hooks) {
  return hooks.map(({ plugin, id, event, matcher }) => {
    const entry = commandEntry(
      `node ./${HOOK_SCRIPT.slice(".agents/".length)} plugin-hook --plugin ${plugin} --hook ${id}`,
    );
    const group = TOOL_EVENTS.has(event)
      ? { matcher: matcher || "*", hooks: [entry] }
      : entry;
    return [`${antigravityPluginPrefix}${plugin}-${id}`, { [event]: [group] }];
  });
}
