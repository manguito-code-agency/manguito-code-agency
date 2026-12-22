import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync } from "node:fs";
import { join } from "node:path";
import { commitIn, isThere, withLaneWorld } from "../helpers/git-repo.mjs";
import { gitIn, putFile } from "../helpers/git-world.mjs";
import { unprivilegedPosixOnly } from "../helpers/platform.mjs";

const commitFile = (lane, rel, text = "x\n") => {
  lane.put(rel, text);
  commitIn(lane);
};

const amend = (lane, rel, text) => {
  lane.put(rel, text);
  lane.git("add", "-A");
  lane.git("commit", "-q", "--amend", "--no-edit");
};

const detached = (lane) => {
  lane.git("checkout", "-q", "--detach");
  commitFile(lane, "d.txt");
};

const sideBranch = (lane) => {
  lane.git("switch", "-q", "-c", "side");
  commitFile(lane, "d.txt");
  lane.git("switch", "-q", "main");
};

const land = (world) => assert.equal(world.land().code, 0);

const shelved = (lane, keep) => {
  commitFile(lane, "d.txt");
  lane.git(keep, "approach-a");
};

const withdrawn = (lane, keep) => {
  shelved(lane, keep);
  lane.git("revert", "--no-edit", "HEAD");
};

for (const [label, change] of [
  [
    "a commit left on a detached HEAD",
    (lane) => {
      detached(lane);
      lane.git("switch", "-q", "main");
    },
  ],
  [
    "a commit held only by a tag",
    (lane) => {
      detached(lane);
      lane.git("tag", "keep");
      lane.git("switch", "-q", "main");
    },
  ],
  [
    "a side branch hidden by a made-up remote ref",
    (lane) => {
      sideBranch(lane);
      lane.git("update-ref", "refs/remotes/origin/x", "side");
    },
  ],
  [
    "a commit left behind after landing something else",
    (lane, world) => {
      detached(lane);
      lane.git("switch", "-q", "main");
      lane.put("kept.txt", "x\n");
      land(world);
    },
  ],
  [
    "an amend that never landed, left on a detached HEAD",
    (lane) => {
      detached(lane);
      amend(lane, "d.txt", "y\n");
      lane.git("switch", "-q", "main");
    },
  ],
  ["a tag on work that was reverted", (lane) => withdrawn(lane, "tag")],
  [
    "a branch on work that was reverted before other work landed",
    (lane, world) => {
      withdrawn(lane, "branch");
      commitFile(lane, "b.txt");
      land(world);
    },
  ],
  [
    "a branch on work taken out of the tree before other work landed",
    (lane, world) => {
      shelved(lane, "branch");
      lane.git("rm", "-q", "d.txt");
      lane.put("b.txt", "b\n");
      land(world);
    },
  ],
  [
    "a side branch merged without its changes",
    (lane, world) => {
      sideBranch(lane);
      commitFile(lane, "m.txt");
      lane.git("merge", "-q", "-s", "ours", "-m", "merge", "side");
      land(world);
    },
  ],
]) {
  test(
    `drop keeps ${label}`,
    withLaneWorld((world) => {
      const lane = world.open();
      change(lane, world);
      const result = world.drop();
      assert.equal(result.code, 1);
      assert.match(result.err, /commits on another branch/);
      assert.equal(lane.exists(), true);
    }),
  );
}

for (const [label, change] of [
  [
    "amended before landing",
    (lane, world) => {
      commitFile(lane, "a.txt", "first\n");
      amend(lane, "a.txt", "second\n");
      land(world);
    },
  ],
  [
    "landed, then amended and landed again",
    (lane, world) => {
      commitFile(lane, "a.txt", "first\n");
      land(world);
      amend(lane, "a.txt", "second\n");
      land(world);
    },
  ],
  [
    "made only partly from landed work",
    (lane, world) => {
      lane.put("a.txt", "a\n");
      lane.put("b.txt", "b\n");
      land(world);
      lane.git("add", "a.txt");
      lane.git("commit", "-q", "-m", "feat: a");
    },
  ],
  [
    "made in steps after landing, on a side branch",
    (lane, world) => {
      lane.put("a.txt", "a\n");
      lane.put("b.txt", "b\n");
      land(world);
      lane.git("switch", "-q", "-c", "side");
      lane.git("add", "a.txt");
      lane.git("commit", "-q", "-m", "feat: a");
      commitIn(lane, "feat: b");
    },
  ],
]) {
  test(
    `drop needs no --force for commits ${label}`,
    withLaneWorld((world) => {
      const lane = world.open();
      change(lane, world);
      const result = world.drop();
      assert.equal(result.code, 0, result.err);
    }),
  );
}

test(
  "tags and branches main already has do not hold a lane back",
  withLaneWorld((world) => {
    world.git("switch", "-q", "-c", "other");
    world.commit("o.txt", "o\n", "chore: o");
    world.git("tag", "-a", "-m", "v", "v1");
    world.git("tag", "blob", gitIn(world.repo, "rev-parse", "HEAD:o.txt"));
    world.git("switch", "-q", "main");
    const lane = world.open();
    lane.git("switch", "-q", "--detach", "v1");
    lane.git("switch", "-q", "main");
    const result = world.drop();
    assert.equal(result.code, 0, result.err);
  }),
);

const buildOutput = (lane) => {
  lane.put("dist/a.js", "a\n");
  lane.put("coverage/i.html", "i\n");
};

const ignoreOutput = (world) =>
  world.put(".gitignore", "node_modules/\n.env*\ndist/\ncoverage/\n");

test(
  "ignored build output is named with its own flag, which drops only that",
  withLaneWorld((world) => {
    ignoreOutput(world);
    const lane = world.open();
    buildOutput(lane);
    assert.match(
      world.drop().err,
      /git-ignored files:[\s\S]*dist\/a\.js[\s\S]*--discard-ignored/,
    );
    lane.put("new.txt", "x\n");
    const refused = world.drop("one", "--discard-ignored");
    assert.equal(refused.code, 1);
    assert.match(refused.err, /new\.txt/);
    assert.doesNotMatch(refused.err, /ignored/);
    lane.remove("new.txt");
    assert.equal(world.drop("one", "--discard-ignored").code, 0);
    assert.equal(isThere(lane.dir), false);
  }),
);

test(
  "ignored files identical to main's copy are dropped silently",
  withLaneWorld((world) => {
    ignoreOutput(world);
    world.put("dist/a.js", "a\n");
    world.put("coverage/i.html", "i\n");
    const lane = world.open();
    buildOutput(lane);
    const result = world.drop();
    assert.equal(result.code, 0, result.err);
  }),
);

for (const flags of [[], ["--force"]]) {
  test(
    `drop ${flags.join(" ")} removes a lane holding a read-only folder`,
    unprivilegedPosixOnly("folder modes"),
    withLaneWorld((world) => {
      const lane = world.open();
      lane.put("ro/deep/x.txt", "x\n");
      land(world);
      chmodSync(join(lane.dir, "ro/deep"), 0o555);
      chmodSync(join(lane.dir, "ro"), 0o555);
      const result = world.drop("one", ...flags);
      assert.equal(result.code, 0, result.err);
      assert.equal(isThere(lane.dir), false);
    }),
  );
}

test(
  "drop keeps a lane with a linked worktree, whose commits it cannot check",
  withLaneWorld((world) => {
    const lane = world.open();
    const linked = join(world.lanes, "linked");
    lane.git("worktree", "add", "-q", "--detach", linked);
    putFile(linked, "n.txt", "n\n");
    commitIn({ git: (...args) => gitIn(linked, ...args) }, "feat: n");
    const refused = world.drop();
    assert.equal(refused.code, 1);
    assert.match(refused.err, /linked worktrees/);
    assert.equal(world.drop("one", "--force").code, 0);
  }),
);

for (const [label, rel, mode] of [
  ["an untracked folder with no permissions", "src/new", 0o000],
  ["an untracked folder that cannot be listed", "src/new", 0o300],
  ["an ignored folder with no permissions", ".env-local", 0o000],
]) {
  test(
    `land, list and drop do not skip ${label}`,
    unprivilegedPosixOnly("folder modes"),
    withLaneWorld((world) => {
      const lane = world.open();
      lane.put(`${rel}/x.txt`, "work\n");
      lane.put("ok.txt", "x\n");
      chmodSync(join(lane.dir, rel), mode);
      for (const result of [world.land(), world.drop()]) {
        assert.equal(result.code, 1);
        assert.match(result.err, /cannot be read/);
      }
      assert.match(world.lane(["list"]).out, /changed=unreadable/);
      assert.equal(isThere(world.repo, "ok.txt"), false);
      assert.equal(lane.exists(), true);
      assert.equal(world.drop("one", "--force").code, 0);
    }),
  );
}
