import { chmodSync, lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { journalLock, pruneEmpty } from "./apply.mjs";
import { REMOVED_ROOT } from "./backup.mjs";
import { antigravityHooksRel } from "./config.mjs";
import { InstallerError } from "./confine.mjs";
import { parseJsonObject, renderJson } from "./json-merge.mjs";
import {
  AGENTS,
  EXPLORER,
  droppedBy,
  ownedSettings,
  stillActive,
  takeOut,
} from "./plugin-unwire.mjs";
import { sha256 } from "../../payload/core/lib/digest.mjs";
import {
  claudeSettingsRel,
  mcpRel,
} from "../../payload/core/lib/compiler/settings/claude.mjs";
import { antigravityMcpRel } from "../../payload/core/lib/compiler/settings/antigravity.mjs";
import { antigravityPluginPrefix } from "../../payload/core/lib/compiler/hooks/antigravity.mjs";

const JSON_FILES = [
  claudeSettingsRel,
  mcpRel,
  antigravityMcpRel,
  antigravityHooksRel,
];

function pluginNames({ manifest }) {
  const recorded = manifest.pluginList().map(({ name }) => name);
  const owners = manifest.list().flatMap(({ plugin }) => plugin ?? []);
  return [...new Set([...recorded, ...owners])];
}

function readState(session, rel) {
  try {
    const abs = join(session.ws, rel);
    const stat = lstatSync(abs, { throwIfNoEntry: false });
    if (stat === undefined) return null;
    return stat.isFile() ? readFileSync(abs) : undefined;
  } catch {
    return undefined;
  }
}

function readMode(session, rel) {
  try {
    return lstatSync(join(session.ws, rel)).mode & 0o777;
  } catch {
    return undefined;
  }
}

const same = (a, b) =>
  a === b || (Buffer.isBuffer(a) && Buffer.isBuffer(b) && a.equals(b));

function statesOf(session, paths) {
  return new Map(paths.map((path) => [path, readState(session, path)]));
}

function snapshot(session) {
  const owned = session.manifest.list().filter(({ plugin }) => plugin);
  const paths = [
    ...new Set([
      ...JSON_FILES,
      AGENTS,
      EXPLORER,
      ...owned.map(({ path }) => path),
    ]),
  ];
  return {
    paths,
    before: statesOf(session, paths),
    entries: entriesOf(session, paths),
    modes: new Map(paths.map((path) => [path, readMode(session, path)])),
  };
}

function isWired(session) {
  const entries = session.manifest.list();
  if (entries.some((entry) => entry.plugin || entry.pluginRules?.length)) {
    return true;
  }
  const marked = entries.some(
    (entry) => entry.path === AGENTS && entry.pluginRules,
  );
  return session.manifest.pluginList().some((record) => {
    try {
      const gone = droppedBy(session.ws, record);
      if (gone.rules.length > 0 && !marked) return true;
      const owned = ownedSettings(session, gone);
      return stillActive(session, gone, owned, false).length > 0;
    } catch {
      return true;
    }
  });
}

function takeOutRecorded(session) {
  const left = [];
  for (const record of session.manifest.pluginList()) {
    try {
      const gone = droppedBy(session.ws, record);
      const owned = ownedSettings(session, gone);
      const options = { activated: false, pruneEmpty };
      left.push(...takeOut(session, gone, owned, options));
    } catch (error) {
      left.push(`parts of plugin ${record.name} (${error.message})`);
    }
  }
  return left;
}

function serverKeys({ manifest }) {
  return manifest
    .pluginList()
    .flatMap(({ contributions }) => contributions.connectors ?? [])
    .map(({ name }) => `mcpServers.${name}`);
}

function holdsNothing(text) {
  const parsed = parseJsonObject(text.toString("utf8"));
  return (
    parsed.ok &&
    Object.entries(parsed.value).every(
      ([key, value]) =>
        key === "mcpServers" && Object.keys(value ?? {}).length === 0,
    )
  );
}

function dropServerFile(session, entry) {
  const text = readState(session, entry.path);
  if (entry.mode === "created" && text && holdsNothing(text)) {
    session.confinement.remove(entry.path);
    pruneEmpty(session, entry.path);
  }
  session.manifest.remove(entry.path);
}

function scrubKeys(session, entry, servers) {
  const stays = (key) =>
    !servers.includes(key) && !key.startsWith(antigravityPluginPrefix);
  const keys = entry.keys.filter(stays);
  if (entry.path === antigravityMcpRel && keys.length === 0) {
    dropServerFile(session, entry);
    return;
  }
  if (keys.length === entry.keys.length) return;
  const prior =
    entry.prior &&
    Object.fromEntries(
      Object.entries(entry.prior).filter(([key]) => stays(key)),
    );
  session.manifest.upsert({ ...entry, keys, prior });
}

function assertRemoved(session) {
  const stuck = session.manifest
    .list()
    .filter((entry) => entry.plugin && readState(session, entry.path) !== null)
    .map((entry) => join(session.ws, entry.path));
  if (stuck.length === 0) return;
  throw new InstallerError(
    "PLUGIN_FILE_KEPT",
    `cannot remove ${stuck.join(", ")}; delete it by hand or make its folder writable, then run the rollback again`,
  );
}

function scrubLock(session) {
  const servers = serverKeys(session);
  for (const entry of session.manifest.list()) {
    if (entry.plugin) {
      session.manifest.remove(entry.path);
    } else if (entry.pluginRules) {
      session.manifest.upsert({ ...entry, pluginRules: [] });
    } else if (JSON_FILES.includes(entry.path) && entry.keys) {
      scrubKeys(session, entry, servers);
    }
  }
}

const isObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const has = (list, item) =>
  list.some((other) => isDeepStrictEqual(other, item));

const CONFLICT = Symbol("conflict");

function listBack(now = [], was, left = []) {
  if (!Array.isArray(now)) throw CONFLICT;
  const kept = now.filter((item) => !has(left, item) || has(was, item));
  const missing = was.filter((item) => !has(left, item) && !has(kept, item));
  return [...kept, ...missing];
}

function objectBack(now = {}, was, left = {}) {
  if (!isObject(now)) throw CONFLICT;
  const keys = [...new Set([...Object.keys(now), ...Object.keys(was)])];
  return Object.fromEntries(
    keys
      .map((key) => [key, valueBack(now[key], was[key], left[key])])
      .filter(([, value]) => value !== undefined),
  );
}

function valueBack(now, was, left) {
  if (isDeepStrictEqual(was, left)) return now;
  if (Array.isArray(was)) return listBack(now, was, left);
  if (isObject(was)) return objectBack(now, was, left);
  return isDeepStrictEqual(now, left) ? was : now;
}

function mergedBack(now, was, left) {
  const parsed = [now, was, left].map((bytes) =>
    parseJsonObject(bytes?.toString("utf8") ?? "{}"),
  );
  if (now === undefined || parsed.some(({ ok }) => !ok)) return null;
  try {
    return renderJson(valueBack(...parsed.map(({ value }) => value)));
  } catch (error) {
    if (error !== CONFLICT) throw error;
    return null;
  }
}

function removeAsideCopy(session, path, bytes) {
  if (session.removedStamp === undefined) return;
  const copy = `${REMOVED_ROOT}/${session.removedStamp}/${path}`;
  if (!same(readState(session, copy), bytes)) return;
  session.confinement.remove(copy);
  pruneEmpty(session, copy);
}

function restoreFile(session, path, was, { left, mode }) {
  if (was === undefined || same(was, left)) return {};
  const now = readState(session, path);
  if (same(now, left)) {
    const written = session.confinement.writeFile(path, was);
    if (mode !== undefined) chmodSync(written, mode);
    removeAsideCopy(session, path, was);
    return {};
  }
  const abs = join(session.ws, path);
  const isJson = JSON_FILES.includes(path);
  const merged = isJson && now !== null ? mergedBack(now, was, left) : null;
  if (merged !== null) {
    session.confinement.writeFile(path, merged);
    return { digest: sha256(merged) };
  }
  return {
    lost: isJson,
    note: `${abs} changed during the rollback; it was left as it is, without what the plugins added`,
  };
}

function entriesOf(session, paths) {
  return new Map(paths.map((path) => [path, session.manifest.get(path)]));
}

function restore(
  session,
  { paths, before, entries, modes },
  { after, released },
) {
  const problems = [];
  for (const path of paths) {
    const untouched =
      same(before.get(path), after.get(path)) &&
      isDeepStrictEqual(entries.get(path), released.get(path));
    if (untouched) continue;
    let found;
    try {
      const state = { left: after.get(path), mode: modes.get(path) };
      found = restoreFile(session, path, before.get(path), state);
    } catch (error) {
      problems.push(
        `could not put back ${join(session.ws, path)} (${error.message})`,
      );
      continue;
    }
    if (found.note) problems.push(found.note);
    const entry = entries.get(path);
    if (entry === undefined || found.lost) continue;
    session.manifest.upsert({
      ...entry,
      sha256: found.digest ?? entry.sha256,
    });
  }
  try {
    journalLock(session);
  } catch (error) {
    problems.push(
      `could not write the install record of ${session.ws} (${error.message})`,
    );
  }
  return problems.length === 0 ? null : problems.join("; ");
}

function noticeOnce({ report }, line) {
  if (!report.notices.includes(line)) report.notice(line);
}

function stateAfter(session, { paths }) {
  return {
    after: statesOf(session, paths),
    released: entriesOf(session, paths),
  };
}

export function releasePlugins(session) {
  const names = pluginNames(session);
  if (names.length === 0 || !isWired(session)) return null;
  const held = snapshot(session);
  const lock = () => JSON.stringify(session.manifest.list());
  const recorded = lock();
  let left;
  try {
    left = takeOutRecorded(session);
    assertRemoved(session);
    scrubLock(session);
    journalLock(session);
  } catch (error) {
    const note = restore(session, held, stateAfter(session, held));
    if (note !== null) error.message = `${error.message}; ${note}`;
    throw error;
  }
  const done = stateAfter(session, held);
  const changed =
    recorded !== lock() ||
    held.paths.some(
      (path) => !same(held.before.get(path), done.after.get(path)),
    );
  if (changed) {
    for (const name of names) {
      noticeOnce(
        session,
        `plugin ${name} is switched off: the release you are going back to cannot run it; mca upgrade with the newer release brings it back`,
      );
    }
  }
  for (const item of left) {
    noticeOnce(session, `still there, delete it by hand: ${item}`);
  }
  return { names, undo: () => restore(session, held, done) };
}
