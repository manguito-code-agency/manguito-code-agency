import { spawn as nodeSpawn } from "node:child_process";
import { constants, homedir as osHomedir } from "node:os";
import { join } from "node:path";
import { inspectWorkspaceFrom } from "../workspace-root.mjs";
import { trustedEngineDirs } from "../workspace-trust.mjs";
import { defaultCoreDir } from "../compiler/kit.mjs";
import { parseJsonObject } from "../json-object.mjs";
import { readVerifiedLock } from "../lock-verify.mjs";
import { stripUnprintable } from "../printable.mjs";
import { endTree } from "./check-run.mjs";
import { pluginConfigPath, readPluginConfig } from "./config-store.mjs";
import { recordedProblem } from "./contributions.mjs";
import { pluginEnv } from "./env.mjs";
import { isWiredHook } from "./hook-events.mjs";
import { filterHookOutput } from "./hook-output.mjs";
import { changedFiles, pluginRoot } from "./install.mjs";
import { helpLines, signIns } from "./requires.mjs";

const HOOK_DEADLINE_MS = 4_000;
const HOOK_OUTPUT_LIMIT = 65_536;
const INPUT_LIMIT = 16 * 1024 * 1024;
const PIPE_GRACE_MS = 200;
const STOP_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"];
export const INSTALLER_VERBS = new Set([
  "add",
  "remove",
  "list",
  "update",
  "search",
]);
export const PLUGIN_USAGE = "mca.mjs plugin <name> <command> [args...]";
export const HOOK_USAGE = "mca.mjs plugin-hook --plugin <name> --hook <id>";

export class Refusal extends Error {}

function refuse(message) {
  throw new Refusal(message);
}

export function openLock({ starts, env, homedir, coreDir }) {
  const engineDirs = trustedEngineDirs({ env, homedir, coreDir });
  const { workspace, reason } = inspectWorkspaceFrom(starts, {
    coreDir,
    engineDirs,
  });
  if (!workspace) refuse(reason ?? "no trusted workspace here");
  const { state, lock } = readVerifiedLock(workspace, engineDirs);
  if (state !== "verified") refuse("the install record is not verified");
  return { workspace, lock };
}

export function runnablePlugin(name, context) {
  const { workspace, lock } = openLock(context);
  const record = (lock.plugins ?? []).find((item) => item.name === name);
  if (record === undefined) refuse(`${name} is not an installed plugin`);
  if (recordedProblem(record) !== null) {
    refuse(`the install record of ${name} is not usable`);
  }
  if (changedFiles(workspace, record).length > 0) {
    refuse(
      `files of ${name} were changed here, so it is not run; mca doctor names them`,
    );
  }
  return { workspace, record };
}

export function scriptPath({ workspace, record }, script) {
  const recorded = `${pluginRoot(record.name)}/${script}`;
  if (!record.files.includes(recorded)) {
    refuse(`${recorded} is not a recorded file`);
  }
  return join(workspace, recorded);
}

export function scriptEnv(plugin, { env, homedir, platform }) {
  const { workspace, record } = plugin;
  return {
    ...pluginEnv(env),
    MCA_WORKSPACE: workspace,
    MCA_PLUGIN_DIR: join(workspace, pluginRoot(record.name)),
    MCA_PLUGIN_CONFIG: pluginConfigPath(record.name, {
      env,
      homedir,
      platform,
    }),
    MCA_PLUGIN_CHOICES: JSON.stringify(record.choices ?? {}),
  };
}

function halt(signal, platform) {
  if (platform === "win32") process.exit(128 + constants.signals[signal]);
  process.kill(process.pid, signal);
}

export function runScript(script, args, input, context) {
  const { platform, spawn, timeoutMs, limit } = context;
  return new Promise((done) => {
    let child = null;
    const chunks = [];
    let size = 0;
    let settled = false;
    let timer = null;
    let grace = null;
    const release = () => {
      for (const signal of STOP_SIGNALS) process.off(signal, stop);
    };
    const stop = (signal) => {
      release();
      const killer = child === null ? null : endTree(child, context);
      if (killer) killer.on("close", () => halt(signal, platform));
      else halt(signal, platform);
    };
    const finish = (code, failure = null) => {
      if (settled) return;
      settled = true;
      release();
      clearTimeout(timer);
      clearTimeout(grace);
      if (child !== null) {
        endTree(child, context);
        child.stdin?.destroy();
        child.stdout?.destroy();
        child.unref?.();
      }
      const output =
        size <= limit ? Buffer.concat(chunks).toString("utf8") : "";
      done({ code, output, failure: size > limit ? "too large" : failure });
    };
    for (const signal of STOP_SIGNALS) process.on(signal, stop);
    try {
      child = spawn(process.execPath, [script, ...args], {
        cwd: context.workspace,
        env: context.childEnv,
        stdio: ["pipe", "pipe", "ignore"],
        detached: platform !== "win32",
        windowsHide: true,
      });
    } catch {
      finish(null, "could not start");
      return;
    }
    child.stdout.on("data", (chunk) => {
      size += chunk.length;
      if (size <= limit) chunks.push(chunk);
    });
    child.on("error", () => finish(null, "could not start"));
    child.on("exit", (code) => {
      grace = setTimeout(() => finish(code), PIPE_GRACE_MS);
    });
    child.on("close", (code) => finish(code));
    child.stdin.on("error", () => {});
    child.stdin.end(input);
    timer = setTimeout(() => finish(null, "timeout"), timeoutMs);
  });
}

export async function readInput(stream) {
  const chunks = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > INPUT_LIMIT) break;
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

function payloadStarts(input) {
  const parsed = parseJsonObject(input.toString("utf8"));
  if (!parsed.ok) return [];
  const { cwd, workspacePaths } = parsed.value;
  const roots = Array.isArray(workspacePaths) ? workspacePaths : [];
  return [...roots, cwd].filter((item) => typeof item === "string");
}

export function runnerDefaults(options) {
  return {
    env: process.env,
    homedir: osHomedir(),
    platform: process.platform,
    cwd: process.cwd(),
    coreDir: defaultCoreDir,
    spawn: nodeSpawn,
    stdin: process.stdin,
    out: (text) => process.stdout.write(text),
    err: (text) => process.stderr.write(text),
    timeoutMs: HOOK_DEADLINE_MS,
    ...options,
  };
}

function hookFlags(argv) {
  const [first, plugin, second, id, ...rest] = argv;
  const usable =
    first === "--plugin" && second === "--hook" && rest.length === 0 && id;
  return usable ? { plugin, id } : null;
}

export async function runPluginHook(argv, options = {}) {
  const context = runnerDefaults(options);
  try {
    const flags = hookFlags(argv);
    if (flags === null) return 0;
    const input = await readInput(context.stdin);
    const plugin = runnablePlugin(flags.plugin, {
      ...context,
      starts: [
        context.env.CLAUDE_PROJECT_DIR,
        ...payloadStarts(input),
        context.cwd,
      ],
    });
    const hook = (plugin.record.contributions.hooks ?? []).find(
      (item) => item.id === flags.id,
    );
    if (hook === undefined || !isWiredHook(hook)) return 0;
    const run = await runScript(scriptPath(plugin, hook.script), [], input, {
      ...context,
      limit: HOOK_OUTPUT_LIMIT,
      workspace: plugin.workspace,
      childEnv: scriptEnv(plugin, context),
    });
    const output = run.code === 0 && run.failure === null ? run.output : "";
    const reply = filterHookOutput(
      { ...hook, plugin: plugin.record.name },
      output,
    );
    if (reply !== "") context.out(reply);
  } catch {
    return 0;
  }
  return 0;
}

function exitCode(code, signal) {
  if (code !== null) return code;
  return 128 + (constants.signals[signal] ?? 0);
}

function runAttached(script, args, { spawn, childEnv }) {
  const held = () => {};
  process.on("SIGINT", held);
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, [script, ...args], {
      env: childEnv,
      stdio: "inherit",
    });
    child.on("error", fail);
    child.on("exit", (code, signal) => done(exitCode(code, signal)));
  }).finally(() => process.off("SIGINT", held));
}

function commandScript(plugin, command) {
  const commands = plugin.record.contributions.commands ?? {};
  if (!Object.hasOwn(commands, command)) {
    const known = Object.keys(commands).join(", ") || "none";
    refuse(`${plugin.record.name} has no command ${command}; it has: ${known}`);
  }
  return scriptPath(plugin, commands[command]);
}

function signInReminder({ workspace, record }, { env, homedir, platform }) {
  const { requires = [], harnesses } = record.contributions;
  const place = { env, homedir, platform, workspace };
  const stored = readPluginConfig(record.name, place);
  const values = { ...(stored.ok ? stored.values : {}), ...record.choices };
  return signIns(requires, values, platform)
    .flatMap((requirement) =>
      helpLines(record.name, requirement, { platform, harnesses }),
    )
    .map(
      (step) =>
        `mca: the kit cannot check sign-ins; if you have not signed in: ${step}\n`,
    )
    .join("");
}

export async function runPluginCommand(argv, options = {}) {
  const context = runnerDefaults(options);
  const [name, command, ...args] = argv;
  if (INSTALLER_VERBS.has(name)) {
    context.err(
      `mca: plugin ${name} belongs to the mca installer: run mca plugin ${name} with the kit, not this file\n`,
    );
    return 2;
  }
  if (name === undefined || command === undefined) {
    context.err(`Usage: ${PLUGIN_USAGE}\n`);
    return 2;
  }
  try {
    const plugin = runnablePlugin(name, {
      ...context,
      starts: [context.cwd, context.env.CLAUDE_PROJECT_DIR],
    });
    const code = await runAttached(commandScript(plugin, command), args, {
      ...context,
      childEnv: scriptEnv(plugin, context),
    });
    const reminder = command === "test" ? signInReminder(plugin, context) : "";
    if (reminder !== "") context.out(reminder);
    return code;
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    context.err(`mca: ${stripUnprintable(error.message)}\n`);
    return 1;
  }
}
