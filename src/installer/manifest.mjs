import { lstatSync, readFileSync } from "node:fs";
import path, { join, resolve } from "node:path";
import { InstallerError, requirePlain } from "./confine.mjs";
import { INPUT_KIT, assertValidLock } from "./lock-guard.mjs";
import {
  LOCK_UNTRUSTED_MESSAGE,
  isSealedBy,
  readLockKey,
} from "../../payload/core/lib/lock-verify.mjs";
import { byName, sha256 } from "../../payload/core/lib/digest.mjs";
import { blockFiles } from "../../payload/core/lib/compiler/managed-block.mjs";
import {
  findForbiddenKey,
  mergeKit,
} from "../../payload/core/lib/compiler/kit.mjs";
import { canonicalPath } from "../../payload/core/lib/canonical-path.mjs";

export const LOCK_SCHEMA = 1;
export const LOCK_REL = ".agents/kit.lock.json";
export const KIT_REL = INPUT_KIT;
export { blockFiles as BLOCK_FILES };

export { byName, sha256 };

export function emptyLock() {
  return {
    schema: LOCK_SCHEMA,
    engineVersion: null,
    entries: [],
    thirdParty: [],
  };
}

function normalizeEntry(entry) {
  const listed = {};
  if (entry.items) listed.items = entry.items;
  if (entry.declined) listed.declined = entry.declined;
  if (entry.plugin) listed.plugin = entry.plugin;
  if (entry.pluginRules) listed.pluginRules = entry.pluginRules;
  return {
    path: entry.path,
    mode: entry.mode,
    sha256: entry.sha256 ?? null,
    target: entry.target ?? null,
    keys: entry.keys ?? null,
    prior: entry.prior ?? null,
    backup: entry.backup ?? null,
    ...listed,
  };
}

function untrusted() {
  return new InstallerError("LOCK_UNTRUSTED", LOCK_UNTRUSTED_MESSAGE);
}

function parseLockFile(file) {
  const stat = lstatSync(file);
  if (stat.isSymbolicLink()) {
    throw new InstallerError("LOCK_SYMLINK", `${file} is a symlink; refusing`);
  }
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

export function loadLock(workspace, { key = null, recover = false } = {}) {
  const file = join(workspace, LOCK_REL);
  if (lstatSync(file, { throwIfNoEntry: false }) === undefined) {
    return { lock: emptyLock(), discarded: false };
  }
  const raw = parseLockFile(file);
  if (!isSealedBy(raw, { key, workspace })) {
    if (recover) return { lock: emptyLock(), discarded: true };
    throw untrusted();
  }
  const lock = { ...raw };
  delete lock.signature;
  delete lock.keyId;
  if (!Number.isInteger(lock.schema) || lock.schema > LOCK_SCHEMA) {
    throw new InstallerError(
      "LOCK_SCHEMA_NEWER",
      "kit.lock.json uses a newer schema than this kit understands",
    );
  }
  if (!Array.isArray(lock.entries) || !Array.isArray(lock.thirdParty ?? [])) {
    throw new InstallerError("LOCK_INVALID", `Malformed entries in ${file}`);
  }
  const result = { ...emptyLock(), ...lock, thirdParty: lock.thirdParty ?? [] };
  assertValidLock(result);
  return { lock: result, discarded: false };
}

export function readLock(workspace, options) {
  return loadLock(workspace, options).lock;
}

export function readInitLock(workspace, enginePath) {
  return readLock(workspace, {
    key: readLockKey(enginePath),
    recover: true,
  });
}

export function createManifest(lock = emptyLock()) {
  const entries = new Map(
    lock.entries.map((entry) => [entry.path, normalizeEntry(entry)]),
  );
  const thirdParty = new Map(
    lock.thirdParty.map((entry) => [entry.name, entry]),
  );
  const plugins = new Map(
    (lock.plugins ?? []).map((entry) => [entry.name, entry]),
  );
  const state = { engineVersion: lock.engineVersion };
  let inputs = { ...lock.inputs };
  let settings = { ...lock.settings };
  return {
    get engineVersion() {
      return state.engineVersion;
    },
    setEngineVersion(id) {
      state.engineVersion = id;
    },
    get inputs() {
      return inputs;
    },
    replaceInputs(next) {
      inputs = { ...next };
    },
    setInput(path, digest) {
      inputs = { ...inputs, [path]: digest };
    },
    get settings() {
      return settings;
    },
    setSetting(path, value) {
      settings = { ...settings, [path]: value };
    },
    removeSetting(path) {
      settings = Object.fromEntries(
        Object.entries(settings).filter(([name]) => name !== path),
      );
    },
    get: (path) => entries.get(path),
    upsert(entry) {
      entries.set(entry.path, normalizeEntry(entry));
    },
    remove: (path) => entries.delete(path),
    list: () => [...entries.values()].sort((a, b) => byName(a.path, b.path)),
    thirdPartyGet: (name) => thirdParty.get(name),
    thirdPartyUpsert: (entry) => thirdParty.set(entry.name, entry),
    thirdPartyRemove: (name) => thirdParty.delete(name),
    thirdPartyList: () =>
      [...thirdParty.values()].sort((a, b) => byName(a.name, b.name)),
    pluginGet: (name) => plugins.get(name),
    pluginUpsert: (entry) => plugins.set(entry.name, entry),
    pluginRemove: (name) => plugins.delete(name),
    pluginList: () =>
      [...plugins.values()].sort((a, b) => byName(a.name, b.name)),
    serialize(seal) {
      const body = {
        schema: LOCK_SCHEMA,
        engineVersion: state.engineVersion,
        entries: this.list(),
        thirdParty: this.thirdPartyList(),
      };
      if (plugins.size > 0) body.plugins = this.pluginList();
      if (Object.keys(inputs).length > 0) body.inputs = inputs;
      if (Object.keys(settings).length > 0) body.settings = settings;
      return `${JSON.stringify(seal(body), null, 2)}\n`;
    },
  };
}

export function readKitBytes(workspace) {
  requirePlain(workspace, KIT_REL);
  try {
    return readFileSync(join(workspace, KIT_REL));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

export function readKitConfig(workspace) {
  const bytes = readKitBytes(workspace);
  return bytes === null ? null : parseKitConfig(workspace, bytes);
}

export function parseKitConfig(workspace, bytes) {
  const file = join(workspace, KIT_REL);
  const text = bytes.toString("utf8");
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = null;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new InstallerError(
      "KIT_INVALID",
      `${file} is not valid JSON; fix it and run again`,
    );
  }
  const forbidden = findForbiddenKey(parsed);
  if (forbidden !== null) {
    throw new InstallerError(
      "KIT_INVALID",
      `${file} uses the key "${forbidden}", which is not allowed; remove it and run again`,
    );
  }
  return parsed;
}

export function loadDefaults(payloadRoot) {
  return JSON.parse(
    readFileSync(join(payloadRoot, "core", "defaults", "kit.json"), "utf8"),
  );
}

export function applyHarnessOverride(kit, harnessOverride) {
  if (!harnessOverride) return kit;
  for (const id of Object.keys(kit.harnesses)) {
    kit.harnesses[id].enabled = harnessOverride.includes(id);
  }
  return kit;
}

export function effectiveKit(workspace, payloadRoot, { harnessOverride } = {}) {
  const defaults = loadDefaults(payloadRoot);
  const own = readKitConfig(workspace);
  return own === null
    ? applyHarnessOverride(defaults, harnessOverride)
    : mergeKit(defaults, own);
}

export function permissionsSetting(kit) {
  const value = kit?.permissions?.defaults;
  return value === "on" || value === "off" ? value : null;
}

export const PERMISSIONS_SETTING = "permissions.defaults";

export function recordPermissions(config, answer) {
  if (answer !== "on" && answer !== "off") return false;
  if (permissionsSetting(config) === answer) return false;
  const section = config.permissions;
  const plain =
    section !== null && typeof section === "object" && !Array.isArray(section);
  config.permissions = { ...(plain ? section : {}), defaults: answer };
  return true;
}

export function workspaceEngineHome(workspace, kitConfig) {
  const home = kitConfig?.engine?.home;
  if (typeof home !== "string" || home === "") return null;
  return resolve(workspace, home.replaceAll("\\", "/"));
}

export function relativeEngineHome(workspace, engineDir, pathModule = path) {
  const rel = pathModule.relative(workspace, engineDir);
  return (pathModule.isAbsolute(rel) ? engineDir : rel).replaceAll("\\", "/");
}

export function isValidWorkspace(workspace, engineDir) {
  let kit;
  try {
    kit = readKitConfig(workspace);
  } catch {
    return false;
  }
  const home = workspaceEngineHome(workspace, kit);
  if (home === null) return false;
  try {
    return canonicalPath(home) === canonicalPath(engineDir);
  } catch {
    return false;
  }
}
