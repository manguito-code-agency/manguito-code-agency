import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalPath } from "./canonical-path.mjs";

export const LOCK_KEY_FILE = "lock.key";
export const LOCK_KEY_BYTES = 32;
export const LOCK_UNTRUSTED_MESSAGE =
  "this install record was not written by the kit on this machine; run `mca init` to rebuild it";
const LOCK_DOMAIN = "mca-lock-v1";
const CONSENT_DOMAIN = "mca-consent-v1";

function keyProblem(path) {
  return Object.assign(
    new Error(
      `${path} must be a ${LOCK_KEY_BYTES}-byte file owned by you with mode 0600`,
    ),
    { code: "LOCK_KEY_INVALID" },
  );
}

function assertKeyFile(path, stat, uid = process.getuid?.()) {
  const owned = uid === undefined || stat.uid === uid;
  const isPrivate = process.platform === "win32" || (stat.mode & 0o077) === 0;
  if (!stat.isFile() || !owned || !isPrivate || stat.size !== LOCK_KEY_BYTES) {
    throw keyProblem(path);
  }
}

export function readLockKey(engineDir) {
  const path = join(engineDir, LOCK_KEY_FILE);
  let stat;
  try {
    stat = lstatSync(path);
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
    throw error;
  }
  assertKeyFile(path, stat);
  return readFileSync(path);
}

export function keyIdOf(key) {
  return createHash("sha256").update(key).digest("hex").slice(0, 16);
}

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const parts = Object.keys(value)
      .sort()
      .map((name) => `${JSON.stringify(name)}:${canonical(value[name])}`);
    return `{${parts.join(",")}}`;
  }
  return JSON.stringify(value);
}

function sealOf(domain, body, key, place) {
  return createHmac("sha256", key)
    .update(`${domain}\0${place}\0${canonical(body)}`)
    .digest("hex");
}

export function lockMac(body, key, workspace, canonicalize = canonicalPath) {
  return sealOf(LOCK_DOMAIN, body, key, canonicalize(workspace));
}

export function consentMac(body, key, workspace) {
  return sealOf(CONSENT_DOMAIN, body, key, canonicalPath(workspace));
}

export function isSealedBy(raw, { key, workspace, mac = lockMac }) {
  if (key === null || raw === null || typeof raw !== "object") return false;
  const body = { ...raw };
  delete body.signature;
  if (typeof raw.signature !== "string" || body.keyId !== keyIdOf(key)) {
    return false;
  }
  const expected = Buffer.from(mac(body, key, workspace), "hex");
  const given = Buffer.from(raw.signature, "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export function keyOrNull(engineDir) {
  try {
    return readLockKey(engineDir);
  } catch {
    return null;
  }
}

export function readVerifiedLock(workspace, engineDirs) {
  const file = join(workspace, ".agents", "kit.lock.json");
  let raw;
  try {
    if (lstatSync(file).isSymbolicLink()) return { state: "untrusted" };
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    return { state: error.code === "ENOENT" ? "absent" : "untrusted" };
  }
  const verified = engineDirs.some((dir) =>
    isSealedBy(raw, { key: keyOrNull(dir), workspace }),
  );
  return verified ? { state: "verified", lock: raw } : { state: "untrusted" };
}
