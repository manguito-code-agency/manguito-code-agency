import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { listPile, pickEntry } from "../../state/see-ya.mjs";
import { realNearest, relativePosix } from "../paths.mjs";
import { ensureHooksDir, safeId } from "../queue.mjs";
import { isPlainName } from "../../report/paths.mjs";

const MAX_LOG_BYTES = 2 * 1024 * 1024;
const COMPACT_BYTES = 1024 * 1024;
const MAX_WRITES_KEPT = 2000;
const MAX_PATHS = 64;
const PILE_TAKE = /\bsee-ya\s+take\s+["']?([A-Za-z0-9._-]+)/;
export const DEFAULT_HUMAN_PLAN_DIR = ".agents/state/human-plan";
const DEFAULT_PLANS_DIR = ".agents/state/plans";

function logPath(session, env) {
  if (!session) return null;
  const dir = ensureHooksDir(env);
  return dir === null ? null : join(dir, `${safeId(session)}.checklist.jsonl`);
}

const noFollow = () => constants.O_NOFOLLOW ?? 0;

function readTail(file) {
  let fd;
  try {
    const flags = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0);
    fd = openSync(file, flags | noFollow());
    const stat = fstatSync(fd);
    if (!stat.isFile()) return "";
    const length = Math.min(stat.size, MAX_LOG_BYTES);
    const buffer = Buffer.alloc(length);
    const read = readSync(fd, buffer, 0, length, stat.size - length);
    return buffer.toString("utf8", 0, read);
  } catch {
    return "";
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

const lined = (entries) =>
  entries.map((entry) => `${JSON.stringify(entry)}\n`).join("");

function parseLine(line) {
  try {
    return JSON.parse(line) ?? {};
  } catch {
    return {};
  }
}

const isTopic = (name) =>
  typeof name === "string" &&
  isPlainName(name) &&
  name !== "." &&
  name !== "..";

function logOf(text) {
  const log = { topics: new Set(), writes: new Map(), heldAt: null };
  for (const line of text.split("\n")) {
    const entry = parseLine(line);
    if (isTopic(entry.topic)) log.topics.add(entry.topic);
    if (typeof entry.file === "string") {
      log.writes.delete(entry.file);
      log.writes.set(entry.file, entry.at);
    }
    if (typeof entry.agents === "boolean") {
      log.heldAt = entry.agents ? entry.at : null;
    }
  }
  return log;
}

function compact(file) {
  const { topics, writes, heldAt } = logOf(readTail(file));
  const entries = [
    ...[...topics].map((topic) => ({ topic })),
    ...[...writes]
      .slice(-MAX_WRITES_KEPT)
      .map(([path, at]) => ({ file: path, at })),
    ...(heldAt === null ? [] : [{ agents: true, at: heldAt }]),
  ];
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(temp, lined(entries), { flag: "wx", mode: 0o600 });
  renameSync(temp, file);
}

export function noteSession(session, entries, env) {
  const file = logPath(session, env);
  if (file === null || entries.length === 0) return;
  const flags = constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT;
  let fd;
  let size;
  try {
    fd = openSync(file, flags | noFollow(), 0o600);
    writeFileSync(fd, lined(entries));
    size = fstatSync(fd).size;
  } catch (error) {
    if (error.code === "ELOOP") return;
    throw error;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
  if (size > COMPACT_BYTES) compact(file);
}

export function readSession(session, env) {
  const file = logPath(session, env);
  return logOf(file === null ? "" : readTail(file));
}

export function noteLanded(env, root, paths) {
  const session = env.CLAUDE_CODE_SESSION_ID || env.ANTIGRAVITY_CONVERSATION_ID;
  const at = Date.now();
  const entries = paths.map((path) => ({
    file: realNearest(join(root, path)),
    at,
  }));
  try {
    noteSession(session, entries, env);
  } catch {
    return;
  }
}

export function planFile(ctx, topic) {
  const dir = ctx.kit?.gates?.plan?.plansDir ?? DEFAULT_PLANS_DIR;
  return resolve(ctx.workspace, dir, `${topic}.md`);
}

function topicOf(ctx, path) {
  const humanPlanDir = ctx.config.humanPlanDir ?? DEFAULT_HUMAN_PLAN_DIR;
  const under = (dir) => relativePosix(realNearest(dir), path);
  const [topic, ...rest] =
    under(resolve(ctx.workspace, humanPlanDir))?.split("/") ?? [];
  if (topic && rest.length > 0) return topic;
  const name = under(dirname(planFile(ctx, "any")));
  if (!name?.endsWith(".md") || name.includes("/")) return null;
  return basename(name, ".md");
}

function fileEntry(ctx, path) {
  const real = realNearest(path);
  const topic = topicOf(ctx, real);
  return topic === null ? { file: real, at: Date.now() } : { topic };
}

function resumedEntries(ctx, command) {
  const pick = PILE_TAKE.exec(command)?.[1];
  if (pick === undefined) return [];
  const checklist = pickEntry(listPile(ctx.workspace), pick)?.checklist;
  if (!checklist) return [];
  const path = resolve(ctx.workspace, checklist.replaceAll("`", ""));
  const topic = topicOf(ctx, realNearest(path));
  return topic === null ? [] : [{ topic }];
}

const RECORDERS = {
  write: (event, ctx) =>
    event.paths.slice(0, MAX_PATHS).map((path) => fileEntry(ctx, path)),
  shell: (event, ctx) => resumedEntries(ctx, event.command),
};
RECORDERS.edit = RECORDERS.write;

export function recordWork(event, ctx) {
  if (!Object.hasOwn(RECORDERS, event.tool)) return;
  const session = event.parentSessionId || event.sessionId;
  noteSession(session, RECORDERS[event.tool](event, ctx), ctx.env);
}
