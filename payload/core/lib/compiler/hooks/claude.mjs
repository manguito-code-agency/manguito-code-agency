import * as adapter from "../../hooks/adapters/claude.mjs";
import { supportsOnFailure } from "../../doctor/claude-version.mjs";
import { LEGACY_CLI_REL } from "../../legacy-names.mjs";
import { HOOK_SCRIPT, execEntry, matcherFor } from "./shared.mjs";

const SCRIPT = HOOK_SCRIPT;

const PLUGIN_VERB = "plugin-hook";

function markerFor(script) {
  return {
    shellForm: `node "$CLAUDE_PROJECT_DIR/${script}" hook`,
    script: `\${CLAUDE_PROJECT_DIR}/${script}`,
  };
}

export const claudeHookMarkers = [
  markerFor(SCRIPT),
  markerFor(LEGACY_CLI_REL),
  { script: `\${CLAUDE_PROJECT_DIR}/${SCRIPT}`, verb: PLUGIN_VERB },
];

export function claudeArgs(event) {
  return [
    `\${CLAUDE_PROJECT_DIR}/${SCRIPT}`,
    "hook",
    "--harness",
    "claude",
    "--event",
    event,
  ];
}

export function pluginHookArgs({ plugin, id }) {
  return [
    `\${CLAUDE_PROJECT_DIR}/${SCRIPT}`,
    PLUGIN_VERB,
    "--plugin",
    plugin,
    "--hook",
    id,
  ];
}

function pluginGroup(hook) {
  const group = { hooks: [execEntry("node", pluginHookArgs(hook))] };
  const { matcher } = hook;
  return matcher && matcher !== "*" ? { matcher, ...group } : group;
}

const FAIL_CLOSED_EVENTS = new Set(["PreToolUse"]);

export function claudeHooks({ claudeVersion = null, plugins = [] } = {}) {
  const hooks = {};
  for (const [harnessEvent, event] of Object.entries(adapter.events)) {
    const matcher = matcherFor(adapter, harnessEvent, event);
    const failClosed =
      FAIL_CLOSED_EVENTS.has(harnessEvent) && supportsOnFailure(claudeVersion);
    const group = {
      hooks: [
        execEntry(
          "node",
          claudeArgs(event),
          failClosed ? { onFailure: "block" } : {},
        ),
      ],
    };
    hooks[harnessEvent] = [matcher === null ? group : { matcher, ...group }];
  }
  for (const hook of plugins) {
    hooks[hook.event] = [...(hooks[hook.event] ?? []), pluginGroup(hook)];
  }
  return hooks;
}
