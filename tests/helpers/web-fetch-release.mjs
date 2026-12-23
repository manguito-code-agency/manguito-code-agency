import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { SETTINGS, allowOf } from "./allow-rules.mjs";
import { clonePackage } from "./mca-fixture.mjs";

export function releaseWithoutWebFetch(box, version = "0.2.4", lists = []) {
  const dir = clonePackage(box, { lists, version });
  const file = `${dir}/payload/core/permissions.json`;
  const catalog = JSON.parse(readFileSync(file, "utf8"));
  catalog.groups.find((group) => group.id === "web-search").tools = [
    "WebSearch",
  ];
  writeFileSync(file, JSON.stringify(catalog));
  return { version, dir };
}

export async function upgradeToWebFetch(world, { allow, others = [] }) {
  world.box.write(
    `ws/${SETTINGS}`,
    `${JSON.stringify({ permissions: { allow } }, null, 2)}\n`,
  );
  const older = releaseWithoutWebFetch(world.box);
  for (const cwd of [world.ws, ...others]) {
    await world.mca(["init", "--yes", "--no-third-party"], {
      cwd,
      packageRoot: older.dir,
    });
  }
  assert.equal(allowOf(world).includes("WebFetch"), allow.includes("WebFetch"));
  const next = clonePackage(world.box, { lists: [older], version: "9.9.9" });
  const result = await world.mca(["upgrade"], { packageRoot: next });
  assert.equal(result.code, 0, result.err);
  return next;
}

export function deleteWebFetch(world) {
  const settings = world.json(SETTINGS);
  settings.permissions.allow = allowOf(world).filter(
    (rule) => rule !== "WebFetch",
  );
  world.box.write(`ws/${SETTINGS}`, JSON.stringify(settings));
}
