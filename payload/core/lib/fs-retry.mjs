import { randomBytes } from "node:crypto";
import {
  chmodSync,
  lstatSync,
  readdirSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";

const TRANSIENT_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);
const BUDGET_MS = 1000;
const FIRST_DELAY_MS = 5;
const MAX_DELAY_MS = 100;

function waitSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

export function isTransient(error, platform = process.platform) {
  return platform === "win32" && TRANSIENT_CODES.has(error?.code);
}

export function retryTransient(
  operation,
  { platform = process.platform, sleep = waitSync, budgetMs = BUDGET_MS } = {},
) {
  let waited = 0;
  let delay = FIRST_DELAY_MS;
  for (;;) {
    try {
      return operation();
    } catch (error) {
      if (!isTransient(error, platform) || waited >= budgetMs) throw error;
      sleep(delay);
      waited += delay;
      delay = Math.min(delay * 2, MAX_DELAY_MS);
    }
  }
}

export function renameRetry(
  from,
  to,
  { rename = renameSync, ...options } = {},
) {
  return retryTransient(() => rename(from, to), options);
}

export function unlinkRetry(path, { unlink = unlinkSync, ...options } = {}) {
  return retryTransient(() => unlink(path), options);
}

export function writeThroughTemp(target, bytes) {
  const temp = join(
    dirname(target),
    `.${basename(target)}.tmp-${randomBytes(6).toString("hex")}`,
  );
  writeFileSync(temp, bytes, { flag: "wx" });
  try {
    renameRetry(temp, target);
  } catch (error) {
    unlinkSync(temp);
    throw error;
  }
}

export function clearReadOnly(path) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat === undefined || stat.isSymbolicLink()) return;
  chmodSync(path, stat.isDirectory() ? 0o777 : 0o666);
  if (!stat.isDirectory()) return;
  for (const entry of readdirSync(path)) clearReadOnly(join(path, entry));
}

export function removeTree(
  path,
  {
    rm = rmSync,
    makeWritable = clearReadOnly,
    platform = process.platform,
    ...options
  } = {},
) {
  const remove = () => rm(path, { recursive: true, force: true });
  try {
    remove();
  } catch (error) {
    if (!isTransient(error, platform)) throw error;
    makeWritable(path);
    retryTransient(remove, { platform, ...options });
  }
}
