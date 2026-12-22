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
import { pluginConfigPath } from "./config-store.mjs";
import { recordedProblem } from "./contributions.mjs";
import { pluginEnv } from "./env.mjs";
import { isWiredHook } from "./hook-events.mjs";
import { filterHookOutput } from "./hook-output.mjs";
import { changedFiles, pluginRoot } from "./install.mjs";

const HOOK_DEADLINE_MS = 4_000;
const HOOK_OUTPUT_LIMIT = 65_536;
const INPUT_LIMIT = 16 * 1024 * 1024;
const PIPE_GRACE_MS = 200;
const INSTALLER_VERBS = new Set(["add", "remove", "list", "update", "search"]);
export const PLUGIN_USAGE = "mca.mjs plugin <name> <command> [args...]";
export const HOOK_USAGE = "mca.mjs plugin-hook --plugin <name> --hook <id>";

class Refusal extends Error {}

function refuse(message) {
  throw new Refusal(message);
}

function runnablePlugin(name, { starts, env, homedir, coreDir }) {
  const engineDirs = trustedEngineDirs({ env, homedir, coreDir });
  const { workspace, reason } = inspectWorkspaceFrom(starts, {
    coreDir,
    engineDirs,
  });
  if (!workspace) refuse(reason ?? "no trusted workspace here");
  const { state, lock } = readVerifiedLock(workspace, engineDirs);
  if (state !== "verified") refuse("the install record is not verified");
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

function scriptPath({ workspace, record }, script) {
  const recorded = `${pluginRoot(record.name)}/${script}`;
  if (!record.files.includes(recorded)) {
    refuse(`${recorded} is not a recorded file`);
  }
  return join(workspace, recorded);
}

function scriptEnv(plugin, { env, homedir, platform }) {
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

function runHookScript(script, input, context) {
  const { platform, spawn, timeoutMs } = context;
  return new Promise((done) => {
    let child = null;
    const chunks = [];
    let size = 0;
    let settled = false;
    let timer = null;
    let grace = null;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(grace);
      if (child !== null) {
        endTree(child, context);
        child.stdin?.destroy();
        child.stdout?.destroy();
        child.unref?.();
      }
      const usable = ok && size <= HOOK_OUTPUT_LIMIT;
      done(usable ? Buffer.concat(chunks).toString("utf8") : "");
    };
    try {
      child = spawn(process.execPath, [script], {
        cwd: context.workspace,
        env: context.childEnv,
        stdio: ["pipe", "pipe", "ignore"],
        detached: platform !== "win32",
        windowsHide: true,
      });
    } catch {
      finish(false);
      return;
    }
    child.stdout.on("data", (chunk) => {
      size += chunk.length;
      if (size <= HOOK_OUTPUT_LIMIT) chunks.push(chunk);
    });
    child.on("error", () => finish(false));
    child.on("exit", (code) => {
      grace = setTimeout(() => finish(code === 0), PIPE_GRACE_MS);
    });
    child.on("close", (code) => finish(code === 0));
    child.stdin.on("error", () => {});
    child.stdin.end(input);
    timer = setTimeout(() => finish(false), timeoutMs);
  });
}

async function readInput(stream) {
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

function defaults(options) {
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
  const context = defaults(options);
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
    const output = await runHookScript(scriptPath(plugin, hook.script), input, {
      ...context,
      workspace: plugin.workspace,
      childEnv: scriptEnv(plugin, context),
    });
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

export async function runPluginCommand(argv, options = {}) {
  const context = defaults(options);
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
    return await runAttached(commandScript(plugin, command), args, {
      ...context,
      childEnv: scriptEnv(plugin, context),
    });
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    context.err(`mca: ${stripUnprintable(error.message)}\n`);
    return 1;
  }
}
