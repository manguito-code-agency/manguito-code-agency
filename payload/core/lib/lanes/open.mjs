import {
  constants,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readlinkSync,
  statSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { canonicalPath } from "../canonical-path.mjs";
import { removeTree } from "../fs-retry.mjs";
import { parseJsonObject } from "../json-object.mjs";
import { readRegularFile } from "../hooks/regular-file.mjs";
import { resolveInWorkspace } from "../safe-path.mjs";
import { spawnCommandSync } from "../spawn-command.mjs";
import { checkLane } from "./check.mjs";
import {
  applyPatch,
  commitAll,
  createGit,
  gitEnv,
  nulList,
  WRITE_LIMIT_MS,
} from "./git.mjs";
import {
  checkName,
  laneDir,
  LaneError,
  lanesRoot,
  listMetas,
  mainRepo,
  removeMeta,
  writeMeta,
} from "./paths.mjs";
import { writeIgnored } from "./record.mjs";
import { withLane } from "./unlanded.mjs";
import { copyGitInfo, lineSettings } from "./view.mjs";

const LOCKFILES = [
  ["pnpm-lock.yaml", "pnpm"],
  ["package-lock.json", "npm"],
  ["npm-shrinkwrap.json", "npm"],
  ["yarn.lock", "yarn"],
  ["bun.lock", "bun"],
  ["bun.lockb", "bun"],
];
const INSTALL_ARGS = {
  pnpm: ["install", "--frozen-lockfile", "--prefer-offline"],
  npm: ["ci"],
  yarn: ["install", "--frozen-lockfile"],
  "yarn-berry": ["install", "--immutable"],
  bun: ["install", "--frozen-lockfile"],
};
const BERRY = /^yarn@(?!1\.)\d/;
const REMOTE_PATH = /:|^[\\/]/;
const SNAPSHOT_ARGS = [
  "--binary",
  "--full-index",
  "--no-color",
  "--no-ext-diff",
  "--no-textconv",
  "--no-renames",
  "--no-relative",
  "--unified=3",
  "--src-prefix=a/",
  "--dst-prefix=b/",
  "--submodule=short",
  "--ignore-submodules=all",
];
const DEAD_PUSH_URL = "/dev/null/lanes-never-push";

function isYarnBerry(dir) {
  if (existsSync(join(dir, ".yarnrc.yml"))) return true;
  const manifest = join(dir, "package.json");
  if (lstatSync(manifest, { throwIfNoEntry: false })?.isFile() !== true) {
    return false;
  }
  const parsed = parseJsonObject(readRegularFile(manifest, 1024 * 1024) ?? "");
  return parsed.ok && BERRY.test(String(parsed.value.packageManager));
}

export function installPlan(dir) {
  const found = LOCKFILES.find(([file]) => existsSync(join(dir, file)));
  if (found === undefined) return null;
  const [, program] = found;
  const key = program === "yarn" && isYarnBerry(dir) ? "yarn-berry" : program;
  return { program, args: INSTALL_ARGS[key] };
}

function readMain(main) {
  const sha = main.attempt("rev-parse", "--verify", "-q", "HEAD^{commit}");
  if (sha === null) throw new LaneError("the repository has no commit yet");
  if (main.run("ls-files", "-u") !== "") {
    throw new LaneError(
      "the repository has unresolved merge conflicts; resolve them first",
    );
  }
  return {
    sha,
    branch: main.attempt("symbolic-ref", "-q", "--short", "HEAD"),
    origin: main.attempt("remote", "get-url", "origin"),
    originHead: main.attempt("symbolic-ref", "-q", "refs/remotes/origin/HEAD"),
  };
}

function cloneInto(at, { main, root, mainDir, dir, state }) {
  at(root).run(
    "clone",
    "-q",
    "--no-hardlinks",
    "--no-checkout",
    "--origin=origin",
    "--template=",
    "--",
    mainDir,
    dir,
  );
  const lane = at(dir, [
    `--git-dir=${join(dir, ".git")}`,
    `--work-tree=${dir}`,
  ]);
  for (const [key, value] of lineSettings(main)) {
    lane.run("config", `core.${key}`, value);
  }
  if (state.branch === null) {
    lane.run("checkout", "-q", "--detach", state.sha);
  } else {
    lane.run("checkout", "-q", "-B", state.branch, state.sha);
  }
  lane.run("remote", "remove", "origin");
  lane.run(
    "fetch",
    "-q",
    "--no-tags",
    mainDir,
    "+refs/remotes/origin/*:refs/remotes/origin/*",
  );
  if (state.origin !== null) addOrigin(lane, mainDir, state);
  return lane;
}

function addOrigin(lane, mainDir, { origin, originHead, branch }) {
  const url = REMOTE_PATH.test(origin) ? origin : resolve(mainDir, origin);
  lane.run("remote", "add", "origin", url);
  lane.run("remote", "set-url", "--push", "origin", DEAD_PUSH_URL);
  if (originHead !== null) {
    lane.run("symbolic-ref", "refs/remotes/origin/HEAD", originHead);
  }
  if (branch === null) return;
  lane.attempt("branch", "-q", `--set-upstream-to=origin/${branch}`, branch);
}

function copyEntry(from, to, rel) {
  const source = join(from, rel);
  const stat = lstatSync(source, { throwIfNoEntry: false });
  if (stat === undefined || stat.isDirectory()) return false;
  const target = resolveInWorkspace(to, rel, { leaf: "self" });
  mkdirSync(dirname(target), { recursive: true });
  if (stat.isSymbolicLink()) symlinkSync(readlinkSync(source), target);
  else if (stat.isFile()) copyFileSync(source, target, constants.COPYFILE_EXCL);
  else return false;
  return true;
}

function applyUncommitted(main, lane) {
  const folder = mkdtempSync(join(tmpdir(), "mca-lane-open-"));
  const file = join(folder, "uncommitted.patch");
  try {
    main.run("diff", ...SNAPSHOT_ARGS, `--output=${file}`, "HEAD", "--");
    if (statSync(file).size > 0) applyPatch(lane, file);
  } finally {
    removeTree(folder);
  }
}

function snapshot({ main, mainDir, lane, dir, repo, note }) {
  copyGitInfo(main, mainDir, join(dir, ".git", "info"));
  applyUncommitted(main, lane);
  const others = main.run("ls-files", "-z", "--others", "--exclude-standard");
  for (const rel of nulList(others)) {
    if (!copyEntry(mainDir, dir, rel)) {
      note(`not copied (a folder or special file): ${rel}`);
    }
  }
  commitAll(lane, `lane-base: snapshot of ${repo} working tree`);
}

function copyEnvFiles(mainDir, dir) {
  const names = readdirSync(mainDir).filter((name) => name.startsWith(".env"));
  for (const name of names) {
    const source = join(mainDir, name);
    const target = join(dir, name);
    if (lstatSync(target, { throwIfNoEntry: false }) !== undefined) continue;
    if (statSync(source, { throwIfNoEntry: false })?.isFile() !== true) {
      continue;
    }
    copyFileSync(source, target, constants.COPYFILE_EXCL);
  }
}

function install(dir, { env, spawn, note }) {
  const plan = installPlan(dir);
  if (plan === null) return null;
  note(`installing: ${plan.program} ${plan.args.join(" ")}`);
  let detail;
  try {
    const run = spawn(plan.program, plan.args, {
      cwd: dir,
      env: gitEnv(env),
      stdio: ["ignore", 2, 2],
    });
    if (run.status === 0) return null;
    detail = run.error?.message ?? `exit ${run.status ?? run.signal}`;
  } catch (error) {
    detail = error.message;
  }
  return `${plan.program} install failed (${detail})`;
}

function occupied(root, dir) {
  const owner = listMetas(root).find(
    (meta) => laneDir(root, meta.repo, meta.lane) === dir,
  );
  if (owner === undefined) {
    return `${dir} already exists; drop that lane first, or delete the folder yourself if lane list does not show it`;
  }
  return `${dir} already exists for lane ${owner.lane} of ${owner.repo}; drop that lane first, or pick another lane name`;
}

function claim(root, dir) {
  try {
    mkdirSync(dir, { mode: 0o700 });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    throw new LaneError(occupied(root, dir));
  }
}

export function openLane(
  { workspace, repo, lane: name, noInstall = false },
  { env, note, spawn = spawnCommandSync },
) {
  checkName(name, "lane");
  const mainDir = mainRepo(workspace, repo);
  const root = lanesRoot(workspace, env, { create: true });
  const at = createGit({ env, timeoutMs: WRITE_LIMIT_MS });
  const main = at(mainDir);
  const state = readMain(main);
  const dir = laneDir(root, repo, name);
  claim(root, dir);
  let meta = {
    repo,
    lane: name,
    workspace: canonicalPath(workspace),
    mainHead: state.sha,
    openedAt: new Date().toISOString(),
    ready: false,
  };
  let lane;
  try {
    writeMeta(root, meta);
    lane = cloneInto(at, { main, root, mainDir, dir, state });
    snapshot({ main, mainDir, lane, dir, repo, note });
    copyEnvFiles(mainDir, dir);
  } catch (error) {
    removeTree(dir);
    removeMeta(root, repo, name);
    throw error;
  }
  const failed = noInstall ? null : install(dir, { env, spawn, note });
  if (!noInstall) {
    checkLane(dir);
    if (lane.run("status", "--porcelain") !== "") {
      commitAll(lane, "lane-base: after install");
    }
  }
  meta = { ...meta, ready: true, base: lane.run("rev-parse", "HEAD").trim() };
  withLane({ workspace, at, root, dir, meta }, ({ view }) => {
    meta = { ...meta, tree: view.snapshot(state.sha) };
    view.keep();
    writeIgnored(root, meta, view.ignored());
  });
  writeMeta(root, meta);
  if (failed !== null) {
    throw new LaneError(
      `${failed}. The lane is kept at ${dir}; fix it there, or run: lane drop ${repo} ${name}`,
    );
  }
  return { dir };
}
