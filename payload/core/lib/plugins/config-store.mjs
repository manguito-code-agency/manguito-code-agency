import {
  lstatSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir as osHomedir } from "node:os";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import { renameRetry } from "../fs-retry.mjs";
import { createRealResolver, isInside } from "../hooks/paths.mjs";
import { readRegularFile } from "../hooks/regular-file.mjs";
import { parseJsonObject } from "../json-object.mjs";
import { PluginError } from "./install.mjs";

const MAX_CONFIG_BYTES = 65_536;
const KEPT_FOR_MS = 7 * 24 * 60 * 60 * 1000;
const KEPT_SUFFIX = ".answers";

export function pluginConfigPath(
  name,
  {
    env = process.env,
    homedir = osHomedir(),
    platform = process.platform,
  } = {},
) {
  if (platform !== "win32") {
    return join(homedir, ".config", "mca", `${name}.json`);
  }
  const roaming = isAbsolute(env.APPDATA ?? "")
    ? env.APPDATA
    : join(homedir, "AppData", "Roaming");
  return join(roaming, "mca", `${name}.json`);
}

const lstat = (path) => lstatSync(path, { throwIfNoEntry: false });

function othersCanWrite(stat, platform) {
  const uid = process.getuid?.();
  if (platform === "win32" || uid === undefined) return false;
  const foreignGroup = (stat.mode & 0o020) !== 0 && stat.gid !== uid;
  const foreignOwner = stat.uid !== uid && stat.uid !== 0;
  return foreignOwner || foreignGroup || (stat.mode & 0o002) !== 0;
}

function parentProblem(folder, { platform, homedir = osHomedir() }) {
  const top = resolve(homedir);
  let path = dirname(resolve(folder));
  while (path === top || path.startsWith(`${top}${sep}`)) {
    const stat = statSync(path, { throwIfNoEntry: false });
    if (stat !== undefined && othersCanWrite(stat, platform)) {
      return `others can write to ${path}`;
    }
    path = dirname(path);
  }
  return null;
}

function folderProblem(folder, options) {
  const { platform = process.platform, workspace } = options;
  const real = createRealResolver();
  if (workspace && isInside(real(folder), real(workspace))) {
    return `${folder} is inside the workspace`;
  }
  const above = parentProblem(folder, { ...options, platform });
  if (above !== null) return above;
  const stat = lstat(folder);
  if (stat === undefined) return null;
  if (!stat.isDirectory()) return `${folder} is a link or not a folder`;
  const uid = process.getuid?.();
  const shared =
    platform !== "win32" &&
    uid !== undefined &&
    (stat.uid !== uid || (stat.mode & 0o022) !== 0);
  return shared ? `others can write to ${folder}` : null;
}

function fileProblem(path, { platform = process.platform } = {}) {
  const stat = lstat(path);
  if (stat === undefined) return null;
  if (!stat.isFile()) return "it is a link or not a regular file";
  return othersCanWrite(stat, platform) ? "others can write to it" : null;
}

export function readPluginConfig(name, options = {}) {
  const path = pluginConfigPath(name, options);
  const problem =
    folderProblem(dirname(path), options) ?? fileProblem(path, options);
  if (problem !== null) return { ok: false, path, reason: problem };
  if (lstat(path) === undefined) return { ok: true, path, values: {} };
  const text = readRegularFile(path, MAX_CONFIG_BYTES);
  if (text === null) {
    return { ok: false, path, reason: "it is unreadable or too large" };
  }
  const parsed = parseJsonObject(text);
  return parsed.ok
    ? { ok: true, path, values: parsed.value }
    : { ok: false, path, reason: "it is not a JSON object" };
}

function unusable(path, reason) {
  return new PluginError(
    "PLUGIN_CONFIG",
    `Cannot use ${path}: ${reason}; fix or move it and run again`,
  );
}

export function stagePluginConfig(name, values, options = {}) {
  const current = readPluginConfig(name, options);
  const { path } = current;
  if (!current.ok) throw unusable(path, current.reason);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const problem = folderProblem(dirname(path), options);
  if (problem !== null) throw unusable(path, problem);
  const temp = `${path}.${process.pid}.tmp`;
  const merged = { ...current.values, ...values };
  writeFileSync(temp, `${JSON.stringify(merged, null, 2)}\n`, {
    flag: "wx",
    mode: 0o600,
  });
  const discard = () => rmSync(temp, { force: true });
  return {
    path,
    discard,
    commit() {
      const late = fileProblem(path, options);
      if (late !== null) {
        discard();
        throw unusable(path, late);
      }
      renameRetry(temp, path);
    },
  };
}

const keptName = (name) => `${name}${KEPT_SUFFIX}`;

function liveAnswers(name, options, now) {
  const found = readPluginConfig(keptName(name), options);
  if (!found.ok) return {};
  const { at, values } = found.values;
  if (at === undefined) return {};
  if (now - at < KEPT_FOR_MS && typeof values === "object") return values;
  rmSync(found.path, { force: true });
  return {};
}

function sweepAnswers(options, now) {
  const folder = dirname(pluginConfigPath("any", options));
  if (folderProblem(folder, options) !== null || !lstat(folder)) return;
  const tail = `${KEPT_SUFFIX}.json`;
  for (const file of readdirSync(folder)) {
    if (file.endsWith(tail)) {
      liveAnswers(file.slice(0, -tail.length), options, now);
    }
  }
}

const isFileError = (error) =>
  error instanceof PluginError || typeof error.syscall === "string";

function bestEffort(work, fallback) {
  try {
    return work();
  } catch (error) {
    if (!isFileError(error)) throw error;
    return fallback;
  }
}

export function readKeptAnswers(name, options, now = Date.now()) {
  return bestEffort(() => {
    sweepAnswers(options, now);
    return liveAnswers(name, options, now);
  }, {});
}

export function keepAnswers(name, values, options, now = Date.now()) {
  bestEffort(() => {
    const merged = { ...liveAnswers(name, options, now), ...values };
    const content = { at: now, values: merged };
    stagePluginConfig(keptName(name), content, options).commit();
  });
}

export function forgetAnswers(name, options) {
  bestEffort(() => {
    const path = pluginConfigPath(keptName(name), options);
    if (folderProblem(dirname(path), options) === null) {
      rmSync(path, { force: true });
    }
  });
}
