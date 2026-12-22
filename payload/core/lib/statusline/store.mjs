import {
  lstatSync,
  mkdirSync,
  readdirSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir as osHomedir } from "node:os";
import { dirname, join } from "node:path";
import { configDir } from "../cost/locate.mjs";
import { renameRetry } from "../fs-retry.mjs";
import { isPrivateDir } from "../hooks/queue.mjs";
import { readRegularFile } from "../hooks/regular-file.mjs";
import { parseJsonObject } from "../json-object.mjs";
import { freshLimits } from "./limits.mjs";

const MAX_STATE_BYTES = 1024;
const TEMP_NAME = /^usage-limits\.json\.\d+\.tmp$/;
const STALE_TEMP_MS = 60 * 1000;

export function limitsPath(env, homedir = osHomedir()) {
  return join(configDir(env, homedir), "mca", "usage-limits.json");
}

function notAFile(path) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  return stat !== undefined && !stat.isFile();
}

function removeFile(path, olderThan = Infinity) {
  try {
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (stat?.isFile() && stat.mtimeMs <= olderThan) unlinkSync(path);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

function clearTemps(dir) {
  const own = `usage-limits.json.${process.pid}.tmp`;
  const stale = Date.now() - STALE_TEMP_MS;
  for (const name of readdirSync(dir)) {
    if (!TEMP_NAME.test(name)) continue;
    removeFile(join(dir, name), name === own ? Infinity : stale);
  }
}

export function writeLimits(limits, { env, homedir } = {}) {
  const path = limitsPath(env, homedir);
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!isPrivateDir(dir) || notAFile(path)) return false;
  clearTemps(dir);
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(limits)}\n`, {
    flag: "wx",
    mode: 0o600,
  });
  try {
    renameRetry(temp, path);
  } catch (error) {
    unlinkSync(temp);
    throw error;
  }
  return true;
}

export function removeLimits({ env, homedir }) {
  const path = limitsPath(env, homedir);
  const dir = dirname(path);
  if (!isPrivateDir(dir)) return;
  removeFile(path);
  clearTemps(dir);
  try {
    rmdirSync(dir);
  } catch (error) {
    if (error.code !== "ENOTEMPTY" && error.code !== "EEXIST") throw error;
  }
}

export function readLimits({ env, homedir, now }) {
  const path = limitsPath(env, homedir);
  if (!isPrivateDir(dirname(path)) || notAFile(path)) return {};
  const parsed = parseJsonObject(
    readRegularFile(path, MAX_STATE_BYTES) ?? "{}",
  );
  return parsed.ok ? freshLimits(parsed.value, now) : {};
}
