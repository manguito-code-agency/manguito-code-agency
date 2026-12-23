import {
  lstatSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import {
  REQUESTS,
  SafePathError,
  assertPlain,
  isPlainFile,
} from "../safe-path.mjs";

const OWN =
  /^(?:(?:tracker|notify)-[A-Za-z0-9-]{1,80}\.json|PR_BODY-\d{1,9}\.md)$/;
const STALE_MS = 86_400_000;

export class RequestProblem extends Error {}

function real(path) {
  try {
    return realpathSync.native(path);
  } catch {
    return null;
  }
}

function relInside(path, workspace) {
  const target = real(workspace);
  const above = [];
  for (let dir = dirname(path); dir !== dirname(dir); dir = dirname(dir)) {
    above.unshift(dir);
  }
  const root = above.find((dir) => real(dir) === target);
  return root === undefined
    ? null
    : { root, rel: relative(root, path).split(sep).join("/") };
}

function refuseLinks(path, what, inside) {
  const linked = `${what} goes through a link; the kit reads request files only as real files`;
  if (inside === null) {
    if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw new RequestProblem(linked);
    }
    return;
  }
  try {
    assertPlain(inside.root, inside.rel);
  } catch (error) {
    if (!(error instanceof SafePathError)) throw error;
    throw new RequestProblem(
      error.code === "NOT_A_FILE" ? `${what} is not a file` : linked,
    );
  }
}

export function requestText(path, what, { cwd, workspace, limit }) {
  const abs = resolve(cwd, path);
  const inside = relInside(abs, workspace);
  refuseLinks(abs, what, inside);
  const stat = lstatSync(abs, { throwIfNoEntry: false });
  if (stat?.isFile() !== true)
    throw new RequestProblem(`${what} is not a file`);
  if (stat.size > limit) {
    throw new RequestProblem(`${what} is over ${limit} bytes`);
  }
  return { text: readFileSync(abs, "utf8"), rel: inside?.rel ?? null };
}

export function clearRequests(workspace, used, now) {
  try {
    assertPlain(workspace, REQUESTS, { kind: "folder" });
    const folder = join(workspace, ...REQUESTS.split("/"));
    const stale = (name) =>
      now() - lstatSync(join(folder, name)).mtimeMs > STALE_MS;
    for (const name of readdirSync(folder)) {
      const spent = used.includes(`${REQUESTS}/${name}`);
      if (!OWN.test(name) || !isPlainFile(workspace, `${REQUESTS}/${name}`)) {
        continue;
      }
      if (spent || stale(name)) rmSync(join(folder, name), { force: true });
    }
  } catch {
    return;
  }
}
