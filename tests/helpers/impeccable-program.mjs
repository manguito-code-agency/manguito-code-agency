import { readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  catalogEntry,
  catalogFetcher,
  recordAnswer,
  writeExpoApp,
} from "./mca-fixture.mjs";

export const IMPECCABLE = catalogEntry("impeccable");
export const SKILL_DIR = ".agents/skills/impeccable";
export const PROGRAM_FILES = [
  `${SKILL_DIR}/scripts/launch`,
  `${SKILL_DIR}/scripts/lib/util.mjs`,
];

export const impeccableFetcher = catalogFetcher;

export async function installImpeccable(world, answer) {
  writeExpoApp(world.box);
  await world.mca(["init", "--yes", "--no-third-party"], {
    interactive: false,
  });
  if (answer !== null) recordAnswer(world, answer);
  return world.mca(["update", "--yes"], {
    interactive: false,
    fetcher: impeccableFetcher(),
  });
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
