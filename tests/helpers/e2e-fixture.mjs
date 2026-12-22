import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  lstatSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { clonePackage, keptSkip, repoRoot } from "./mca-fixture.mjs";
import { makeSandbox } from "./installer-fixture.mjs";
import { jsonText, slashPath } from "./platform.mjs";

export const templatesDir = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "fixtures",
);

const WORKSPACE_ROOT_REPO = new Set(["inside-repo"]);
const mcaBin = join(repoRoot, "bin", "mca.mjs");
const noNetwork = new URL("./no-network.mjs", import.meta.url).href;
export const quiet = ["init", "--yes", "--no-third-party"];

function git(cwd, args) {
  const result = spawnSync("git", ["-c", "init.defaultBranch=main", ...args], {
    cwd,
    encoding: "utf8",
    env: { PATH: process.env.PATH, HOME: dirname(cwd) },
  });
  if (result.status !== 0) throw new Error(`git ${args[0]}: ${result.stderr}`);
}

function listChildren(dir) {
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
    .map((entry) => entry.name);
}

export function makeE2eWorld(template, { workspace = "ws" } = {}) {
  const box = makeSandbox("mca-e2e-");
  const home = box.mkdir("home");
  const engine = box.path("engine");
  const hooksDir = box.path("queue");
  const emptyPath = box.mkdir("empty-path");
  const templateDir = join(templatesDir, template);
  const ws = box.path(workspace);
  cpSync(templateDir, ws, { recursive: true });
  if (WORKSPACE_ROOT_REPO.has(template)) git(ws, ["init", "-q"]);
  else
    for (const child of listChildren(ws)) git(join(ws, child), ["init", "-q"]);
  const env = {
    PATH: emptyPath,
    HOME: home,
    MCA_ENGINE_HOME: engine,
    MCA_HOOKS_DIR: hooksDir,
  };
  const world = {
    box,
    home,
    engine,
    ws,
    env,
    children: () => listChildren(ws).map((name) => join(ws, name)),
    mca(argv, { cwd = ws, bin = mcaBin, nodeArgs = [], extraEnv = {} } = {}) {
      const args = ["--import", noNetwork, ...nodeArgs, bin, ...argv];
      const result = spawnSync(process.execPath, args, {
        cwd,
        env: { ...env, ...extraEnv },
        encoding: "utf8",
      });
      return {
        code: result.status,
        out: result.stdout,
        err: result.stderr,
      };
    },
    kit(args, { cwd = ws } = {}) {
      const bin = join(cwd, ".agents", "core", "bin", "mca.mjs");
      const result = spawnSync(process.execPath, [bin, ...args], {
        cwd,
        env,
        encoding: "utf8",
      });
      return { code: result.status, out: result.stdout, err: result.stderr };
    },
    addWorkspace(name, template = "empty-workspace") {
      const dir = box.path(name);
      cpSync(join(templatesDir, template), dir, { recursive: true });
      for (const child of listChildren(dir))
        git(join(dir, child), ["init", "-q"]);
      return dir;
    },
    clonePackage: (options) => clonePackage(box, options),
    readJson: (path) => JSON.parse(readFileSync(path, "utf8")),
    versionId() {
      try {
        return basename(readlinkSync(join(engine, "current")));
      } catch {
        return null;
      }
    },
    normalize() {
      const id = world.versionId();
      return [
        [jsonText(box.root), "<TMP>"],
        [box.root, "<TMP>"],
        [slashPath(box.root), "<TMP>"],
        [/\d{8}T\d{6}Z/g, "<STAMP>"],
        [/"signature": "[0-9a-f]{64}"/g, '"signature": "<SIGNATURE>"'],
        [/"keyId": "[0-9a-f]{16}"/g, '"keyId": "<KEY>"'],
        ...(id ? [[id, "<VERSION>"]] : []),
      ];
    },
    snapshotWorkspace: (options) =>
      snapshot(ws, { normalize: world.normalize(), ...options }),
    snapshotEngine: () =>
      snapshot(engine, {
        normalize: world.normalize(),
        skip: (rel) => rel === "lock.key",
      }),
    cleanup: () => box.cleanup(),
  };
  return world;
}

export function snapshot(root, { skip = () => false, normalize = [] } = {}) {
  const base = realpathSync.native(root);
  const rewrite = (text) =>
    normalize.reduce(
      (acc, [pattern, token]) => acc.replaceAll(pattern, token),
      text,
    );
  const found = new Map();
  const visit = (dir, rel) => {
    for (const entry of readdirSync(dir).sort()) {
      const childRel = rewrite(rel === "" ? entry : `${rel}/${entry}`);
      const sourceRel = rel === "" ? entry : `${rel}/${entry}`;
      if (skip(sourceRel)) continue;
      const abs = join(dir, entry);
      const stat = lstatSync(abs);
      if (stat.isSymbolicLink())
        found.set(childRel, `link:${rewrite(readlinkSync(abs))}`);
      else if (stat.isDirectory()) {
        found.set(childRel, "dir");
        visit(abs, sourceRel);
      } else {
        const text = rewrite(readFileSync(abs, "utf8"));
        found.set(
          childRel,
          `file:${createHash("sha256").update(text).digest("hex")}`,
        );
      }
    }
  };
  visit(base, "");
  return found;
}

export const skipGit = (rel) => rel.split("/").includes(".git");

export function childSnapshots(world) {
  return world.children().map((dir) => snapshot(dir));
}

export function withoutKept(map) {
  const kept = new Map([...map].filter(([rel]) => !keptSkip(rel)));
  kept.delete(".agents");
  return kept;
}
