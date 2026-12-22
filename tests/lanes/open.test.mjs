import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, readlinkSync, symlinkSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { lanesRoot } from "../../payload/core/lib/lanes/paths.mjs";
import { installPlan } from "../../payload/core/lib/lanes/open.mjs";
import {
  addConfig,
  isThere,
  makeLaneWorld,
  readIn,
  withLaneWorld,
} from "../helpers/git-repo.mjs";
import { gitIn, putFile } from "../helpers/git-world.mjs";
import { posixOnly } from "../helpers/platform.mjs";
import { makeTempDir } from "../helpers/temp-dir.mjs";

test(
  "open copies branch, HEAD, origin refs, uncommitted and untracked work",
  withLaneWorld((world) => {
    world.task("feat/x");
    world.put("src/app.txt", "one\nstaged\nthree\n");
    world.git("add", "src/app.txt");
    world.put("src/app.txt", "one\nstaged\nthen unstaged\n");
    world.put("-dash it's (odd).txt", "odd\n");
    world.put("node_modules/dep/index.js", "skip\n");
    world.put(".env.local", "KEY=value\n");
    const before = world.status();
    const lane = world.open();
    assert.equal(lane.git("symbolic-ref", "--short", "HEAD"), "feat/x");
    assert.equal(
      lane.git("rev-parse", "lane-base~1"),
      world.git("rev-parse", "HEAD"),
    );
    assert.equal(
      lane.git("rev-parse", "origin/main"),
      world.git("rev-parse", "origin/main"),
    );
    assert.equal(lane.git("remote", "get-url", "origin"), world.remote);
    assert.equal(lane.read("src/app.txt"), "one\nstaged\nthen unstaged\n");
    assert.equal(lane.read("-dash it's (odd).txt"), "odd\n");
    assert.equal(lane.read(".env.local"), "KEY=value\n");
    assert.equal(isThere(lane.dir, "node_modules"), false);
    assert.equal(lane.git("status", "--porcelain"), "");
    assert.equal(world.status(), before);
    assert.equal(dirname(dirname(lane.dir)), world.lanes);
    assert.equal(basename(lane.dir), "alpha-one");
  }),
);

test(
  "open keeps a detached HEAD detached",
  withLaneWorld((world) => {
    world.git("switch", "-q", "--detach");
    const lane = world.open();
    assert.equal(lane.git("rev-parse", "--abbrev-ref", "HEAD"), "HEAD");
  }),
);

test(
  "open drops the clone's origin when main has none",
  withLaneWorld((world) => {
    world.git("remote", "remove", "origin");
    assert.equal(world.open().git("remote"), "");
  }),
);

test(
  "open copies untracked symlinks and honours info/exclude",
  posixOnly("symlinks"),
  withLaneWorld((world) => {
    symlinkSync("src/app.txt", join(world.repo, "alias"));
    putFile(world.repo, ".git/info/exclude", "secret.txt\n.env*\n");
    world.put("secret.txt", "no\n");
    const lane = world.open();
    assert.equal(readlinkSync(join(lane.dir, "alias")), "src/app.txt");
    assert.equal(isThere(lane.dir, "secret.txt"), false);
    assert.equal(lane.git("status", "--porcelain"), "");
  }),
);

test(
  "GIT variables in the environment never steer a lane",
  withLaneWorld((world) => {
    const decoy = makeTempDir("mca-decoy-");
    const head = world.git("rev-parse", "HEAD");
    const env = {
      GIT_DIR: join(decoy, "dir"),
      GIT_WORK_TREE: decoy,
      GIT_INDEX_FILE: join(decoy, "index"),
      GIT_OBJECT_DIRECTORY: join(decoy, "objects"),
      GIT_COMMON_DIR: decoy,
    };
    const lane = world.open("one", { env });
    lane.put("src/new.txt", "new\n");
    assert.equal(world.lane(["land", world.name, "one"], { env }).code, 0);
    assert.equal(world.git("rev-parse", "HEAD"), head);
    assert.equal(world.status(), "?? src/new.txt");
    assert.equal(isThere(decoy, "index"), false);
  }),
);

test(
  "main hooks never run in a lane",
  posixOnly("shell hooks"),
  withLaneWorld((world) => {
    const hooks = makeTempDir("mca-hooks-test-");
    const marker = join(hooks, "ran");
    for (const name of ["post-checkout", "pre-commit"]) {
      putFile(hooks, name, `#!/bin/sh\ntouch '${marker}'\n`);
      chmodSync(join(hooks, name), 0o755);
    }
    world.git("config", "core.hooksPath", hooks);
    world.put("src/new.txt", "new\n");
    world.open();
    assert.equal(isThere(marker), false);
  }),
);

for (const [label, argv] of [
  ["an empty lane name", ["open", "alpha", ""]],
  ["a leading dot", ["open", "alpha", ".x"]],
  ["a slash", ["open", "alpha", "a/b"]],
  ["a parent step", ["open", "alpha", ".."]],
  ["a space", ["open", "alpha", "a b"]],
  ["a repo path", ["open", "../alpha", "one"]],
  ["a missing repo", ["open", "beta", "one"]],
]) {
  test(
    `open refuses ${label}`,
    withLaneWorld((world) => {
      const result = world.lane(argv);
      assert.equal(result.code, 1);
      assert.equal(result.out, "");
      assert.match(result.err, /^lane: /);
    }),
  );
}

test(
  "a second open of the same lane is refused",
  withLaneWorld((world) => {
    const lane = world.open();
    lane.put("keep.txt", "kept\n");
    const again = world.lane(["open", world.name, "one"]);
    assert.equal(again.code, 1);
    assert.match(again.err, /already exists/);
    assert.equal(lane.read("keep.txt"), "kept\n");
  }),
);

test(
  "a planted link where the lane would go is refused and left alone",
  posixOnly("symlinks"),
  withLaneWorld((world) => {
    const target = makeTempDir("mca-target-");
    const root = lanesRoot(world.workspace, world.env, { create: true });
    symlinkSync(target, join(root, "alpha-one"));
    const result = world.lane(["open", world.name, "one"]);
    assert.equal(result.code, 1);
    assert.equal(isThere(target, ".git"), false);
    assert.equal(world.drop("one", "--force").code, 1);
    assert.equal(isThere(root, "alpha-one"), true);
  }),
);

test(
  "a failed open leaves nothing behind",
  withLaneWorld((world) => {
    putFile(world.repo, ".git/refs/remotes/origin/broken", "junk\n");
    world.put("src/app.txt", "changed\n");
    world.git("config", "diff.orderFile", "/does/not/exist");
    const result = world.lane(["open", world.name, "one"]);
    assert.equal(result.code, 1);
    assert.equal(world.lane(["list"]).out, "no lanes\n");
  }),
);

test(
  "a repository without commits or with conflicts is refused",
  withLaneWorld((world) => {
    world.task("side");
    world.commit("src/app.txt", "side\n", "feat: side");
    world.git("switch", "-q", "main");
    world.commit("src/app.txt", "main\n", "feat: main");
    assert.throws(() => world.git("merge", "-q", "side"));
    const result = world.lane(["open", world.name, "one"]);
    assert.equal(result.code, 1);
    assert.match(result.err, /merge conflicts/);
  }),
);

for (const [files, program, args] of [
  [
    ["pnpm-lock.yaml"],
    "pnpm",
    ["install", "--frozen-lockfile", "--prefer-offline"],
  ],
  [["package-lock.json"], "npm", ["ci"]],
  [["npm-shrinkwrap.json"], "npm", ["ci"]],
  [["yarn.lock"], "yarn", ["install", "--frozen-lockfile"]],
  [["yarn.lock", ".yarnrc.yml"], "yarn", ["install", "--immutable"]],
  [["bun.lock"], "bun", ["install", "--frozen-lockfile"]],
  [["bun.lockb"], "bun", ["install", "--frozen-lockfile"]],
]) {
  test(`${files.join(" + ")} installs with ${program} ${args.join(" ")}`, () => {
    const dir = makeTempDir("mca-lock-");
    for (const file of files) putFile(dir, file, "");
    assert.deepEqual(installPlan(dir), { program, args });
  });
}

test("yarn berry is read from packageManager, and no lockfile installs nothing", () => {
  const dir = makeTempDir("mca-lock-");
  assert.equal(installPlan(dir), null);
  putFile(dir, "yarn.lock", "");
  putFile(dir, "package.json", '{"packageManager":"yarn@4.1.0"}');
  assert.deepEqual(installPlan(dir).args, ["install", "--immutable"]);
});

test(
  "open runs the install in the lane, and its output never lands",
  withLaneWorld((world) => {
    world.put("pnpm-lock.yaml", "");
    const calls = [];
    const spawn = (program, args, options) => {
      calls.push([program, options.cwd]);
      putFile(options.cwd, "generated.txt", "by install\n");
      return { status: 0 };
    };
    const lane = world.open("one", { spawn });
    assert.deepEqual(calls, [["pnpm", lane.dir]]);
    assert.equal(world.land().out, "nothing to land from alpha-one\n");
  }),
);

test(
  "--no-install skips the install",
  withLaneWorld((world) => {
    world.put("pnpm-lock.yaml", "");
    assert.equal(
      world.lane(["open", world.name, "one", "--no-install"]).code,
      0,
    );
    assert.deepEqual(world.installs, []);
  }),
);

test(
  "a failed install keeps the lane and says how to drop it",
  withLaneWorld((world) => {
    world.put("package-lock.json", "{}");
    const spawn = () => ({ status: 1 });
    const result = world.lane(["open", world.name, "one"], { spawn });
    assert.equal(result.code, 1);
    assert.equal(result.out, "");
    assert.match(result.err, /npm install failed \(exit 1\)/);
    assert.match(result.err, /lane drop alpha one/);
    assert.equal(world.drop().code, 0);
  }),
);

test("the lanes folder must be private, absolute and outside the workspace", () => {
  const world = makeLaneWorld();
  try {
    const inside = { MCA_LANES_DIR: join(world.workspace, "lanes") };
    for (const [env, pattern] of [
      [inside, /inside the workspace/],
      [{ MCA_LANES_DIR: "relative/lanes" }, /absolute/],
    ]) {
      const result = world.lane(["open", world.name, "one"], { env });
      assert.equal(result.code, 1);
      assert.match(result.err, pattern);
    }
    assert.equal(isThere(world.workspace, "lanes"), false);
  } finally {
    world.dispose();
  }
});

test(
  "a linked, shared or foreign lanes folder is refused",
  posixOnly("modes and owners"),
  withLaneWorld((world) => {
    const shared = join(world.lanes, "shared");
    mkdirSync(shared);
    chmodSync(shared, 0o755);
    const linked = join(world.lanes, "linked");
    symlinkSync(makeTempDir("mca-real-"), linked);
    for (const dir of [shared, linked]) {
      const result = world.lane(["open", world.name, "one"], {
        env: { MCA_LANES_DIR: dir },
      });
      assert.equal(result.code, 1);
      assert.match(result.err, /refusing the lanes folder/);
    }
    assert.throws(
      () =>
        lanesRoot(world.workspace, world.env, {
          create: true,
          uid: process.getuid() + 1,
        }),
      /owned by you/,
    );
  }),
);

test(
  "two workspaces never share a lane",
  withLaneWorld((world) => {
    const other = makeLaneWorld();
    try {
      const env = { MCA_LANES_DIR: world.lanes };
      const first = world.open();
      const second = other.open("one", { env });
      assert.notEqual(dirname(first.dir), dirname(second.dir));
      assert.equal(readIn(second.dir, "src/app.txt"), "one\ntwo\nthree\n");
      assert.equal(gitIn(second.dir, "status", "--porcelain"), "");
    } finally {
      other.dispose();
    }
  }),
);

test(
  "open works with a global remote name and template folder set",
  withLaneWorld((world) => {
    const home = makeTempDir("mca-home-");
    const template = join(home, "template");
    putFile(template, "config", "[commit]\n\tverbose = true\n");
    putFile(
      home,
      ".gitconfig",
      `[clone]\n\tdefaultRemoteName = upstream\n[init]\n\ttemplateDir = ${template.replaceAll("\\", "/")}\n`,
    );
    const env = { HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: home };
    const lane = world.open("one", { env });
    assert.equal(lane.git("remote"), "origin");
    assert.match(world.lane(["list"], { env }).out, /changed=0 /);
  }),
);

test(
  "keys that install scripts and gh write leave a lane usable",
  withLaneWorld((world) => {
    world.put("pnpm-lock.yaml", "");
    const spawn = (program, args, options) => {
      addConfig(
        options.cwd,
        '[blame]\n\tignoreRevsFile = .git-blame-ignore-revs\n[remote "origin"]\n\tgh-resolved = base\n',
      );
      return { status: 0 };
    };
    const lane = world.open("one", { spawn });
    assert.match(world.lane(["list"]).out, /changed=0 /);
    assert.equal(world.drop().code, 0);
    assert.equal(lane.exists(), false);
  }),
);

test(
  "a folder name taken by another repo's lane names that lane",
  withLaneWorld((world) => {
    const repo = join(world.workspace, "alpha-x");
    mkdirSync(repo);
    gitIn(repo, "init", "-q", "-b", "main");
    putFile(repo, "a.txt", "a\n");
    gitIn(repo, "add", "-A");
    gitIn(repo, "commit", "-q", "-m", "chore: init");
    world.open("x-one");
    const result = world.lane(["open", "alpha-x", "one"]);
    assert.equal(result.code, 1);
    assert.match(result.err, /already exists for lane x-one of alpha;/);
  }),
);
