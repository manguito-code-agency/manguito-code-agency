import { readFileSync } from "node:fs";
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { migrateKitConfig } from "../../src/installer/kit-migrate.mjs";
import {
  clonePackage,
  makeWorld,
  repoRelease,
} from "../helpers/mca-fixture.mjs";
import { quiet } from "../helpers/foreign-core.mjs";
import { KIT, plantFolder } from "../helpers/folder-inputs.mjs";
import { hashInput } from "../../src/installer/surface.mjs";
import { snapshotTree } from "../helpers/mca-fixture.mjs";

let world;

beforeEach(() => {
  world = makeWorld();
});

afterEach(() => world.cleanup());

const OLD_TIERS = { deep: "pro", standard: "flash", fast: "flash_lite" };
const NEW_TIERS = { deep: "inherit", standard: "inherit", fast: "flash" };
const OLD_EFFORTS = {
  low: "low",
  medium: "medium",
  high: "high",
  xhigh: "high",
};

const OLD_READ_ONLY = [
  ".agents/core/**",
  ".agents/skills/agency-*/**",
  ".agents/kit.json",
  ".agents/kit.lock.json",
  ".agents/hooks.json",
  ".agents/.backup/**",
  ".mcp.json",
  ".claude/settings.json",
  ".claude/settings.local.json",
];
const RENAMED_READ_ONLY = OLD_READ_ONLY.map((path) =>
  path.replace("/agency-*/", "/mca-*/"),
);
const NEW_READ_ONLY = RENAMED_READ_ONLY.flatMap((path) =>
  path === ".mcp.json" ? [path, ".agents/mcp_config.json"] : [path],
);

const unitCases = [
  [
    "old default is rewritten",
    {
      tiers: { antigravity: OLD_TIERS },
      efforts: { antigravity: OLD_EFFORTS },
    },
    { tiers: { antigravity: NEW_TIERS } },
    ["tiers.antigravity", "efforts.antigravity"],
    [],
  ],
  [
    "the old default in another key order is still the old default",
    {
      tiers: {
        antigravity: { fast: "flash_lite", deep: "pro", standard: "flash" },
      },
      efforts: {
        antigravity: {
          xhigh: "high",
          high: "high",
          medium: "medium",
          low: "low",
        },
      },
    },
    { tiers: { antigravity: NEW_TIERS } },
    ["tiers.antigravity", "efforts.antigravity"],
    [],
  ],
  [
    "other efforts survive the removal",
    {
      efforts: { antigravity: OLD_EFFORTS, claude: { low: "low" } },
    },
    { efforts: { claude: { low: "low" } } },
    ["efforts.antigravity"],
    [],
  ],
  [
    "hand-edited values are kept with a note",
    {
      tiers: { antigravity: { ...OLD_TIERS, deep: "flash" } },
      efforts: { antigravity: { ...OLD_EFFORTS, low: "high" } },
    },
    {
      tiers: { antigravity: { ...OLD_TIERS, deep: "flash" } },
      efforts: { antigravity: { ...OLD_EFFORTS, low: "high" } },
    },
    [],
    ["tiers.antigravity", "efforts.antigravity"],
  ],
  [
    "the 0.2.3 read-only list is renamed to the mca folders",
    { gates: { guard: { readOnlyPaths: OLD_READ_ONLY, noGitInit: ["."] } } },
    { gates: { guard: { readOnlyPaths: NEW_READ_ONLY, noGitInit: ["."] } } },
    ["gates.guard.readOnlyPaths"],
    [],
  ],
  [
    "the 0.2.4 read-only list gains the Antigravity connector file",
    { gates: { guard: { readOnlyPaths: RENAMED_READ_ONLY } } },
    { gates: { guard: { readOnlyPaths: NEW_READ_ONLY } } },
    ["gates.guard.readOnlyPaths"],
    [],
  ],
  [
    "a hand-edited read-only list is kept with a note",
    { gates: { guard: { readOnlyPaths: [...OLD_READ_ONLY, "docs/**"] } } },
    { gates: { guard: { readOnlyPaths: [...OLD_READ_ONLY, "docs/**"] } } },
    [],
    ["gates.guard.readOnlyPaths"],
  ],
  [
    "missing keys are untouched",
    { budget: { alwaysOnBytes: 1 } },
    { budget: { alwaysOnBytes: 1 } },
    [],
    [],
  ],
  [
    "the new default is not flagged",
    { tiers: { antigravity: NEW_TIERS } },
    { tiers: { antigravity: NEW_TIERS } },
    [],
    [],
  ],
];

for (const [name, input, config, changed, kept] of unitCases) {
  test(`migrateKitConfig: ${name}`, () => {
    const before = JSON.parse(JSON.stringify(input));
    const result = migrateKitConfig(input);
    assert.deepEqual(result.config, config);
    assert.deepEqual(result.changed, changed);
    assert.deepEqual(
      result.kept.map((item) => item.path),
      kept,
    );
    assert.deepEqual(input, before);
  });
}

const oldKit = {
  schema: 1,
  tiers: { antigravity: OLD_TIERS },
  efforts: { antigravity: OLD_EFFORTS },
};

test("a sealed kit.json is migrated, stays sealed and needs no trust prompt", async () => {
  plantFolder(world, { kit: oldKit });
  const first = await world.mca([...quiet, "--trust-kit-json"]);
  assert.equal(first.code, 0, first.err);
  assert.match(first.out, /update .*kit\.json.*tiers\.antigravity/);
  const migrated = world.json(KIT);
  assert.deepEqual(migrated.tiers.antigravity, NEW_TIERS);
  assert.equal("efforts" in migrated, false);
  assert.equal(world.lock().inputs[KIT], hashInput(world.ws, KIT));
  const again = await world.mca(quiet);
  assert.equal(again.code, 0, again.err);
});

test("a hand-edited tier map is kept and the run says so", async () => {
  const edited = {
    ...oldKit,
    tiers: { antigravity: { ...OLD_TIERS, deep: "flash" } },
  };
  plantFolder(world, { kit: edited });
  const result = await world.mca([...quiet, "--trust-kit-json"]);
  assert.equal(result.code, 0, result.err);
  assert.match(result.out, /tiers\.antigravity is hand-edited and kept/);
  assert.equal(world.json(KIT).tiers.antigravity.deep, "flash");
});

test("dry-run lists the migration and writes nothing", async () => {
  plantFolder(world, { kit: oldKit });
  const before = [snapshotTree(world.ws), snapshotTree(world.engine)];
  const result = await world.mca(["init", "--dry-run", "--no-third-party"]);
  assert.equal(result.code, 0, result.err);
  assert.match(result.out, /migrate tiers\.antigravity, efforts\.antigravity/);
  assert.match(
    result.out,
    /Antigravity models: deep inherit, standard inherit, fast flash/,
  );
  assert.deepEqual(
    [snapshotTree(world.ws), snapshotTree(world.engine)],
    before,
  );
});

test("a fresh dry-run prints the Antigravity models line", async () => {
  const result = await world.mca(["init", "--dry-run", "--no-third-party"]);
  assert.match(
    result.out,
    /Antigravity models: deep inherit, standard inherit, fast flash/,
  );
});

test("upgrade migrates every registered workspace", async () => {
  const other = world.addWorkspace("other");
  await world.mca(quiet);
  await world.mca(quiet, { cwd: other });
  for (const path of ["ws/.agents/kit.json", "other/.agents/kit.json"]) {
    const kit = JSON.parse(readFileSync(world.box.path(path), "utf8"));
    kit.tiers = { ...kit.tiers, antigravity: OLD_TIERS };
    kit.efforts = { ...kit.efforts, antigravity: OLD_EFFORTS };
    world.box.write(path, JSON.stringify(kit));
  }
  const pkg = clonePackage(world.box, {
    lists: [repoRelease],
    version: "9.9.9",
    roleNote: "Upgrade marker line.",
  });
  const result = await world.mca(["upgrade"], { packageRoot: pkg });
  assert.equal(result.code, 0, result.err + result.out);
  for (const path of ["ws/.agents/kit.json", "other/.agents/kit.json"]) {
    const kit = JSON.parse(readFileSync(world.box.path(path), "utf8"));
    assert.deepEqual(kit.tiers.antigravity, NEW_TIERS, path);
  }
});
