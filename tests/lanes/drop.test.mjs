import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { diffComments } from "../../payload/core/lib/hooks/diff.mjs";
import { isThere, withLaneWorld } from "../helpers/git-repo.mjs";
import { putFile } from "../helpers/git-world.mjs";
import { posixOnly } from "../helpers/platform.mjs";
import { makeTempDir } from "../helpers/temp-dir.mjs";

for (const [label, change, shown] of [
  ["a tracked edit", (lane) => lane.put("src/app.txt", "x\n"), /src\/app/],
  ["an untracked file", (lane) => lane.put("new.txt", "x\n"), /new\.txt/],
  [
    "a commit",
    (lane) => {
      lane.put("new.txt", "x\n");
      lane.git("add", "-A");
      lane.git("commit", "-q", "-m", "feat: x");
    },
    /new\.txt/,
  ],
  [
    "a stash",
    (lane) => {
      lane.put("src/app.txt", "x\n");
      lane.git("stash", "push", "-q");
    },
    /a stash/,
  ],
  [
    "a commit on another branch",
    (lane) => {
      lane.git("switch", "-q", "-c", "side");
      lane.put("new.txt", "x\n");
      lane.git("add", "-A");
      lane.git("commit", "-q", "-m", "feat: x");
      lane.git("switch", "-q", "main");
    },
    /another branch/,
  ],
]) {
  test(
    `drop refuses ${label} without --force`,
    withLaneWorld((world) => {
      const lane = world.open();
      change(lane);
      const refused = world.drop();
      assert.equal(refused.code, 1);
      assert.match(refused.err, /not landed|land them first/);
      assert.match(refused.err, shown);
      assert.equal(lane.exists(), true);
      assert.equal(world.drop("one", "--force").code, 0);
      assert.equal(lane.exists(), false);
    }),
  );
}

test(
  "drop removes a clean or landed lane and its record",
  withLaneWorld((world) => {
    const lane = world.open();
    lane.put("new.txt", "x\n");
    lane.put("node_modules/dep/index.js", "ignored\n");
    world.land();
    const result = world.drop();
    assert.equal(result.code, 0, result.err);
    assert.equal(result.out, `dropped ${lane.dir}\n`);
    assert.deepEqual(readdirSync(dirname(lane.dir)), []);
    assert.equal(isThere(world.repo, "new.txt"), true);
  }),
);

test(
  "drop needs --force when the lane cannot be checked",
  withLaneWorld((world) => {
    const lane = world.open();
    lane.remove(".git/HEAD");
    assert.match(world.drop().err, /cannot check/);
    assert.equal(world.drop("one", "--force").code, 0);
  }),
);

test(
  "a folder lane open did not create is never removed",
  withLaneWorld((world) => {
    const lane = world.open();
    const stranger = join(dirname(lane.dir), "alpha-two");
    putFile(stranger, "keep.txt", "keep\n");
    const result = world.drop("two", "--force");
    assert.equal(result.code, 1);
    assert.match(result.err, /no record of creating it/);
    assert.equal(isThere(stranger, "keep.txt"), true);
  }),
);

test(
  "a lane swapped for a link is refused and its target kept",
  posixOnly("symlinks"),
  withLaneWorld((world) => {
    const lane = world.open();
    const target = makeTempDir("mca-target-");
    putFile(target, "keep.txt", "keep\n");
    rmSync(lane.dir, { recursive: true });
    symlinkSync(target, lane.dir);
    for (const result of [world.drop("one", "--force"), world.land()]) {
      assert.equal(result.code, 1);
      assert.match(result.err, /refusing/);
    }
    assert.equal(isThere(target, "keep.txt"), true);
  }),
);

test(
  "a repo and lane name that share a folder are told apart",
  withLaneWorld((world) => {
    const lane = world.open("b-c");
    renameSync(world.repo, join(world.workspace, "alpha-b"));
    const result = world.lane(["drop", "alpha-b", "c", "--force"]);
    assert.equal(result.code, 1);
    assert.equal(lane.exists(), true);
    assert.equal(basename(lane.dir), "alpha-b-c");
  }),
);

test(
  "a symlink inside a lane is removed without its target",
  posixOnly("symlinks"),
  withLaneWorld((world) => {
    const lane = world.open();
    const target = makeTempDir("mca-target-");
    putFile(target, "keep.txt", "keep\n");
    symlinkSync(target, join(lane.dir, "out"));
    assert.equal(world.drop("one", "--force").code, 0);
    assert.equal(isThere(target, "keep.txt"), true);
  }),
);

test(
  "an unfinished lane cannot land and drops without --force",
  withLaneWorld((world) => {
    const lane = world.open();
    const record = `${lane.dir}~lane.json`;
    putFile(
      dirname(record),
      basename(record),
      JSON.stringify({ repo: "alpha", lane: "one", ready: false }),
    );
    lane.put("new.txt", "x\n");
    assert.match(world.land().err, /did not finish opening/);
    const gated = diffComments({ repo: lane.dir, cwd: world.workspace });
    assert.equal(gated.code, 2);
    assert.match(gated.out, /is a lane, but its record cannot be used/);
    assert.match(world.lane(["list"]).out, /changed=unfinished/);
    assert.equal(world.drop().code, 0);
  }),
);
