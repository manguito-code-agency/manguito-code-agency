import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sha256 } from "../digest.mjs";
import { readPluginConfig } from "../plugins/config-store.mjs";
import { pluginRoot } from "../plugins/install.mjs";
import { MANIFEST_FILE, parseManifest } from "../plugins/manifest.mjs";
import {
  findUnmet,
  helpLines,
  signIns,
  systemProblem,
} from "../plugins/requires.mjs";

export const AUTH_CHECK_MS = 5_000;
const ONLINE = "may go online";

function manifestRequires(ws, record) {
  const rel = `${pluginRoot(record.name)}/${MANIFEST_FILE}`;
  try {
    const source = readFileSync(join(ws, rel));
    if (sha256(source) !== record.hashes[rel]) return null;
    const parsed = parseManifest(source.toString("utf8"));
    return parsed.ok ? parsed.manifest.requires : null;
  } catch {
    return null;
  }
}

function unmetText(name, { requirement, label, reason, help }) {
  const online = requirement.kind === "auth" ? ` (${ONLINE})` : "";
  return [`${name}: ${label}${online}: ${reason}`, ...help].join("; ");
}

async function checkPlugin(add, record, context) {
  const { ws, homedir, env, platform, spawn, authTimeoutMs } = context;
  const place = { env, homedir, platform, workspace: ws };
  const requires =
    manifestRequires(ws, record) ?? record.contributions.requires;
  if (requires.length === 0) return;
  const stored = readPluginConfig(record.name, place);
  if (!stored.ok) {
    add("plugin-requires", "warn", `${record.name}: ${stored.reason}`);
    return;
  }
  const plugin = {
    name: record.name,
    requires,
    harnesses: record.contributions.harnesses,
    values: { ...stored.values, ...record.choices },
  };
  const run = { ...place, spawn };
  const unmet = [
    ...(await findUnmet(plugin, run, { kinds: ["config", "tool"] })),
    ...(await findUnmet(
      plugin,
      { ...run, timeoutMs: authTimeoutMs ?? AUTH_CHECK_MS },
      { kinds: ["auth"] },
    )),
  ];
  for (const entry of unmet) {
    add("plugin-requires", "warn", unmetText(record.name, entry));
  }
  const waiting = signIns(requires, plugin.values, platform);
  for (const requirement of waiting) {
    const steps = helpLines(record.name, requirement, {
      platform,
      harnesses: plugin.harnesses,
    });
    add(
      "plugin-requires",
      "ok",
      `${record.name}: sign-in for connector ${requirement.connector} is checked in your agent app; if you have not signed in: ${steps.join("; ")}`,
    );
  }
  if (unmet.length + waiting.length > 0) return;
  const online = requires.some((item) => item.kind === "auth");
  add(
    "plugin-requires",
    "ok",
    `${record.name}: requirements met${online ? ` (sign-in checks ${ONLINE})` : ""}`,
  );
}

export async function checkPluginRequires(add, context) {
  const { lock, env = process.env, platform = process.platform } = context;
  const here = (lock.plugins ?? []).filter(
    (record) => systemProblem(record.contributions.systems, platform) === null,
  );
  for (const record of here) {
    await checkPlugin(add, record, { ...context, env, platform });
  }
}
