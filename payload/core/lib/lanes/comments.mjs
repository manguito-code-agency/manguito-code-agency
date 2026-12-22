import { dirname } from "node:path";
import { createGit } from "./git.mjs";
import { LaneError } from "./paths.mjs";
import { withLane } from "./unlanded.mjs";
import { sweepViews } from "./view.mjs";

const BASE_NAME = "lane-base";

export function laneChanges({ dir, meta }, base, { env, timeoutMs }) {
  if (base !== BASE_NAME) {
    throw new LaneError(`in a lane the base is ${BASE_NAME}, not ${base}`);
  }
  sweepViews();
  const lane = {
    workspace: meta.workspace,
    at: createGit({ env, timeoutMs }),
    root: dirname(dir),
    dir,
    meta,
  };
  return withLane(lane, ({ view }) =>
    view.added(meta.tree, view.snapshot(meta.tree)),
  );
}
