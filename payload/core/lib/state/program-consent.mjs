import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { consentMac, isSealedBy, keyIdOf, keyOrNull } from "../lock-verify.mjs";
import { trustedEngineDirs } from "../workspace-trust.mjs";

export const GATED_SKILLS = ["impeccable", "design-taste-frontend"];

export const PROGRAM_FACTS = {
  impeccable:
    "Impeccable's program downloads a binary, can upload audit and critique reports when this machine was ever signed in to it, and sends telemetry.",
  "design-taste-frontend":
    "design-taste-frontend's scripts launch Chrome, fetch from a CDN (jsDelivr), and its Stop hook runs a check every time the agent stops (up to 600 seconds).",
};

export function isGatedSkill(skill) {
  return GATED_SKILLS.includes(skill);
}

export function consentRel(skill = "impeccable") {
  if (!isGatedSkill(skill)) throw new Error(`Not a gated skill: ${skill}`);
  return `.agents/state/${skill}-consent.md`;
}

const CONSENT_FOLDERS = [".agents", ".agents/state"];
const MAX_CONSENT_BYTES = 128;
const SEALED_ANSWER =
  /^program: (allowed|refused)\r?\nseal: ([0-9a-f]{16}) ([0-9a-f]{64})$/;
const REFUSAL_LINE = "program: refused";
const CORE_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

export function consentEngines(env = process.env, home = homedir()) {
  return trustedEngineDirs({ env, homedir: home, coreDir: CORE_DIR });
}

function saysRefused(path) {
  let handle = null;
  try {
    const nonBlocking = constants.O_NONBLOCK ?? 0;
    handle = openSync(path, constants.O_RDONLY | nonBlocking);
    if (!fstatSync(handle).isFile()) return false;
    const head = Buffer.alloc(MAX_CONSENT_BYTES);
    const length = readSync(handle, head, 0, head.length, 0);
    const text = head.toString("utf8", 0, length).trimStart();
    return text.split("\n", 1)[0].trimEnd() === REFUSAL_LINE;
  } catch {
    return false;
  } finally {
    if (handle !== null) closeSync(handle);
  }
}

function sealedAnswer(text, { workspace, skill, engineDirs }) {
  const match = SEALED_ANSWER.exec(text);
  if (match === null) return "missing";
  const [, answer, keyId, signature] = match;
  const record = { consent: skill, answer, keyId, signature };
  const sealed = engineDirs.some((dir) =>
    isSealedBy(record, { key: keyOrNull(dir), workspace, mac: consentMac }),
  );
  return sealed ? answer : "missing";
}

function answerText(answer, { workspace, skill, key }) {
  const body = { consent: skill, answer, keyId: keyIdOf(key) };
  const signature = consentMac(body, key, workspace);
  return `program: ${answer}\nseal: ${body.keyId} ${signature}\n`;
}

function isRealDirectory(path) {
  try {
    return lstatSync(path).isDirectory();
  } catch {
    return false;
  }
}

function openLeaf(path) {
  if (!lstatSync(path).isFile()) return null;
  const nonBlocking = constants.O_NONBLOCK ?? 0;
  const noFollow = constants.O_NOFOLLOW ?? 0;
  return openSync(path, constants.O_RDONLY | noFollow | nonBlocking);
}

export function consentState(
  workspace,
  skill = "impeccable",
  { engineDirs = consentEngines() } = {},
) {
  const rel = consentRel(skill);
  const folders = CONSENT_FOLDERS.map((rel) =>
    join(workspace, ...rel.split("/")),
  );
  if (!folders.every(isRealDirectory)) return "missing";
  const path = join(workspace, ...rel.split("/"));
  if (saysRefused(path)) return "refused";
  let handle = null;
  try {
    handle = openLeaf(path);
    if (handle === null) return "missing";
    const info = fstatSync(handle);
    if (!info.isFile() || info.nlink !== 1 || info.size > MAX_CONSENT_BYTES) {
      return "missing";
    }
    const expected = join(realpathSync(workspace), ...rel.split("/"));
    if (realpathSync(path) !== expected) return "missing";
    const text = readFileSync(handle, "utf8").trim();
    return sealedAnswer(text, { workspace, skill, engineDirs });
  } catch {
    return "missing";
  } finally {
    if (handle !== null) closeSync(handle);
  }
}

function leafIsLinked(path) {
  try {
    const info = lstatSync(path);
    return !info.isFile() || info.nlink !== 1;
  } catch (error) {
    return error.code !== "ENOENT";
  }
}

function prepareConsentFolder(workspace, create, skill) {
  const rel = consentRel(skill);
  if (!isRealDirectory(workspace)) return null;
  const agents = join(workspace, ".agents");
  if (!isRealDirectory(agents)) return null;
  const state = join(agents, "state");
  try {
    lstatSync(state);
  } catch (error) {
    if (error.code !== "ENOENT" || !create) return null;
    mkdirSync(state);
  }
  if (!isRealDirectory(state)) return null;
  const expected = join(realpathSync(workspace), ...rel.split("/"));
  const path = join(workspace, ...rel.split("/"));
  if (join(realpathSync(state), `${skill}-consent.md`) !== expected) {
    return null;
  }
  return leafIsLinked(path) ? null : path;
}

export function writeConsent(
  workspace,
  answer,
  skill = "impeccable",
  { engineDirs = consentEngines() } = {},
) {
  const path = prepareConsentFolder(workspace, true, skill);
  const key = engineDirs.map(keyOrNull).find((found) => found !== null);
  if (path === null || key === undefined) return null;
  const text = answerText(answer, { workspace, skill, key });
  const temp = `${path}.${process.pid}.tmp`;
  const handle = openSync(
    temp,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL,
    0o644,
  );
  try {
    writeSync(handle, text);
  } finally {
    closeSync(handle);
  }
  try {
    renameSync(temp, path);
  } catch (error) {
    unlinkSync(temp);
    throw error;
  }
  return path;
}

export function clearConsent(workspace, skill = "impeccable") {
  const path = prepareConsentFolder(workspace, false, skill);
  if (path === null) return false;
  try {
    unlinkSync(path);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  return true;
}
