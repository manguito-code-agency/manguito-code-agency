import {
  enabledNames,
  isShippedConnector,
  shippedNames,
} from "./connectors.mjs";

export const claudeSettingsRel = ".claude/settings.json";
export const mcpRel = ".mcp.json";

export function claudeSettingsEntries(kit, connectors) {
  const known = new Set([...shippedNames(), ...connectors.map((i) => i.name)]);
  const enabled = enabledNames(connectors.filter(isShippedConnector));
  const entries = [];
  if (kit.memory?.claudeAutoMemory !== "on") {
    entries.push(["autoMemoryEnabled", false]);
  }
  entries.push(["enableAllProjectMcpServers", false]);
  entries.push([
    "enabledMcpjsonServers",
    (current) => [
      ...(Array.isArray(current)
        ? current.filter((name) => !known.has(name))
        : []),
      ...enabled,
    ],
  ]);
  return entries;
}

export const claudeAllowPath = "permissions.allow";
export const claudeDenyPath = "permissions.deny";

export function claudeSettingsItems(allowRules = []) {
  return [[claudeAllowPath, allowRules]];
}

export function mcpEntries(connectors) {
  return connectors.map((item) => [
    `mcpServers.${item.name}`,
    { command: item.command, args: item.args },
  ]);
}
