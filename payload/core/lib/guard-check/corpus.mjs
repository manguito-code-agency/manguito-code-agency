import { createHash } from "node:crypto";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const corpusFile = join(
  dirname(fileURLToPath(import.meta.url)),
  "corpus",
  "guard-corpus.txt",
);

const MAX_CORPUS_COMMAND_CHARS = 2048;
export const CORPUS_BUDGET_BYTES = 256 * 1024;
const CORPUS_FILL_BYTES = 250_000;

export function corpusShips(file = corpusFile) {
  try {
    return statSync(file).size <= CORPUS_BUDGET_BYTES;
  } catch {
    return false;
  }
}

export function loadCorpus(file = corpusFile) {
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line));
}

function readLines(file) {
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.stringify(JSON.parse(line)))
    .filter((line) => JSON.parse(line).length <= MAX_CORPUS_COMMAND_CHARS);
}

function byHash(a, b) {
  const left = createHash("sha1").update(a).digest("hex");
  const right = createHash("sha1").update(b).digest("hex");
  return left < right ? -1 : left > right ? 1 : 0;
}

export function compactCorpus(
  rawFiles,
  outFile = corpusFile,
  { keep = [], budgetBytes = CORPUS_FILL_BYTES } = {},
) {
  const kept = new Set(keep.flatMap(readLines));
  const extra = new Set(rawFiles.flatMap(readLines));
  for (const line of kept) extra.delete(line);
  const lines = new Set(kept);
  let size = [...kept].reduce(
    (sum, line) => sum + Buffer.byteLength(line) + 1,
    0,
  );
  for (const line of [...extra].sort(byHash)) {
    if (size + Buffer.byteLength(line) + 1 > budgetBytes) continue;
    lines.add(line);
    size += Buffer.byteLength(line) + 1;
  }
  const sorted = [...lines].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  writeFileSync(outFile, `${sorted.join("\n")}\n`);
  return sorted.length;
}
