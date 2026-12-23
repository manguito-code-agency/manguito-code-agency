import { isDeepStrictEqual } from "node:util";

const EMPTY = { requires: [], contributes: {}, provides: {} };

const isObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const sameShape = (before, after) =>
  Array.isArray(before) &&
  Array.isArray(after) &&
  before.length === after.length &&
  [...before, ...after].every(isObject);

export function changedPaths(before, after, path = "") {
  if (isDeepStrictEqual(before, after)) return [];
  const rows = sameShape(before, after);
  if (!rows && !(isObject(before) && isObject(after))) return [path];
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])];
  return keys.flatMap((key) => {
    const step = rows ? `${path}[${key}]` : [path, key].filter(Boolean);
    const next = rows ? step : step.join(".");
    return changedPaths(before[key], after[key], next);
  });
}

export function readManifestText(text) {
  if (typeof text !== "string") return null;
  try {
    const parsed = JSON.parse(text);
    return isObject(parsed) ? { ...EMPTY, ...parsed } : null;
  } catch {
    return null;
  }
}
