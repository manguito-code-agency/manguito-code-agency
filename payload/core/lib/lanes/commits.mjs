import { baseOf } from "./record.mjs";
import { isObjectId, readHeadLog } from "./refs.mjs";

function missingFrom(main, ids) {
  if (ids.length === 0) return [];
  const answers = main
    .feed(`${ids.join("\n")}\n`, "cat-file", "--batch-check=%(objectname)")
    .split("\n");
  return ids.filter((_, index) => answers[index].endsWith(" missing"));
}

function isLanded(view, meta, commit) {
  const tree = `${commit}^{tree}`;
  const own = view.names(meta.base, tree, { source: view.history });
  if (own.length === 0) return true;
  const differs = new Set(
    view.names(baseOf(meta), tree, { source: view.history }),
  );
  return own.every((path) => !differs.has(path));
}

function holdsNamedWork({ view, main, refs }, meta) {
  const kept = refs.kept.filter((id) => id !== meta.base);
  if (kept.length === 0) return false;
  const commits = view.history
    .feed(
      `${kept.map((id) => `${id}^{commit}`).join("\n")}\n`,
      "cat-file",
      "--batch-check=%(objectname)",
    )
    .split("\n")
    .filter(isObjectId);
  return missingFrom(main, [...new Set(commits)]).some(
    (id) => !isLanded(view, meta, id),
  );
}

function holdsUnlandedTips({ view, main, refs, dir }, meta) {
  const log = readHeadLog(dir);
  const kept = log.ids.filter((id) => !log.amended.has(id));
  const tips = [...new Set([...refs.tips, ...kept])];
  if (tips.length === 0) return false;
  const seen = [meta.base, meta.landed?.head].filter(Boolean);
  for (;;) {
    const revisions = [...tips, ...seen.map((id) => `^${id}`)].join("\n");
    const found = view.history
      .feed(
        `${revisions}\n`,
        "rev-list",
        "--topo-order",
        "--ignore-missing",
        "--stdin",
      )
      .split("\n")
      .filter(Boolean);
    const [next] = missingFrom(main, found);
    if (next === undefined) return false;
    if (!isLanded(view, meta, next)) return true;
    seen.push(next);
  }
}

export const hasStrayCommits = (lane, meta) =>
  holdsNamedWork(lane, meta) || holdsUnlandedTips(lane, meta);
