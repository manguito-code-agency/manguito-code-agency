import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { antigravityHooks } from "../compiler/hooks/antigravity.mjs";
import {
  ALLOWED_TIERS,
  KNOWN_TOOLS,
  RESERVED_NAMES,
} from "../compiler/targets/antigravity.mjs";
import { claudeHooks } from "../compiler/hooks/claude.mjs";
import { claudeSettingsRel, mcpRel } from "../compiler/settings/claude.mjs";
import {
  enabledNames,
  isShippedConnector,
  readConnectors,
} from "../compiler/settings/connectors.mjs";
import { parseJsonObject } from "../json-object.mjs";
import { overlayNames } from "../safe-path.mjs";
import {
  checkClaudeVersion,
  checkGuardTimeout,
  detectClaudeVersion,
} from "./claude-version.mjs";
import { installedPlugins } from "./plugin-output.mjs";

const ANTIGRAVITY_HOOKS_REL = ".agents/hooks.json";
const OVERLAY_ROLES_REL = ".agents/overlay/roles";
const OLD_ANTIGRAVITY_TIERS = {
  deep: "pro",
  standard: "flash",
  fast: "flash_lite",
};

function readJsonObject(path) {
  if (!existsSync(path)) return null;
  const parsed = parseJsonObject(readFileSync(path, "utf8"));
  return parsed.ok ? parsed.value : undefined;
}

function entriesOf(list) {
  return list.flatMap((group) =>
    (group.hooks ?? [group]).map(
      (hook) =>
        `${group.matcher ?? ""}\u0000${hook.command}\u0000${(hook.args ?? []).join("\u0000")}`,
    ),
  );
}

function missingEvents(expected, actualFor) {
  return Object.entries(expected)
    .filter(([event, list]) => {
      const present = entriesOf(actualFor(event) ?? []);
      return !entriesOf(list).every((command) => present.includes(command));
    })
    .map(([event]) => event);
}

function reportHooks(add, id, file, missing) {
  if (missing === undefined) {
    add(id, "warn", `${file} is not plain JSON; cannot verify`);
  } else if (missing.length === 0) {
    add(id, "ok", `kit hook entries present in ${file}`);
  } else {
    add(
      id,
      "fail",
      `${file} lacks kit hooks: ${missing.join(", ")}; run mca init`,
    );
  }
}

function checkClaudeHooks(add, settings) {
  const missing =
    settings === undefined
      ? undefined
      : missingEvents(claudeHooks(), (event) => settings?.hooks?.[event]);
  reportHooks(add, "hooks-claude", claudeSettingsRel, missing);
}

function checkAutoMemory(add, settings, kit) {
  if (settings === undefined) {
    add(
      "auto-memory",
      "warn",
      `${claudeSettingsRel} is not plain JSON; cannot verify`,
    );
  } else if (kit.memory?.claudeAutoMemory === "off") {
    if (settings?.autoMemoryEnabled === false) {
      add("auto-memory", "ok", "Claude auto-memory is off");
    } else {
      add(
        "auto-memory",
        "warn",
        "autoMemoryEnabled is not false; run mca init",
      );
    }
  }
}

function pluginServers(ctx, mcp) {
  const plugins = installedPlugins(ctx);
  if (plugins === null) return [];
  const names = [
    ...plugins.connectors
      .filter((item) => item.harnesses?.includes("claude"))
      .map((item) => item.name),
    ...plugins.held.flatMap((plugin) => plugin.connectors),
  ];
  return [...new Set(names)].filter((name) =>
    Object.hasOwn(mcp?.mcpServers ?? {}, name),
  );
}

function connectorSummary(enabled, fromPlugins) {
  const own = enabled.length === 0 ? [] : [`enabled: ${enabled.join(", ")}`];
  if (fromPlugins.length === 0) return own[0] ?? "none enabled";
  return [
    own[0] ?? "none enabled in kit.json",
    `${fromPlugins.length} from plugins: ${fromPlugins.join(", ")}`,
  ].join("; ");
}

function checkConnectors(add, ctx, settings) {
  const { ws, kit } = ctx;
  const connectors = readConnectors(kit);
  const enabled = enabledNames(connectors);
  const mcp = readJsonObject(join(ws, mcpRel));
  const listed = Array.isArray(settings?.enabledMcpjsonServers)
    ? settings.enabledMcpjsonServers
    : [];
  const shipped = new Set(
    connectors.filter(isShippedConnector).map((item) => item.name),
  );
  const unwired = enabled.filter(
    (name) =>
      !mcp?.mcpServers?.[name] || (shipped.has(name) && !listed.includes(name)),
  );
  const leaked = connectors
    .filter((item) => !item.enabled && listed.includes(item.name))
    .map((item) => item.name);
  if (unwired.length > 0) {
    add(
      "connectors",
      "warn",
      `enabled but not wired: ${unwired.join(", ")}; run mca connectors on`,
    );
  } else if (leaked.length > 0) {
    add(
      "connectors",
      "warn",
      `disabled but listed in enabledMcpjsonServers: ${leaked.join(", ")}; run mca connectors off`,
    );
  } else {
    add("connectors", "ok", connectorSummary(enabled, pluginServers(ctx, mcp)));
  }
}

function checkUserConnectors(add, homedir) {
  const user = readJsonObject(join(homedir, ".claude.json"));
  const outside = Object.keys(user?.mcpServers ?? {});
  if (outside.length > 0) {
    add(
      "connectors-outside",
      "warn",
      `user-level connectors (reported only): ${outside.join(", ")}`,
    );
  }
}

export function checkClaude(add, ctx) {
  if (ctx.kit.harnesses?.claude?.enabled !== true) return;
  const settings = readJsonObject(join(ctx.ws, claudeSettingsRel));
  checkClaudeHooks(add, settings);
  const version = (ctx.claudeVersion ?? detectClaudeVersion)();
  checkClaudeVersion(add, version);
  checkGuardTimeout(add, version, settings);
  checkAutoMemory(add, settings, ctx.kit);
  checkConnectors(add, ctx, settings);
  checkUserConnectors(add, ctx.homedir);
}

function checkModels(add, kit) {
  const tiers = kit.tiers?.antigravity ?? {};
  const bad = Object.entries(tiers).filter(
    ([, value]) =>
      value !== "" && !ALLOWED_TIERS.includes(String(value).toLowerCase()),
  );
  if (bad.length > 0) {
    const [tier, value] = bad[0];
    add(
      "antigravity-models",
      "fail",
      `tiers.antigravity.${tier} "${String(value)}" is not one of ${ALLOWED_TIERS.join(", ")}; Antigravity skips an agent with any other model`,
    );
    return;
  }
  if (isDeepStrictEqual(tiers, OLD_ANTIGRAVITY_TIERS)) {
    add(
      "antigravity-models",
      "warn",
      "tiers.antigravity is still the 0.1.x default (deep pro, standard flash, fast flash_lite); run mca upgrade",
    );
    return;
  }
  const text = Object.entries(tiers)
    .map(([tier, value]) => `${tier} ${value === "" ? "(omitted)" : value}`)
    .join(", ");
  add("antigravity-models", "ok", text);
}

function overlayFiles(ws) {
  try {
    return overlayNames(ws, OVERLAY_ROLES_REL);
  } catch {
    return [];
  }
}

function checkRoleNames(add, ws) {
  const reserved = overlayFiles(ws).filter((file) =>
    RESERVED_NAMES.includes(file.slice(0, -3).toLowerCase()),
  );
  if (reserved.length === 0) {
    add("antigravity-role-names", "ok", "no overlay role uses a reserved name");
    return;
  }
  add(
    "antigravity-role-names",
    "fail",
    `${reserved.map((file) => `${OVERLAY_ROLES_REL}/${file}`).join(", ")} uses a name Antigravity reserves (${RESERVED_NAMES.join(", ")}); rename it`,
  );
}

function checkTools(add, kit) {
  const mapped = Object.values(kit.tools?.antigravity ?? {}).flat();
  const unknown = [...new Set(mapped)].filter(
    (name) => !KNOWN_TOOLS.includes(name),
  );
  if (unknown.length === 0) {
    add("antigravity-tools", "ok", "every mapped tool name is known");
    return;
  }
  add(
    "antigravity-tools",
    "warn",
    `tools.antigravity has names unknown to the kit: ${unknown.join(", ")}; an unknown tool name can hang a subagent`,
  );
}

export function checkAntigravity(add, { ws, kit }) {
  if (kit.harnesses?.antigravity?.enabled !== true) return;
  checkModels(add, kit);
  checkRoleNames(add, ws);
  checkTools(add, kit);
  const doc = readJsonObject(join(ws, ANTIGRAVITY_HOOKS_REL));
  const missing =
    doc === undefined
      ? undefined
      : Object.entries(antigravityHooks()).flatMap(([name, events]) =>
          missingEvents(events, (event) => doc?.[name]?.[event]).map(
            (event) => `${name}.${event}`,
          ),
        );
  reportHooks(add, "hooks-antigravity", ANTIGRAVITY_HOOKS_REL, missing);
}
