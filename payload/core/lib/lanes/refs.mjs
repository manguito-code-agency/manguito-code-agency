import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { readRegularFile } from "../hooks/regular-file.mjs";
import { LaneError } from "./paths.mjs";

const OBJECT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const SYMBOLIC = /^ref: (refs\/\S+)$/;
const PACKED = /^([0-9a-f]{40,64}) (refs\/\S+)$/;
const MAX_REF_BYTES = 4096;
const MAX_PACKED_BYTES = 16 * 1024 * 1024;
const MAX_LOG_BYTES = 8 * 1024 * 1024;
const LOG_LINE = /^([0-9a-f]{40,64}) ([0-9a-f]{40,64}) [^\t]*(?:\t(.*))?$/;
const AMENDED = "commit (amend)";
const NOT_TIPS = /^refs\/(?:remotes\/|stash$)/;
const KEPT_BY_NAME = /^refs\/(?:heads|tags)\//;

export const isObjectId = (value) =>
  typeof value === "string" && OBJECT_ID.test(value);

function contentOf(path, max) {
  const text = readRegularFile(path, max);
  if (text === null) throw new LaneError(`cannot read ${path}`);
  return text.trim();
}

function looseRefs(own, rel, found) {
  const path = join(own, rel);
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat === undefined) return;
  if (stat.isDirectory()) {
    for (const name of readdirSync(path)) {
      looseRefs(own, `${rel}/${name}`, found);
    }
    return;
  }
  if (rel.endsWith(".lock")) return;
  const value = contentOf(path, MAX_REF_BYTES);
  if (SYMBOLIC.test(value)) return;
  if (!isObjectId(value))
    throw new LaneError(`${path} does not hold a commit id`);
  found.set(rel, value);
}

function packedRefs(own) {
  const path = join(own, "packed-refs");
  const found = new Map();
  if (lstatSync(path, { throwIfNoEntry: false }) === undefined) return found;
  for (const line of contentOf(path, MAX_PACKED_BYTES).split("\n")) {
    const match = PACKED.exec(line);
    if (match !== null && isObjectId(match[1])) found.set(match[2], match[1]);
  }
  return found;
}

export function readRefs(dir) {
  const own = join(dir, ".git");
  const refs = packedRefs(own);
  looseRefs(own, "refs", refs);
  const head = contentOf(join(own, "HEAD"), MAX_REF_BYTES);
  const symbolic = SYMBOLIC.exec(head)?.[1] ?? null;
  const headId = symbolic === null ? head : (refs.get(symbolic) ?? null);
  if (headId !== null && !isObjectId(headId)) {
    throw new LaneError(`${join(own, "HEAD")} does not hold a commit id`);
  }
  const named = [...refs].flatMap(([name, id]) =>
    NOT_TIPS.test(name) ? [] : [id],
  );
  const kept = [...refs].flatMap(([name, id]) =>
    KEPT_BY_NAME.test(name) && name !== symbolic ? [id] : [],
  );
  return {
    kept,
    branch: symbolic?.replace(/^refs\/heads\//, "") ?? null,
    head: headId,
    tips: headId === null ? named : [headId, ...named],
    stash: refs.has("refs/stash"),
  };
}

export function readHeadLog(dir) {
  const path = join(dir, ".git", "logs", "HEAD");
  const ids = [];
  const amended = new Set();
  if (lstatSync(path, { throwIfNoEntry: false }) === undefined) {
    return { ids, amended };
  }
  for (const line of contentOf(path, MAX_LOG_BYTES).split("\n")) {
    const [, from, to, message = ""] = LOG_LINE.exec(line) ?? [];
    if (!isObjectId(to) || /^0+$/.test(to)) continue;
    ids.push(to);
    if (message.startsWith(AMENDED)) amended.add(from);
  }
  return { ids, amended };
}
