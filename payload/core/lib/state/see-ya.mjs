import { lstatSync, mkdirSync, readdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import { readRegularFile } from "../hooks/regular-file.mjs";
import { stripUnprintable } from "../printable.mjs";

export const PILE_FOLDERS = [
  ".agents",
  ".agents/state",
  ".agents/state/see-ya",
];

const MAX_BRIEF_BYTES = 16384;
const MAX_FIELD_CHARS = 200;
const KEYS = new Set(["title", "saved", "workspace", "checklist", "next"]);
const DATE_PREFIX = /^\d{4}-\d{2}-\d{2}-\d{4}-/;
const NUMBER = /^\d{1,6}$/;

function isRealDirectory(path) {
  try {
    return lstatSync(path).isDirectory();
  } catch {
    return false;
  }
}

function isRegularFile(path) {
  try {
    return lstatSync(path).isFile();
  } catch {
    return false;
  }
}

function pileDir(workspace) {
  return join(workspace, ...PILE_FOLDERS[2].split("/"));
}

function parseFields(text) {
  const fields = {
    title: "",
    saved: "",
    workspace: "",
    checklist: "",
    next: "",
  };
  const lines = text.split("\n");
  if (lines[0].trim() !== "---") return fields;
  for (const line of lines.slice(1)) {
    if (line.trim() === "---") break;
    const colon = line.indexOf(":");
    if (colon === -1) continue;
    const key = line.slice(0, colon).trim();
    if (!KEYS.has(key)) continue;
    fields[key] = stripUnprintable(line.slice(colon + 1).trim()).slice(
      0,
      MAX_FIELD_CHARS,
    );
  }
  return fields;
}

function slugOf(name) {
  const base = name.slice(0, -".md".length);
  return DATE_PREFIX.test(base) ? base.replace(DATE_PREFIX, "") : base;
}

export function listPile(workspace) {
  const dir = pileDir(workspace);
  const folders = PILE_FOLDERS.map((rel) => join(workspace, ...rel.split("/")));
  if (!folders.every(isRealDirectory)) return [];
  const entries = [];
  for (const name of readdirSync(dir).sort().reverse()) {
    if (!name.endsWith(".md")) continue;
    const file = join(dir, name);
    if (!isRegularFile(file)) continue;
    const text = readRegularFile(file, MAX_BRIEF_BYTES);
    if (text === null) continue;
    const fields = parseFields(text);
    entries.push({
      name,
      file,
      slug: slugOf(name),
      ...fields,
      title: fields.title || slugOf(name),
    });
  }
  return entries;
}

export function formatPile(entries) {
  if (entries.length === 0) return "The resume pile is empty.\n";
  const lines = [`${entries.length} saved chat(s), newest first:`];
  entries.forEach((entry, index) => {
    lines.push(
      `${index + 1}. ${entry.title} - saved ${entry.saved}, workspace ${entry.workspace} [${entry.slug}]`,
    );
    if (entry.next) lines.push(`   next: ${entry.next}`);
    if (entry.checklist) lines.push(`   checklist: ${entry.checklist}`);
  });
  return `${lines.join("\n")}\n`;
}

export function pickEntry(entries, pick) {
  const byNumber = NUMBER.test(pick) ? entries[Number(pick) - 1] : undefined;
  return byNumber ?? entries.find((candidate) => candidate.slug === pick);
}

export function takeEntry(workspace, pick) {
  const entry = pickEntry(listPile(workspace), pick);
  if (entry === undefined) return null;
  const takenDir = join(pileDir(workspace), "taken");
  const existing = lstatSync(takenDir, { throwIfNoEntry: false });
  if (existing === undefined) {
    mkdirSync(takenDir);
  } else if (!existing.isDirectory()) {
    throw new Error(`${takenDir} is not a folder`);
  }
  const target = join(takenDir, entry.name);
  renameSync(entry.file, target);
  return target;
}
