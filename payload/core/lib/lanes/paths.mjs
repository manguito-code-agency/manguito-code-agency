import { createHash, randomBytes } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { canonicalPath } from "../canonical-path.mjs";
import { removeTree, renameRetry } from "../fs-retry.mjs";
import { realNearest } from "../hooks/paths.mjs";
import { isPrivateDir } from "../hooks/queue.mjs";
import { readRegularFile } from "../hooks/regular-file.mjs";
import { parseJsonObject } from "../json-object.mjs";

const NAME = /^(?!\.)[A-Za-z0-9._-]{1,64}(?<!\.)$/;
const META_SUFFIX = "~lane.json";
const KIT_SUFFIX = "~lane.kit";
const MAX_META_BYTES = 16 * 1024;
const WORKSPACE_ID = /^[0-9a-f]{12}$/;

export class LaneError extends Error {
  constructor(message) {
    super(message);
    this.name = "LaneError";
  }
}

export function checkName(value, label) {
  if (typeof value !== "string" || !NAME.test(value)) {
    throw new LaneError(
      `invalid ${label} name ${JSON.stringify(value)}: letters, digits, . _ - only, no leading or trailing dot`,
    );
  }
  return value;
}

function isInside(child, root) {
  const rel = relative(root, child);
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

export function workspaceId(workspace) {
  return createHash("sha256")
    .update(canonicalPath(workspace))
    .digest("hex")
    .slice(0, 12);
}

export function mainRepo(workspace, repo) {
  checkName(repo, "repo");
  const root = canonicalPath(workspace);
  const missing = new LaneError(
    `${repo} is not a git repository inside the workspace`,
  );
  let dir;
  try {
    dir = canonicalPath(join(root, repo));
  } catch {
    throw missing;
  }
  if (dir === root || !isInside(dir, root) || !existsSync(join(dir, ".git"))) {
    throw missing;
  }
  return dir;
}

function requirePrivate(dir, uid) {
  if (!isPrivateDir(dir, { uid })) {
    throw new LaneError(
      `refusing the lanes folder ${dir}: it must be a real folder, owned by you, with no group or other permissions`,
    );
  }
}

function lanesBase(workspace, env, uid) {
  const override = env.MCA_LANES_DIR;
  if (override && !isAbsolute(override)) {
    throw new LaneError("MCA_LANES_DIR must be an absolute path");
  }
  const name = uid === undefined ? "mca-lanes" : `mca-lanes-${uid}`;
  const base = override || join(tmpdir(), name);
  if (isInside(realNearest(base), realNearest(workspace))) {
    throw new LaneError(
      `the lanes folder ${base} is inside the workspace; point MCA_LANES_DIR outside it`,
    );
  }
  return base;
}

export function lanesRoot(
  workspace,
  env,
  { create = false, uid = process.getuid?.() } = {},
) {
  const base = lanesBase(workspace, env, uid);
  const root = join(base, workspaceId(workspace));
  for (const dir of [base, root]) {
    if (create) mkdirSync(dir, { recursive: true, mode: 0o700 });
    else if (lstatSync(dir, { throwIfNoEntry: false }) === undefined) {
      return null;
    }
    requirePrivate(dir, uid);
  }
  return canonicalPath(root);
}

export function laneDir(root, repo, lane) {
  return join(root, `${repo}-${lane}`);
}

export function kitDir(root, repo, lane) {
  return `${laneDir(root, repo, lane)}${KIT_SUFFIX}`;
}

function metaPath(root, repo, lane) {
  return `${laneDir(root, repo, lane)}${META_SUFFIX}`;
}

function parseMeta(path) {
  if (lstatSync(path, { throwIfNoEntry: false })?.isFile() !== true) {
    return null;
  }
  const text = readRegularFile(path, MAX_META_BYTES);
  const parsed = text === null ? null : parseJsonObject(text);
  return parsed?.ok ? parsed.value : null;
}

export function readMeta(root, repo, lane) {
  const meta = parseMeta(metaPath(root, repo, lane));
  return meta?.repo === repo && meta.lane === lane ? meta : null;
}

export function writeMeta(root, meta) {
  const path = metaPath(root, meta.repo, meta.lane);
  const temp = `${path}.${randomBytes(4).toString("hex")}.tmp`;
  writeFileSync(temp, `${JSON.stringify(meta)}\n`, {
    flag: "wx",
    mode: 0o600,
  });
  renameRetry(temp, path);
}

export function removeMeta(root, repo, lane) {
  removeTree(kitDir(root, repo, lane));
  rmSync(metaPath(root, repo, lane), { force: true });
}

export function listMetas(root) {
  return readdirSync(root)
    .filter((name) => name.endsWith(META_SUFFIX))
    .sort()
    .flatMap((name) => {
      const meta = parseMeta(join(root, name));
      const owned =
        meta !== null && name === `${meta.repo}-${meta.lane}${META_SUFFIX}`;
      return owned ? [meta] : [];
    });
}

export function requireLane(root, repo, lane) {
  checkName(lane, "lane");
  checkName(repo, "repo");
  const missing = new LaneError(`no lane ${lane} for ${repo}`);
  if (root === null) throw missing;
  const dir = laneDir(root, repo, lane);
  const meta = readMeta(root, repo, lane);
  const stat = lstatSync(dir, { throwIfNoEntry: false });
  if (stat !== undefined && !stat.isDirectory()) {
    throw new LaneError(
      `refusing ${dir}: it is a link or a file, not a folder lane open created`,
    );
  }
  if (meta === null) {
    if (stat === undefined) throw missing;
    throw new LaneError(
      `refusing ${dir}: lane open has no record of creating it for ${repo} ${lane}`,
    );
  }
  if (stat !== undefined && canonicalPath(dir) !== dir) {
    throw new LaneError(
      `refusing ${dir}: it resolves outside the lanes folder`,
    );
  }
  return { dir, meta, exists: stat !== undefined };
}

function recorded(dir) {
  const meta = parseMeta(`${dir}${META_SUFFIX}`);
  const trusted =
    meta?.ready === true &&
    `${meta.repo}-${meta.lane}` === basename(dir) &&
    typeof meta.workspace === "string" &&
    workspaceId(meta.workspace) === basename(dirname(dir));
  if (!trusted) {
    throw new LaneError(
      `${dir} is a lane, but its record cannot be used; drop it and open it again`,
    );
  }
  return { dir, meta };
}

export function findLane(path) {
  let dir = canonicalPath(path);
  while (dirname(dir) !== dir) {
    if (
      WORKSPACE_ID.test(basename(dirname(dir))) &&
      lstatSync(`${dir}${META_SUFFIX}`, { throwIfNoEntry: false }) !== undefined
    ) {
      return recorded(dir);
    }
    dir = dirname(dir);
  }
  return null;
}
