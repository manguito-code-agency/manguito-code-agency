import { spawn as nodeSpawn } from "node:child_process";
import {
  accessSync,
  constants,
  mkdtempSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { extname, isAbsolute, join } from "node:path";
import { isInside } from "../hooks/paths.mjs";

export const CHECK_TIMEOUT_MS = 10_000;
export const OUTPUT_LIMIT = 65_536;
const CLOSE_GRACE_MS = 500;
const DEFAULT_PATHEXT = ".COM;.EXE;.BAT;.CMD";
const DIRECT = new Set([".exe", ".com"]);
const BATCH = new Set([".cmd", ".bat"]);

const PASSED_ENV = [
  "HOME",
  "USER",
  "LOGNAME",
  "USERNAME",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "PROGRAMDATA",
  "SYSTEMROOT",
  "SYSTEMDRIVE",
  "TEMP",
  "TMP",
  "TMPDIR",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_STATE_HOME",
  "XDG_CACHE_HOME",
  "XDG_RUNTIME_DIR",
  "DBUS_SESSION_BUS_ADDRESS",
];

function envValue(env, name, platform) {
  if (platform !== "win32") return env[name];
  const key = Object.keys(env).find((item) => item.toUpperCase() === name);
  return key === undefined ? undefined : env[key];
}

function realOrSame(path) {
  try {
    return realpathSync.native(path);
  } catch {
    return path;
  }
}

function insideWorkspace(path, workspace) {
  return (
    isInside(path, workspace) ||
    isInside(realOrSame(path), realOrSame(workspace))
  );
}

function pathFolders({ env, platform, workspace }) {
  const separator = platform === "win32" ? ";" : ":";
  return (envValue(env, "PATH", platform) ?? "")
    .split(separator)
    .filter(
      (folder) => isAbsolute(folder) && !insideWorkspace(folder, workspace),
    );
}

function candidateNames(name, { env, platform }) {
  if (platform !== "win32") return [name];
  const extensions = (envValue(env, "PATHEXT", platform) ?? DEFAULT_PATHEXT)
    .split(";")
    .filter(Boolean)
    .map((extension) => extension.toLowerCase());
  if (extensions.includes(extname(name).toLowerCase())) return [name];
  return extensions.map((extension) => `${name}${extension}`);
}

function isProgram(path, platform) {
  try {
    if (!statSync(path).isFile()) return false;
    if (platform !== "win32") accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function unmet(reason) {
  return { ok: false, reason };
}

function usable(file, name, { platform, workspace }) {
  if (insideWorkspace(file, workspace)) {
    return unmet(`${name} on PATH is a link into the workspace`);
  }
  if (platform !== "win32") return { ok: true, file };
  const extension = extname(file).toLowerCase();
  if (DIRECT.has(extension)) return { ok: true, file };
  const kind = BATCH.has(extension) ? "a batch file" : "not a program";
  return unmet(
    `${name} is ${kind} (${extension}); the kit starts programs without a shell and cannot check it`,
  );
}

export function resolveProgram(name, context) {
  const names = /[\\/]/.test(name) ? [] : candidateNames(name, context);
  for (const folder of pathFolders(context)) {
    for (const candidate of names) {
      const file = join(folder, candidate);
      if (isProgram(file, context.platform)) return usable(file, name, context);
    }
  }
  return unmet(`${name} was not found on PATH outside the workspace`);
}

export function checkEnv(context) {
  const { env, platform } = context;
  const separator = platform === "win32" ? ";" : ":";
  const names =
    platform === "win32" ? [...PASSED_ENV, "PATHEXT"] : [...PASSED_ENV];
  const passed = names
    .map((name) => [name, envValue(env, name, platform)])
    .filter(([, value]) => value !== undefined);
  return {
    ...Object.fromEntries(passed),
    PATH: pathFolders(context).join(separator),
  };
}

export function endTree(child, { platform, env, spawn }) {
  if (child.pid === undefined) return;
  if (platform === "win32") {
    const root = envValue(env, "SYSTEMROOT", platform) ?? "C:\\Windows";
    spawn(
      join(root, "System32", "taskkill.exe"),
      ["/T", "/F", "/PID", String(child.pid)],
      { stdio: "ignore", windowsHide: true },
    ).on("error", () => child.kill());
    return;
  }
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    child.kill("SIGKILL");
  }
}

export function runProgram(file, args, context) {
  const { platform, spawn = nodeSpawn, timeoutMs = CHECK_TIMEOUT_MS } = context;
  const cwd = mkdtempSync(join(tmpdir(), "mca-check-"));
  const output = { stdout: [], stderr: [] };
  let size = 0;
  return new Promise((done) => {
    let child = null;
    let timer = null;
    let grace = null;
    let status = null;
    let timedOut = false;
    let settled = false;
    const finish = (failed) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(grace);
      child?.stdout.destroy();
      child?.stderr.destroy();
      rmSync(cwd, { recursive: true, force: true, maxRetries: 3 });
      const text = [...output.stdout, ...output.stderr];
      done({
        status,
        timedOut,
        failed,
        output: Buffer.concat(text).toString("utf8"),
      });
    };
    const end = () => {
      endTree(child, { ...context, spawn });
      grace ??= setTimeout(() => finish(false), CLOSE_GRACE_MS);
    };
    const keep = (name) => (chunk) => {
      const part = Buffer.from(chunk).subarray(0, OUTPUT_LIMIT - size);
      size += part.length;
      if (part.length > 0) output[name].push(part);
    };
    try {
      child = spawn(file, args, {
        cwd,
        env: checkEnv(context),
        shell: false,
        stdio: ["ignore", "pipe", "pipe"],
        detached: platform !== "win32",
        windowsHide: true,
      });
    } catch {
      finish(true);
      return;
    }
    child.stdout.on("data", keep("stdout"));
    child.stderr.on("data", keep("stderr"));
    child.on("error", () => finish(true));
    child.on("exit", (code) => {
      status = code;
      end();
    });
    child.on("close", (code) => {
      status = code;
      finish(false);
    });
    timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
      end();
    }, timeoutMs);
  });
}
