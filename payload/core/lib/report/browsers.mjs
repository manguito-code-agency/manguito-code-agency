import { spawn as nodeSpawn } from "node:child_process";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, posix, win32 } from "node:path";
import { canonicalPath } from "../canonical-path.mjs";
import { removeTree } from "../fs-retry.mjs";
import { stripUnprintable } from "../printable.mjs";
import { BrowserError, createClient } from "./cdp.mjs";
import { withinWorkspace } from "./paths.mjs";

const MAC_APPS = ["Google Chrome", "Chromium", "Microsoft Edge"];
const LINUX_NAMES = [
  "google-chrome-stable",
  "google-chrome",
  "chromium",
  "chromium-browser",
  "microsoft-edge-stable",
  "microsoft-edge",
];
const WINDOWS_PROGRAMS = [
  "Microsoft\\Edge\\Application\\msedge.exe",
  "Google\\Chrome\\Application\\chrome.exe",
];
const WINDOWS_ROOTS = ["ProgramFiles", "ProgramFiles(x86)", "LocalAppData"];
const DRIVE_PATH = /^[A-Za-z]:[\\/]/;
const KEPT_ENV = new Set(
  [
    "PATH",
    "HOME",
    "USERPROFILE",
    "TMPDIR",
    "TEMP",
    "TMP",
    "SystemRoot",
    "LOCALAPPDATA",
    "LANG",
  ].map((name) => name.toUpperCase()),
);
const STDERR_BYTES = 4096;
const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"];

export const TIMINGS = {
  runMs: 120_000,
  quietMs: 500,
  idleMs: 15_000,
  settleMs: 4000,
  exitMs: 5000,
};

export const OFFLINE_ARGUMENTS = [
  "--host-resolver-rules=MAP * ~NOTFOUND",
  "--proxy-server=127.0.0.1:9",
  "--proxy-bypass-list=<-loopback>",
];

export const SCRIPTS_OFF_ARGUMENT = "--blink-settings=scriptEnabled=false";

export const baseArguments = (profile) => [
  "--headless",
  "--remote-debugging-pipe",
  `--user-data-dir=${profile}`,
  "--no-first-run",
  "--no-default-browser-check",
  "--disable-extensions",
  "--disable-default-apps",
  "--disable-sync",
  "--disable-background-networking",
  "--disable-component-update",
  "--disable-domain-reliability",
  "--disable-breakpad",
  "--use-mock-keychain",
  "--password-store=basic",
];

function envValue(env, name) {
  const key = Object.keys(env).find(
    (candidate) => candidate.toLowerCase() === name.toLowerCase(),
  );
  return key === undefined ? undefined : env[key];
}

export const browserEnv = (env) =>
  Object.fromEntries(
    Object.entries(env).filter(([name]) => KEPT_ENV.has(name.toUpperCase())),
  );

const macCandidates = ({ home }) =>
  ["/Applications", posix.join(home, "Applications")].flatMap((root) =>
    MAC_APPS.map((app) =>
      posix.join(root, `${app}.app`, "Contents", "MacOS", app),
    ),
  );

function linuxCandidates({ env, workspace }) {
  const folders = String(env.PATH ?? "")
    .split(":")
    .filter((dir) => posix.isAbsolute(dir) && !withinWorkspace(workspace, dir));
  const found = ["/usr/bin", ...folders].flatMap((dir) =>
    LINUX_NAMES.map((name) => posix.join(dir, name)),
  );
  found.splice(LINUX_NAMES.length, 0, "/snap/bin/chromium");
  return [...new Set(found)];
}

function windowsCandidates({ env }) {
  const roots = WINDOWS_ROOTS.map((name) => envValue(env, name)).filter(
    (root) => DRIVE_PATH.test(root ?? ""),
  );
  return WINDOWS_PROGRAMS.flatMap((program) =>
    roots.map((root) => win32.join(root, program)),
  );
}

const CANDIDATES = {
  darwin: macCandidates,
  linux: linuxCandidates,
  win32: windowsCandidates,
};

function isRegularFile(path) {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function usable(path, { workspace, isFile, realpath }) {
  if (!isFile(path)) return "not a file";
  if (withinWorkspace(workspace, path)) return "inside the workspace";
  try {
    if (withinWorkspace(workspace, realpath(path))) {
      return "inside the workspace";
    }
  } catch {
    return "not a file";
  }
  return null;
}

export function findBrowser({
  workspace,
  platform = process.platform,
  env = process.env,
  home = homedir(),
  isFile = isRegularFile,
  realpath = canonicalPath,
}) {
  const looked = CANDIDATES[platform]?.({ env, home, workspace }) ?? [];
  const checks = { workspace, isFile, realpath };
  const path = looked.find((entry) => usable(entry, checks) === null);
  return { path: path ?? null, looked };
}

export function browserProblem(
  path,
  {
    workspace,
    platform = process.platform,
    isFile = isRegularFile,
    realpath = canonicalPath,
  },
) {
  const flavor = platform === "win32" ? win32 : posix;
  if (!flavor.isAbsolute(path)) return "not an absolute path";
  return usable(path, { workspace, isFile, realpath });
}

const neutralCwd = (platform, env) => {
  if (platform !== "win32") return "/";
  const root = envValue(env, "SystemRoot");
  return DRIVE_PATH.test(root ?? "") ? root : "C:\\Windows";
};

function within(promise, ms) {
  let timer;
  const late = new Promise((settle) => {
    timer = setTimeout(() => settle(false), ms);
  });
  return Promise.race([promise.then(() => true), late]).finally(() =>
    clearTimeout(timer),
  );
}

function removeFolder(folder, warn) {
  try {
    removeTree(folder, {
      rm: (path, options) =>
        rmSync(path, { ...options, maxRetries: 10, retryDelay: 100 }),
    });
  } catch {
    warn(`could not remove ${stripUnprintable(folder)}`);
  }
}

function start({ browser, args, env, platform, spawn }) {
  const child = spawn(browser, args, {
    shell: false,
    windowsHide: true,
    stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"],
    cwd: neutralCwd(platform, env),
    env: browserEnv(env),
  });
  const state = { child, stderr: "", code: null, running: true };
  state.exited = new Promise((settle) => {
    const done = (code) => {
      state.code = code;
      state.running = false;
      settle();
    };
    child.once("exit", (code, signal) => done(code ?? signal));
    child.on("error", (error) => {
      state.spawnError = error;
      if (child.pid === undefined) done(null);
    });
  });
  child.stdio?.[2]?.on("data", (chunk) => {
    if (state.stderr.length < STDERR_BYTES) state.stderr += String(chunk);
  });
  child.stdio?.[2]?.on("error", () => {});
  return state;
}

function stop(state) {
  if (state.running) state.child.kill("SIGKILL");
}

function exitError(state) {
  if (state.spawnError !== undefined) {
    return new BrowserError(
      "start",
      `browser did not start: ${stripUnprintable(state.spawnError.message)}`,
    );
  }
  const [first] = state.stderr.slice(0, STDERR_BYTES).split("\n");
  const said = stripUnprintable(first);
  const detail = said === "" ? "" : `: ${said}`;
  return new BrowserError("closed", `browser exited (${state.code})${detail}`);
}

async function connect(state, maxMessageBytes) {
  const [, , , writer, reader] = state.child.stdio ?? [];
  if (!writer || !reader) {
    await state.exited;
    throw exitError(state);
  }
  return createClient({ writer, reader, maxMessageBytes });
}

export async function withBrowser(
  {
    browser,
    flags = [...OFFLINE_ARGUMENTS, SCRIPTS_OFF_ARGUMENT],
    prefix = "mca-browser-",
    label = "browser",
    platform = process.platform,
    env = process.env,
    timings = TIMINGS,
    maxMessageBytes,
    spawn = nodeSpawn,
    signals = process,
    getuid = process.getuid,
    tempRoot = tmpdir(),
    warn = () => {},
  },
  job,
) {
  if (platform === "linux" && getuid?.() === 0) {
    throw new BrowserError(
      "root",
      `${label} does not run as root on Linux: the browser would need --no-sandbox`,
    );
  }
  const folder = canonicalPath(mkdtempSync(join(tempRoot, prefix)));
  let state = null;
  let client = null;
  let timer;
  const abort = (error) => {
    client?.fail(error);
    if (state !== null) stop(state);
  };
  const interrupt = () =>
    abort(new BrowserError("interrupted", `${label} interrupted`));
  for (const signal of SIGNALS) signals.on(signal, interrupt);
  try {
    const args = [
      ...baseArguments(join(folder, "profile")),
      ...flags,
      "about:blank",
    ];
    state = start({ browser, args, env, platform, spawn });
    client = await connect(state, maxMessageBytes);
    timer = setTimeout(() => {
      const seconds = timings.runMs / 1000;
      abort(new BrowserError("timeout", `${label} timeout after ${seconds} s`));
    }, timings.runMs);
    const result = await job({ client, folder });
    client.send("Browser.close").catch(() => {});
    await within(state.exited, timings.exitMs);
    return result;
  } catch (error) {
    if (error.kind !== "closed" || state === null) throw error;
    await within(state.exited, timings.exitMs);
    throw exitError(state);
  } finally {
    clearTimeout(timer);
    for (const signal of SIGNALS) signals.off(signal, interrupt);
    if (state !== null) {
      stop(state);
      await within(state.exited, timings.exitMs);
      for (const stream of state.child.stdio ?? []) stream?.destroy();
    }
    removeFolder(folder, warn);
  }
}

export function chooseBrowser(explicit, where) {
  if (explicit !== undefined) {
    const refused = browserProblem(explicit, where);
    return { path: explicit, refused };
  }
  const { path, looked } = findBrowser(where);
  if (path !== null) return { path, refused: null };
  throw new BrowserError(
    "missing",
    `No Chrome, Chromium or Edge found. Install one, or pass --browser <absolute path>. Looked in: ${looked.join(", ")}`,
  );
}
