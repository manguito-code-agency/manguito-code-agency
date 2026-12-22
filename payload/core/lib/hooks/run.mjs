import { resolve } from "node:path";
import { adapters } from "./adapters/index.mjs";
import {
  buildContext,
  fallbackKit,
  inspectWorkspace,
  lapsedKit,
  lapsedWorkspace,
  loadKitSafe,
  skipVariable,
} from "./config.mjs";
import { gates } from "./gates/index.mjs";
import { nativeHome, normalizeMsysPath } from "./msys-paths.mjs";

const RANK = { pass: 0, warn: 1, ask: 2, block: 3 };

export function combine(results) {
  const present = results.filter(
    (result) => result && result.action !== "pass" && result.message,
  );
  if (present.length === 0) return { action: "pass", message: "" };
  const top = Math.max(...present.map((result) => RANK[result.action]));
  const action = Object.keys(RANK).find((name) => RANK[name] === top);
  const message = present
    .filter((result) => result.action === action || action === "warn")
    .map((result) => result.message)
    .join("\n");
  return { action, message };
}

function runGates(event, ctx) {
  const results = [];
  for (const gate of gates) {
    if (!gate.events.includes(event.event)) continue;
    const config = ctx.kit?.gates?.[gate.key];
    if (config?.enabled !== true) continue;
    if (ctx.env[skipVariable(gate.key)] === "1") continue;
    try {
      const result = gate.run(event, { ...ctx, config });
      results.push(result);
      if (gate.key === "guard" && result?.action === "block") break;
    } catch {
      continue;
    }
  }
  return combine(results);
}

function kitFor(trusted, root) {
  if (trusted) return loadKitSafe(trusted);
  return root === null ? fallbackKit() : lapsedKit(root);
}

function dispatch({ adapter, eventName, stdin, env, started }) {
  const normalized = adapter.normalize(stdin, env);
  if (!normalized) return "";
  const event = { ...normalized, event: eventName };
  const homedir = nativeHome(env);
  const starts = [env.CLAUDE_PROJECT_DIR, ...event.workspaceRoots, event.cwd];
  const { workspace: trusted, reason } = inspectWorkspace(starts, {
    env,
    homedir,
  });
  const workspace = trusted ?? resolve(starts.find(Boolean) ?? process.cwd());
  const root =
    reason === null ? null : lapsedWorkspace(starts, { env, homedir });
  const kit = kitFor(trusted, root);
  if (!kit) return "";
  event.workspaceDir = workspace;
  event.paths = event.paths.map((path) =>
    resolve(event.cwd || workspace, normalizeMsysPath(path)),
  );
  const ctx = {
    ...buildContext({
      workspace,
      kit,
      env,
      homedir,
      unreviewed: root,
    }),
    started,
    lapsed: root === null ? null : { root, reason },
  };
  const result = runGates(event, ctx);
  const notice =
    reason !== null && eventName === "session-start"
      ? { action: "warn", message: `Hooks run guard-only here: ${reason}` }
      : null;
  return adapter.emit(combine([result, notice]), event, env);
}

export function runHook({
  harness,
  event: eventName,
  stdin,
  env = process.env,
}) {
  const adapter = adapters[harness];
  if (!adapter) return "";
  const started = Date.now();
  try {
    return (
      dispatch({ adapter, eventName, stdin, env, started }) ||
      adapter.passOutput(eventName)
    );
  } catch {
    return adapter.passOutput(eventName);
  }
}
