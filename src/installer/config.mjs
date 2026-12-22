import {
  claudeHooks,
  claudeHookMarkers,
} from "../../payload/core/lib/compiler/hooks/claude.mjs";
import { isDeepStrictEqual } from "node:util";
import {
  antigravityHooks,
  antigravityPluginHooks,
} from "../../payload/core/lib/compiler/hooks/antigravity.mjs";
import { HOOK_SCRIPT } from "../../payload/core/lib/compiler/hooks/shared.mjs";
import {
  claudeAllowPath,
  claudeDenyPath,
  claudeSettingsEntries,
  claudeSettingsItems,
  claudeSettingsRel,
  mcpEntries,
  mcpRel,
} from "../../payload/core/lib/compiler/settings/claude.mjs";
import {
  readConnectors,
  serverConfig,
} from "../../payload/core/lib/compiler/settings/connectors.mjs";
import { antigravityMcpRel } from "../../payload/core/lib/compiler/settings/antigravity.mjs";
import {
  mergeHooks,
  mergeOwned,
  mergeOwnedItems,
  releaseOwned,
  releaseOwnedItems,
  parseJsonObject,
} from "./json-merge.mjs";
import { isHelpersMap } from "../../payload/core/lib/compiler/sync.mjs";
import { isAutoRestorable } from "./prior-policy.mjs";

export const antigravityHooksRel = ".agents/hooks.json";

export function withoutHelpers(rel, value) {
  const { helpers, ...rest } = value;
  const kits =
    rel === antigravityHooksRel &&
    helpers !== undefined &&
    isHelpersMap(helpers) &&
    Object.keys(helpers).length > 0;
  return kits ? rest : value;
}

export function isKitOnlyHooks(text) {
  const parsed = parseJsonObject(text ?? "");
  if (!parsed.ok) return false;
  const fresh = antigravityHooks();
  return Object.entries(
    withoutHelpers(antigravityHooksRel, parsed.value),
  ).every(([key, value]) => isDeepStrictEqual(value, fresh[key]));
}

const hookMarkers = { [claudeSettingsRel]: claudeHookMarkers };

function harnessOn(kit, id) {
  return kit.harnesses?.[id]?.enabled === true;
}

export function hookScripts(kit) {
  const wired = ["claude", "antigravity"].some((id) => harnessOn(kit, id));
  return wired ? [HOOK_SCRIPT] : [];
}

function claudeItems(claude, allowRules, plugins) {
  const deny = claude ? plugins.deny : [];
  const allow =
    claude && allowRules !== null ? claudeSettingsItems(allowRules) : [];
  return {
    items: [...allow, [claudeDenyPath, deny]],
    frozen: claude && allowRules === null ? [claudeAllowPath] : [],
    insisted: [claudeDenyPath],
  };
}

function pluginHooks(plugins, harness) {
  return plugins.hooks.filter((hook) => hook.harness === harness);
}

function serverKey(name) {
  return `mcpServers.${name}`;
}

function pluginServers(plugins, harness) {
  return plugins.connectors
    .filter((item) => item.harnesses.includes(harness))
    .map((item) => [serverKey(item.name), serverConfig(item, harness)]);
}

function serverDocument(rel, shipped, plugins, { harness, on, listed }) {
  const fromPlugins = on ? pluginServers(plugins, harness) : [];
  return {
    rel,
    desired: [...shipped, ...fromPlugins],
    items: [],
    hooks: {},
    servers: true,
    listed,
    foreign: new Set(fromPlugins.map(([key]) => key)),
    held: plugins.held.flatMap((plugin) => plugin.connectors.map(serverKey)),
  };
}

export function configDocuments(
  kit,
  {
    allowRules = null,
    claudeVersion = null,
    plugins = { connectors: [], held: [], hooks: [], deny: [] },
  } = {},
) {
  const connectors = readConnectors(kit);
  const claude = harnessOn(kit, "claude");
  const listed = connectors.map((item) => serverKey(item.name));
  return [
    {
      rel: claudeSettingsRel,
      desired: claude ? claudeSettingsEntries(kit, connectors) : [],
      ...claudeItems(claude, allowRules, plugins),
      hooks: claude
        ? claudeHooks({
            claudeVersion,
            plugins: pluginHooks(plugins, "claude"),
          })
        : {},
    },
    serverDocument(
      mcpRel,
      claude ? mcpEntries(connectors.filter((item) => item.enabled)) : [],
      plugins,
      { harness: "claude", on: claude, listed },
    ),
    serverDocument(antigravityMcpRel, [], plugins, {
      harness: "antigravity",
      on: harnessOn(kit, "antigravity"),
      listed,
    }),
    {
      rel: antigravityHooksRel,
      desired: harnessOn(kit, "antigravity")
        ? [
            ...Object.entries(antigravityHooks()),
            ...antigravityPluginHooks(pluginHooks(plugins, "antigravity")),
          ]
        : [],
      items: [],
      hooks: {},
    },
  ];
}

export function isEmptyDocument(document) {
  return (
    document.desired.length === 0 &&
    (document.items ?? []).every(([, list]) => list.length === 0) &&
    Object.keys(document.hooks).length === 0
  );
}

function withHooks(value, rel, groups) {
  const markers = hookMarkers[rel];
  return markers === undefined ? value : mergeHooks(value, groups, markers);
}

function nonEmpty(map) {
  const kept = Object.entries(map).filter(([, list]) => list.length > 0);
  return kept.length > 0 ? Object.fromEntries(kept) : null;
}

function itemPaths(document, previous) {
  return [
    ...new Set([
      ...document.items.map(([path]) => path),
      ...Object.keys(previous.items ?? {}),
      ...Object.keys(previous.declined ?? {}),
    ]),
  ].filter((path) => !document.frozen?.includes(path));
}

function carried(document, record) {
  return Object.fromEntries(
    (document.frozen ?? [])
      .filter((path) => record?.[path] !== undefined)
      .map((path) => [path, record[path]]),
  );
}

export function mergeDocument(current, document, previous = {}) {
  const merged = mergeOwned(current, document.desired, previous);
  const wanted = new Map(document.items);
  let value = merged.value;
  const items = carried(document, previous.items);
  const declined = carried(document, previous.declined);
  const removed = [];
  for (const path of itemPaths(document, previous)) {
    const result = mergeOwnedItems(
      value,
      path,
      wanted.get(path) ?? [],
      previous,
      { insist: document.insisted?.includes(path) },
    );
    value = result.value;
    items[path] = result.items;
    declined[path] = result.declined;
    if (!document.insisted?.includes(path)) removed.push(...result.removed);
  }
  return {
    ...merged,
    value: withHooks(value, document.rel, document.hooks),
    items: nonEmpty(items),
    declined: nonEmpty(declined),
    removed,
  };
}

export function releaseDocument(current, rel, entry) {
  const released = releaseOwned(current, entry, (key, value, now) =>
    isAutoRestorable(rel, key, value, now),
  );
  let value = released.value;
  const removed = [];
  for (const path of Object.keys(entry.items ?? {})) {
    const result = releaseOwnedItems(value, path, entry);
    value = result.value;
    if (path !== claudeDenyPath) removed.push(...result.removed);
  }
  return {
    ...released,
    value: withHooks(value, rel, {}),
    removed,
  };
}
