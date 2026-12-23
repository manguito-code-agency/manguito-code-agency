import { realpathSync } from "node:fs";
import { hostname } from "node:os";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";

export const FOLD_CASE =
  process.platform === "darwin" || process.platform === "win32";
export const MAX_PATH_CHARS = 4096;
export const MAX_PATH_SEGMENTS = 256;
export const MAX_PATHS = 64;

export function composed(text, platform = process.platform) {
  return platform === "darwin" ? text.normalize("NFC") : text;
}

export function foldCase(text) {
  return FOLD_CASE ? composed(text).toLowerCase() : text;
}

export function oversizedPaths(paths) {
  return (
    paths.length > MAX_PATHS ||
    paths.some(
      (path) =>
        path.length > MAX_PATH_CHARS ||
        path.split(sep).length > MAX_PATH_SEGMENTS,
    )
  );
}

export function toPosix(path) {
  return path.split(sep).join("/");
}

export function realNearest(target) {
  const abs = resolve(target);
  if (abs.length > MAX_PATH_CHARS) return abs;
  const tail = [];
  let current = abs;
  for (;;) {
    try {
      return join(realpathSync.native(current), ...tail);
    } catch {
      const parent = dirname(current);
      if (parent === current) return abs;
      tail.unshift(foldCase(basename(current)));
      current = parent;
    }
  }
}

export function createRealResolver() {
  const known = new Map();
  return (target) => {
    const abs = resolve(target);
    let real = known.get(abs);
    if (real === undefined) {
      real = realNearest(abs);
      known.set(abs, real);
    }
    return real;
  };
}

export function isInside(target, dir) {
  const rel = relative(composed(dir), composed(target));
  if (rel === "") return true;
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

export function relativePosix(base, target) {
  return isInside(target, base)
    ? toPosix(relative(composed(base), composed(target)))
    : null;
}

export class NeedsConfirm extends Error {}

const DEVICE_PREFIX = /^[\\/]{2}[?.][\\/]/;
const UNC_VERBATIM = /^UNC[\\/]/i;
const LOCAL_UNC =
  /^[\\/]{2}(?:localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[?::1\]?)(?=[\\/]|$)/i;
const DRIVE_PREFIX = /^[A-Za-z]:/;

function streamColon(segment, brackets) {
  const colon = segment.indexOf(":");
  if (!brackets || colon === -1) return colon;
  const open = segment.indexOf("[");
  const close = segment.lastIndexOf("]");
  const listed = open !== -1 && open < colon && colon < close;
  return listed ? segment.indexOf(":", close + 1) : colon;
}

function windowsSegment(segment, brackets) {
  if (segment === "." || segment === "..") return segment;
  const colon = streamColon(segment, brackets);
  const named = colon === -1 ? segment : segment.slice(0, colon);
  return named.replace(/[. ]+$/, "");
}

export function canonicalPath(
  text,
  platform = process.platform,
  { brackets = false } = {},
) {
  if (platform !== "win32") return text;
  let rest = text;
  if (DEVICE_PREFIX.test(rest)) {
    rest = rest.slice(4);
    if (UNC_VERBATIM.test(rest)) rest = `\\\\${rest.slice(4)}`;
    else if (!DRIVE_PREFIX.test(rest)) {
      throw new NeedsConfirm(
        "Guard: this Windows device path cannot be checked safely. Confirm it by hand.",
      );
    }
  }
  const host = hostname().toLowerCase();
  const unc = /^[\\/]{2}([^\\/]+)/.exec(rest)?.[1]?.toLowerCase();
  if (LOCAL_UNC.test(rest) || (unc !== undefined && unc === host)) {
    throw new NeedsConfirm(
      "Guard: this network path points at this machine and cannot be checked safely. Confirm it by hand.",
    );
  }
  const drive = DRIVE_PREFIX.exec(rest)?.[0] ?? "";
  const parts = rest.slice(drive.length).split(/([\\/]+)/);
  return (
    drive +
    parts
      .map((part, at) => (at % 2 === 0 ? windowsSegment(part, brackets) : part))
      .join("")
  );
}

export function wildcardBase(text) {
  const prefix = DEVICE_PREFIX.exec(text)?.[0] ?? "";
  const body = text.slice(prefix.length);
  const parts = body.split(/([\\/]+)/);
  const wild = parts.findIndex(
    (part, at) => at % 2 === 0 && /[*?[]/.test(part),
  );
  if (wild === -1) return text;
  if (wild === 0) return prefix === "" ? "." : prefix;
  const base = parts.slice(0, wild - 1).join("");
  if (base === "") return prefix === "" ? parts[1][0] : prefix;
  return prefix + (/^[A-Za-z]:$/.test(base) ? `${base}/` : base);
}
