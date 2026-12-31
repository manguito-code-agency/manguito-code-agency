import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
} from "node:fs";
import { join, sep } from "node:path";
import { configDir } from "../cost/locate.mjs";

const BLOCK_BYTES = 1024 * 1024;
const MAX_SCAN_BYTES = 256 * BLOCK_BYTES;
const MAX_LINE_BYTES = 16 * BLOCK_BYTES;
const MAX_PATH_CHARS = 600;
const PROMPT_ID = /^[A-Za-z0-9-]{8,64}$/;
const NEWLINE = 10;

export function promptSource(promptId, transcriptPath) {
  const fits =
    PROMPT_ID.test(promptId) &&
    transcriptPath !== "" &&
    transcriptPath.length <= MAX_PATH_CHARS;
  return fits ? { id: promptId, log: transcriptPath } : {};
}

function ownTranscript(env, path) {
  try {
    if (!path.endsWith(".jsonl") || !lstatSync(path).isFile()) return null;
    const root = realpathSync.native(join(configDir(env), "projects"));
    const real = realpathSync.native(path);
    return real.startsWith(`${root}${sep}`) ? real : null;
  } catch {
    return null;
  }
}

function typedBy(row) {
  if (row.origin?.kind === "human" || row.turnOrigin === "human") return true;
  const scheduled =
    row.scheduledTaskId !== undefined ||
    row.wakeupSource !== undefined ||
    (row.isMeta === true && row.promptSource === "system");
  return scheduled ? false : null;
}

function verdictOf(line, id) {
  try {
    const row = JSON.parse(line.toString("utf8"));
    return row?.promptId === id ? typedBy(row) : null;
  } catch {
    return null;
  }
}

function findIn(lines, id) {
  let at = lines.lastIndexOf(id);
  while (at >= 0) {
    const start = lines.lastIndexOf(NEWLINE, at) + 1;
    const end = lines.indexOf(NEWLINE, at);
    const line = lines.subarray(start, end < 0 ? lines.length : end);
    const typed = verdictOf(line, id);
    if (typed !== null) return typed;
    at = start === 0 ? -1 : lines.lastIndexOf(id, start - 1);
  }
  return null;
}

function scanBack(fd, size, visit) {
  const floor = Math.max(0, size - MAX_SCAN_BYTES);
  let end = size;
  let head = Buffer.alloc(0);
  while (end > floor) {
    const start = Math.max(floor, end - BLOCK_BYTES);
    const block = Buffer.allocUnsafe(end - start);
    const length = readSync(fd, block, 0, block.length, start);
    const data = Buffer.concat([block.subarray(0, length), head]);
    const newline = data.indexOf(NEWLINE);
    const whole = newline < 0 ? data.length : newline + 1;
    const cut = start === 0 ? 0 : whole;
    if (visit(data.subarray(cut))) return;
    head = cut > MAX_LINE_BYTES ? Buffer.alloc(0) : data.subarray(0, cut);
    end = start;
  }
}

export function notTypedIds({ env, path, ids }) {
  const dropped = new Set();
  const open = new Set(ids.filter((id) => PROMPT_ID.test(id)));
  const real =
    open.size > 0 && typeof path === "string" ? ownTranscript(env, path) : null;
  if (real === null) return dropped;
  let fd;
  try {
    fd = openSync(
      real,
      constants.O_RDONLY |
        (constants.O_NONBLOCK ?? 0) |
        (constants.O_NOFOLLOW ?? 0),
    );
    const stat = fstatSync(fd);
    if (!stat.isFile()) return dropped;
    scanBack(fd, stat.size, (lines) => {
      for (const id of open) {
        const typed = findIn(lines, id);
        if (typed === null) continue;
        open.delete(id);
        if (!typed) dropped.add(id);
      }
      return open.size === 0;
    });
    return dropped;
  } catch {
    return dropped;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
