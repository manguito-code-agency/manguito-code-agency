import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  readFileSync,
  realpathSync,
  utimesSync,
} from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { repoRoot } from "./mca-fixture.mjs";

export function hasTag(tag) {
  const found = spawnSync("git", ["-C", repoRoot, "rev-parse", "-q", tag]);
  return found.status === 0;
}

export function taggedRelease(box, tag) {
  const archive = box.path(`${tag}.tar`);
  const dir = box.mkdir(`release-${tag}`);
  execFileSync("git", ["-C", repoRoot, "archive", "-o", archive, tag]);
  execFileSync("tar", ["-xf", archive, "-C", dir]);
  return { version: tag.slice(1), dir };
}

export async function lockReader(release, engine) {
  const load = (rel) => import(pathToFileURL(join(release.dir, rel)).href);
  const { loadLock } = await load("src/installer/manifest.mjs");
  const { readLockKey } = await load("payload/core/lib/lock-verify.mjs");
  return (workspace) => {
    const { discarded, lock } = loadLock(realpathSync(workspace), {
      key: readLockKey(engine),
    });
    assert.equal(discarded, false, workspace);
    return lock;
  };
}

export function runRelease(release, argv, { cwd, home, engine }) {
  return spawnSync(
    process.execPath,
    [join(release.dir, "bin", "mca.mjs"), ...argv],
    {
      cwd,
      encoding: "utf8",
      env: {
        PATH: process.env.PATH,
        HOME: home,
        USERPROFILE: home,
        MCA_ENGINE_HOME: engine,
      },
    },
  );
}

export const lockOf = (workspace) =>
  JSON.parse(readFileSync(join(workspace, ".agents", "kit.lock.json"), "utf8"));

export function plantRelease(release, world) {
  const engine = world.box.mkdir(`engine-${release.version}`);
  chmodSync(engine, 0o700);
  const name = `ws-${release.version}`;
  const workspace = world.addWorkspace(name);
  const done = runRelease(release, ["init", "--yes", "--no-third-party"], {
    cwd: workspace,
    home: world.home,
    engine,
  });
  assert.equal(done.status, 0, done.stderr || done.stdout);
  const planted = join(world.engine, "versions", release.version);
  cpSync(join(engine, "versions", release.version), planted, {
    recursive: true,
  });
  const before = new Date(Date.now() - 3_600_000);
  utimesSync(planted, before, before);
}
