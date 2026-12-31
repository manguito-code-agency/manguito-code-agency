import { createGit } from "../lanes/git.mjs";
import { lanesRoot, listMetas, mainRepo } from "../lanes/paths.mjs";
import { counted } from "../printable.mjs";

const STALE_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

function historyProblem(ws, at, meta) {
  try {
    const main = at(mainRepo(ws, meta.repo));
    if (main.attempt("rev-parse", "--verify", "-q", "HEAD") === null) {
      return "has a repo that cannot be read";
    }
    const merged = main.attempt(
      "merge-base",
      "--is-ancestor",
      meta.mainHead,
      "HEAD",
    );
    return merged === null
      ? "starts from a commit that left the main history"
      : null;
  } catch {
    return "has lost its repo";
  }
}

function problems(ws, at, meta, now) {
  const found = [];
  if (now - Date.parse(meta.openedAt) > STALE_DAYS * DAY_MS) {
    found.push(`is older than ${STALE_DAYS} days`);
  }
  if (!meta.ready) found.push("did not finish opening");
  const history = historyProblem(ws, at, meta);
  if (history !== null) found.push(history);
  return found.map((problem) => `${meta.repo} ${meta.lane} ${problem}`);
}

export function checkLanes(add, { ws, env = process.env, now = Date.now() }) {
  let root;
  let metas;
  try {
    root = lanesRoot(ws, env);
    metas = root === null ? [] : listMetas(root);
  } catch (error) {
    add("lanes", "warn", error.message);
    return;
  }
  const open = counted(metas.length, "open lane");
  const at = createGit({ env });
  const found = metas.flatMap((meta) => problems(ws, at, meta, now));
  if (found.length === 0) {
    add("lanes", "ok", open);
  } else {
    add("lanes", "warn", `${open}: ${found.join("; ")}`);
  }
}
