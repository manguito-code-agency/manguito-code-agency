import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  catalogEntry,
  catalogFiles,
  fakeFetcher,
  recordAnswer,
  repoRoot,
  writeExpoApp,
} from "./mca-fixture.mjs";

const shippedSkills = JSON.parse(
  readFileSync(
    join(repoRoot, "payload", "core", "skills-catalog.json"),
    "utf8",
  ),
).skills;

export const IMPECCABLE = catalogEntry("impeccable");
export const SKILL_DIR = ".agents/skills/impeccable";
export const PROGRAM_FILES = [
  `${SKILL_DIR}/scripts/launch`,
  `${SKILL_DIR}/scripts/lib/util.mjs`,
];

export const impeccableFetcher = (note = "v1") =>
  fakeFetcher({
    files: catalogFiles(note),
    heads: Object.fromEntries(
      shippedSkills.map((entry) => [entry.repo, entry.commit]),
    ),
  });

export async function installImpeccable(world, answer) {
  writeExpoApp(world.box);
  await world.mca(["init", "--yes", "--no-third-party"]);
  if (answer !== null) recordAnswer(world, answer);
  return world.mca(["update", "--yes"], { fetcher: impeccableFetcher() });
}

export const impeccableLock = (world) =>
  world.lock().thirdParty.find((owned) => owned.name === "impeccable");

export function editProgramFile(world) {
  writeFileSync(join(world.ws, PROGRAM_FILES[0]), "mine\n");
}

export function removedCopy(world) {
  const root = join(world.ws, ".agents", ".removed");
  const [stamp] = readdirSync(root);
  return join(root, stamp, PROGRAM_FILES[0]);
}
