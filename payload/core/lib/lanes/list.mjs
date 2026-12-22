import { lstatSync } from "node:fs";
import { createGit } from "./git.mjs";
import { laneDir, lanesRoot, listMetas } from "./paths.mjs";
import { unlandedFiles, withLane } from "./unlanded.mjs";

function describe(options) {
  const { dir, meta } = options;
  if (lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() !== true) {
    return { branch: "?", changed: "missing" };
  }
  try {
    return withLane(options, ({ view, refs }) => ({
      branch: refs.branch ?? "(detached)",
      changed: unlandedFiles(view, meta).length,
    }));
  } catch {
    return { branch: "?", changed: "unreadable" };
  }
}

export function listLanes({ workspace }, { env, timeoutMs }) {
  const root = lanesRoot(workspace, env);
  if (root === null) return [];
  const at = createGit({ env, timeoutMs });
  return listMetas(root).map((meta) => {
    const dir = laneDir(root, meta.repo, meta.lane);
    const state = meta.ready
      ? describe({ workspace, at, root, dir, meta })
      : { branch: "?", changed: "unfinished" };
    return {
      repo: meta.repo,
      lane: meta.lane,
      base: String(meta.mainHead).slice(0, 7),
      ...state,
      dir,
    };
  });
}
