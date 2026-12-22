import { checkLane } from "./check.mjs";
import { mainRepo } from "./paths.mjs";
import { baseOf, objectStore } from "./record.mjs";
import { readRefs } from "./refs.mjs";
import { withView } from "./view.mjs";

export function withLane({ workspace, at, root, dir, meta }, use) {
  checkLane(dir);
  const mainDir = mainRepo(workspace, meta.repo);
  const main = at(mainDir);
  const store = objectStore(root, meta);
  return withView({ at, dir, main, mainDir, store }, (view) =>
    use({ view, main, mainDir, dir, refs: readRefs(dir) }),
  );
}

export function unlandedFiles(view, meta) {
  const base = baseOf(meta);
  return view.names(base, view.snapshot(base));
}
