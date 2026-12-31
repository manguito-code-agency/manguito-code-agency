import { createHash, randomBytes } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { currentBranch } from "../git/repo.mjs";
import { ensureHooksDir, hooksDir, isPrivateDir } from "../hooks/queue.mjs";
import { readRegularFile } from "../hooks/regular-file.mjs";
import { stripUnprintable } from "../printable.mjs";
import { repoContent } from "./reviewed-content.mjs";

export const ACTIONS = ["start", "record", "check"];

const MAX_RECORD_BYTES = 1024 * 1024;
const MAX_FILES = 4000;
const MAX_LISTED = 40;
const MAX_SCAN_ENTRIES = 500;
const STALE_MS = 30 * 24 * 60 * 60_000;

function storeDir(env, { create }) {
  const parent = create ? ensureHooksDir(env) : hooksDir(env);
  if (parent === null) return null;
  const dir = join(parent, "reviewed");
  if (create) {
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
    } catch {
      return null;
    }
  }
  return isPrivateDir(dir) ? dir : null;
}

export function recordName(repo) {
  const real = realpathSync.native(repo);
  return `${createHash("sha256").update(real).digest("hex").slice(0, 32)}.json`;
}

const isObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const isPair = (value) =>
  Array.isArray(value) &&
  value.length === 2 &&
  value.every((id) => typeof id === "string");

const isCommit = (value) => value === null || /^[0-9a-f]{40,64}$/.test(value);

const isSnapshot = (value) =>
  isObject(value) &&
  (value.branch === null || typeof value.branch === "string") &&
  (value.head === undefined || isCommit(value.head)) &&
  isObject(value.files) &&
  Object.values(value.files).every(isPair);

const bare = (snapshot) => ({
  ...snapshot,
  files: Object.assign(Object.create(null), snapshot.files),
});

const isDone = (value) =>
  isSnapshot(value) && Number.isInteger(value.open) && value.open >= 0;

function readRecord(env, repo) {
  const dir = storeDir(env, { create: false });
  if (dir === null) return {};
  const path = join(dir, recordName(repo));
  try {
    if (!lstatSync(path).isFile()) return {};
  } catch {
    return {};
  }
  const text = readRegularFile(path, MAX_RECORD_BYTES);
  if (text === null) return {};
  try {
    const value = JSON.parse(text);
    if (value?.v !== 1) return {};
    return {
      ...(isDone(value.done) && { done: bare(value.done) }),
      ...(isSnapshot(value.seen) && { seen: bare(value.seen) }),
    };
  } catch {
    return {};
  }
}

function sweep(dir, now) {
  let entries;
  try {
    entries = readdirSync(dir).slice(0, MAX_SCAN_ENTRIES);
  } catch {
    return;
  }
  for (const name of entries) {
    try {
      const path = join(dir, name);
      if (now - lstatSync(path).mtimeMs > STALE_MS) unlinkSync(path);
    } catch {
      continue;
    }
  }
}

function writeRecord(env, repo, record, now) {
  const dir = storeDir(env, { create: true });
  const body = JSON.stringify({ v: 1, ...record });
  if (dir === null || Buffer.byteLength(body) > MAX_RECORD_BYTES) return false;
  sweep(dir, now);
  const path = join(dir, recordName(repo));
  const temp = `${path}.${process.pid}.${now}.tmp`;
  try {
    writeFileSync(temp, body, { flag: "wx", mode: 0o600 });
    renameSync(temp, path);
  } catch {
    try {
      unlinkSync(temp);
    } catch {
      return false;
    }
    return false;
  }
  return true;
}

const differs = (file) => file.work !== file.base || file.head !== file.base;

function workReviewed(file, entry) {
  if (entry === undefined) return false;
  const [seen, seenBase] = entry;
  return (
    file.work === seen || (file.work === file.base && file.base !== seenBase)
  );
}

function commitReviewed(file, entry) {
  if (file.head === file.base) return true;
  if (entry === undefined) return false;
  return file.head === entry[0] || (file.filtered && file.work === entry[0]);
}

const RULES = { work: workReviewed, committed: commitReviewed };

function contentOf({ repo, key, kit, base, record }) {
  const branch = currentBranch(repo);
  const sameBranch = record.done?.branch === branch;
  const known = sameBranch ? Object.keys(record.done.files) : [];
  const content = repoContent(repo, {
    kit,
    key,
    branch,
    override: base,
    last: record.done?.head ?? null,
    known,
  });
  return { ...content, branch };
}

function unreviewed(files, done, rule) {
  if (!files.some(differs)) return [];
  const entryOf = (path) =>
    done && Object.hasOwn(done.files, path) ? done.files[path] : undefined;
  return files.filter((file) => !RULES[rule](file, entryOf(file.path)));
}

const listed = (files, max) => {
  const lines = files
    .slice(0, max)
    .map((file) => `  ${stripUnprintable(file.path)}`);
  const rest = files.length - lines.length;
  return rest > 0 ? [...lines, `  and ${rest} more`] : lines;
};

const verdict = (ok, detail, files = [], max = MAX_LISTED) => ({
  ok,
  lines: [`${ok ? "ok" : "refuse"} reviewed: ${detail}`, ...listed(files, max)],
});

function start(context) {
  const { env, repo, record, now } = context;
  const { base, head, branch, files } = contentOf(context);
  const todo = unreviewed(files, record.done, "work");
  const changed = files.filter(differs);
  if (changed.length > MAX_FILES) {
    return verdict(
      false,
      `over ${MAX_FILES} changed files; too many to record`,
    );
  }
  const id = randomBytes(4).toString("hex");
  const seen = {
    id,
    branch,
    head,
    files: Object.fromEntries(
      changed.map((file) => [file.path, [file.work, file.base]]),
    ),
  };
  if (!writeRecord(env, repo, { ...record, seen }, now)) {
    return verdict(false, "the record could not be written");
  }
  const open = record.done?.open ?? 0;
  const still = open > 0 ? `; ${open} must-fix open in the last record` : "";
  return verdict(
    true,
    `started; snapshot ${id}; ${todo.length} file(s) to review, compared with ${base}${still}`,
    todo,
    MAX_FILES,
  );
}

function recount({ env, repo, record, open, now }) {
  if (record.done === undefined || open === null) {
    return verdict(
      false,
      "no file was recorded; run start before reviewers, then record with --snapshot <id>",
    );
  }
  const next = { ...record, done: { ...record.done, open } };
  if (!writeRecord(env, repo, next, now)) {
    return verdict(false, "the record could not be written");
  }
  return verdict(
    true,
    `count changed to ${open} must-fix open; no file was marked as reviewed`,
  );
}

function finish(context) {
  const { env, repo, record, snapshot, open, now } = context;
  if (snapshot === null) return recount(context);
  if (record.seen?.id !== snapshot) {
    return verdict(
      false,
      `snapshot ${snapshot} is not the pending one (another review of this repo started, or it was already recorded); run start again, review only what changed since you read it, and record the new snapshot`,
    );
  }
  const { branch, head, files } = record.seen;
  const done = { branch, head, files, open: open ?? 0 };
  if (!writeRecord(env, repo, { done }, now)) {
    return verdict(false, "the record could not be written");
  }
  return verdict(true, `recorded, ${done.open} must-fix open`);
}

function check(context) {
  const { record, committed } = context;
  const { files } = contentOf(context);
  if (!files.some(differs)) return verdict(true, "nothing to review");
  const rule = committed ? "committed" : "work";
  const todo = unreviewed(files, record.done, rule);
  if (todo.length > 0) {
    const what = committed
      ? "committed file(s) differ from what was reviewed"
      : "file(s) not reviewed";
    return verdict(false, `${todo.length} ${what}`, todo);
  }
  const open = record.done?.open ?? 0;
  if (open > 0) return verdict(false, `${open} must-fix finding(s) open`);
  return verdict(true, "this content was reviewed");
}

const RUN = { start, record: finish, check };

export function reviewed(
  action,
  {
    env,
    repo,
    key,
    kit,
    base = null,
    open = null,
    snapshot = null,
    committed = false,
    now,
  },
) {
  const record = readRecord(env, repo);
  return RUN[action]({
    env,
    repo,
    key,
    kit,
    base,
    open,
    snapshot,
    committed,
    record,
    now,
  });
}
