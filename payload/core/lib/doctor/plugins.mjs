import { readFileSync } from "node:fs";
import { join } from "node:path";
import { antigravityPluginHooks } from "../compiler/hooks/antigravity.mjs";
import { pluginHookArgs } from "../compiler/hooks/claude.mjs";
import { claudeSettingsRel } from "../compiler/settings/claude.mjs";
import { defaultCoreDir } from "../compiler/kit.mjs";
import { droppedHelpers, loadRoles } from "../compiler/roles.mjs";
import { parseJsonObject } from "../json-object.mjs";
import { compiledPlugins } from "./plugin-output.mjs";
import { counted } from "../printable.mjs";

function readText(ws, rel) {
  try {
    return readFileSync(join(ws, rel), "utf8");
  } catch {
    return null;
  }
}

function readJson(ws, rel) {
  try {
    const parsed = parseJsonObject(readFileSync(join(ws, rel), "utf8"));
    return parsed.ok ? parsed.value : {};
  } catch {
    return {};
  }
}

function missingHooks(ws, hooks) {
  const settings = readJson(ws, claudeSettingsRel).hooks ?? {};
  const groups = readJson(ws, ".agents/hooks.json");
  const wired = {
    claude: (hook) =>
      JSON.stringify(settings[hook.event] ?? []).includes(
        JSON.stringify(pluginHookArgs(hook)),
      ),
    antigravity: (hook) => {
      const [[key]] = antigravityPluginHooks([hook]);
      return Object.hasOwn(groups, key);
    },
  };
  return hooks
    .filter((hook) => !wired[hook.harness](hook))
    .map(
      (hook) => `${hook.plugin}: hook ${hook.id} is not wired; run mca init`,
    );
}

function unappliedDenies(ws, records, deny) {
  if (deny.length === 0) return [];
  const text = readText(ws, claudeSettingsRel);
  const parsed = text === null ? null : parseJsonObject(text);
  const applied = parsed?.ok ? parsed.value.permissions?.deny : [];
  const open = deny.filter(
    (tool) => !(Array.isArray(applied) && applied.includes(tool)),
  );
  const cause =
    parsed?.ok === false ? "is not plain JSON" : "does not list their denies";
  return records.flatMap((record) => {
    const servers = (record.contributions.connectors ?? []).map(
      (item) => `mcp__${item.name}__`,
    );
    const tools = open.filter((tool) =>
      servers.some((prefix) => tool.startsWith(prefix)),
    );
    return tools.length === 0
      ? []
      : [
          `${record.name}: ${claudeSettingsRel} ${cause}, so these tools are not blocked: ${tools.join(", ")}; fix the file and run mca init`,
        ];
  });
}

export function checkPlugins(add, ctx) {
  const { ws, lock } = ctx;
  if (!lock.plugins?.length) return;
  let problems;
  try {
    const compiled = compiledPlugins(ctx);
    const roles = loadRoles(defaultCoreDir, ws, compiled.roles);
    problems = [
      ...compiled.skipped.map((item) => `${item.path}: ${item.reason}`),
      ...missingHooks(ws, compiled.hooks),
      ...unappliedDenies(ws, lock.plugins, compiled.deny),
      ...droppedHelpers(roles).map(
        ({ role, plugin, helper }) =>
          `${plugin}: role ${role} may not start ${helper}: no ${helper} role that is read-only and lists no agents, write or edit tool`,
      ),
    ];
  } catch (error) {
    problems = [error.message];
  }
  if (problems.length > 0) add("plugins", "warn", problems.join("; "));
  else
    add("plugins", "ok", `${counted(lock.plugins.length, "plugin")} compiled`);
}
