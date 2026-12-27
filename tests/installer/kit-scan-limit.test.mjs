import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { kitSafetyProblems } from "../../src/installer/kit-safety.mjs";
import { repoRoot } from "../helpers/mca-fixture.mjs";
import { makeTempDir } from "../helpers/temp-dir.mjs";

const DEFAULT_LIMIT = 500;

function declaredFiles() {
  const file = join(repoRoot, "payload", "core", "skills-catalog.json");
  return JSON.parse(readFileSync(file, "utf8"))
    .skills.filter((entry) => entry.autoInstall)
    .reduce((sum, entry) => sum + (entry.limits?.maxFiles ?? DEFAULT_LIMIT), 0);
}

function planted(count) {
  const ws = makeTempDir("mca-scan-");
  const folder = join(ws, ".claude", "skills", "big");
  mkdirSync(folder, { recursive: true });
  for (let index = 0; index < count; index += 1) {
    writeFileSync(join(folder, `${index}`), "");
  }
  return ws;
}

const codes = (ws, options) =>
  kitSafetyProblems(ws, options).map((problem) => problem.code);

test("every default skill at its declared limit, on both sides, fits the scan", () => {
  const ws = planted(2 * declaredFiles());
  assert.equal(codes(ws).includes("KIT_DIR_SCAN_LIMIT"), false);
});

test("files the kit never recorded still stop the scan past its limit", () => {
  const ws = planted(20);
  assert.deepEqual(codes(ws, { maxEntries: 10 }), ["KIT_DIR_SCAN_LIMIT"]);
});
