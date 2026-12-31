import { test } from "node:test";
import assert from "node:assert/strict";
import {
  chmodSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { readSession } from "../../payload/core/lib/hooks/gates/checklist-session.mjs";
import { diffComments } from "../../payload/core/lib/hooks/diff.mjs";
import {
  addConfig,
  afterGit,
  isThere,
  plantProgram,
  readIn,
  withLaneWorld,
} from "../helpers/git-repo.mjs";
import { posixOnly, unprivilegedPosixOnly } from "../helpers/platform.mjs";

test(
  "land records its files as writes of the chat that ran it",
  withLaneWorld((world) => {
    const lane = world.open();
    lane.put("src/app.txt", "lane\n");
    const env = { CLAUDE_CODE_SESSION_ID: "sess-land" };
    const result = world.lane(["land", world.name, "one"], { env });
    assert.equal(result.code, 0, result.err);
    const { writes } = readSession("sess-land", world.env);
    assert.deepEqual(
      [...writes.keys()],
      [join(realpathSync(world.repo), "src", "app.txt")],
    );
  }),
);

const noLeftovers = (lane) =>
  readdirSync(dirname(lane.dir)).filter((name) => name.startsWith("."));

function assertRefused(world, result, pattern) {
  assert.equal(result.code, 1);
  assert.equal(result.out, "");
  assert.doesNotMatch(result.err, /^landed /m);
  assert.match(result.err, pattern);
}

test(
  "land applies edits, additions, deletions, renames and binary files uncommitted",
  withLaneWorld((world) => {
    world.put("old.txt", "keep this content\n");
    world.put("gone.txt", "bye\n");
    world.git("add", "-A");
    world.git("commit", "-q", "-m", "chore: more");
    const head = world.git("rev-parse", "HEAD");
    const lane = world.open();
    const bytes = Buffer.from([0, 255, 1, 254, 0, 10, 13, 128]);
    lane.put("src/app.txt", "one\nlane\nthree\n");
    lane.write("blob.bin", bytes);
    lane.put("new dir/it's (new).txt", "new\n");
    lane.put("-leading.txt", "dash\n");
    lane.remove("gone.txt");
    renameSync(join(lane.dir, "old.txt"), join(lane.dir, "moved.txt"));
    const result = world.land();
    assert.equal(result.code, 0, result.err);
    assert.match(result.out, /^landed 7 file\(s\) from alpha-one into /);
    assert.match(result.out, /\n {2}src\/app\.txt\n/);
    assert.equal(readIn(world.repo, "src/app.txt"), "one\nlane\nthree\n");
    assert.deepEqual(readFileSync(join(world.repo, "blob.bin")), bytes);
    assert.equal(readIn(world.repo, "moved.txt"), "keep this content\n");
    assert.equal(readIn(world.repo, "-leading.txt"), "dash\n");
    assert.equal(isThere(world.repo, "new dir/it's (new).txt"), true);
    assert.equal(isThere(world.repo, "gone.txt"), false);
    assert.equal(isThere(world.repo, "old.txt"), false);
    assert.equal(world.git("rev-parse", "HEAD"), head);
    assert.equal(world.git("diff", "--cached", "--name-only"), "");
    assert.deepEqual(noLeftovers(lane), []);
  }),
);

test(
  "land keeps the main checkout's staged and unstaged work",
  withLaneWorld((world) => {
    world.put("staged.txt", "staged\n");
    world.git("add", "staged.txt");
    world.put("src/app.txt", "one\ntwo\nunstaged\n");
    world.put("loose.txt", "untracked\n");
    const lane = world.open();
    lane.put("src/app.txt", "lane\ntwo\nunstaged\n");
    assert.equal(world.land().code, 0);
    assert.equal(readIn(world.repo, "src/app.txt"), "lane\ntwo\nunstaged\n");
    assert.equal(world.git("diff", "--cached", "--name-only"), "staged.txt");
    assert.equal(readIn(world.repo, "loose.txt"), "untracked\n");
  }),
);

test(
  "land carries file modes and symlinks",
  posixOnly("modes and symlinks"),
  withLaneWorld((world) => {
    const lane = world.open();
    chmodSync(join(lane.dir, "src/app.txt"), 0o755);
    symlinkSync("src/app.txt", join(lane.dir, "alias"));
    lane.put('say "hi".txt', "hi\n");
    assert.equal(world.land().code, 0);
    assert.equal(readIn(world.repo, 'say "hi".txt'), "hi\n");
    assert.equal(statSync(join(world.repo, "src/app.txt")).mode & 0o100, 0o100);
    assert.equal(readlinkSync(join(world.repo, "alias")), "src/app.txt");
  }),
);

test(
  "landing twice lands once, and a later change lands alone",
  withLaneWorld((world) => {
    const lane = world.open();
    lane.put("a.txt", "a\n");
    assert.match(world.land().out, /^landed 1 file/);
    assert.equal(world.land().out, "nothing to land from alpha-one\n");
    lane.put("b.txt", "b\n");
    assert.equal(world.land().out.split("\n")[1], "  b.txt");
  }),
);

test(
  "a commit made inside the lane still lands",
  withLaneWorld((world) => {
    const lane = world.open();
    lane.put("a.txt", "a\n");
    lane.git("add", "-A");
    lane.git("commit", "-q", "-m", "feat: a");
    assert.match(world.land().out, /^landed 1 file/);
    assert.equal(readIn(world.repo, "a.txt"), "a\n");
    assert.equal(world.drop().code, 0);
  }),
);

test(
  "main HEAD moving gives a note and the patch still applies by content",
  withLaneWorld((world) => {
    const lane = world.open();
    lane.put("a.txt", "a\n");
    world.commit("other.txt", "other\n", "feat: other");
    const result = world.land();
    assert.equal(result.code, 0);
    assert.match(result.err, /HEAD moved since the lane opened/);
  }),
);

test(
  "a second lane on the same lines is refused and main is untouched",
  withLaneWorld((world) => {
    const first = world.open("one");
    const second = world.open("two");
    first.put("src/app.txt", "first\ntwo\nthree\n");
    second.put("src/app.txt", "second\ntwo\nthree\n");
    second.put("extra.txt", "extra\n");
    assert.equal(world.land("one").code, 0);
    const before = world.status();
    assertRefused(world, world.land("two"), /not landed[\s\S]*extra\.txt/);
    assert.equal(readIn(world.repo, "src/app.txt"), "first\ntwo\nthree\n");
    assert.equal(world.status(), before);
    assert.equal(isThere(world.repo, "extra.txt"), false);
    assert.equal(world.drop("two").code, 1);
  }),
);

for (const [label, block] of [
  ["a file where a new folder goes", (world) => world.put("zz", "file\n")],
  [
    "a read-only folder",
    (world) => {
      mkdirSync(join(world.repo, "zz"));
      chmodSync(join(world.repo, "zz"), 0o500);
    },
  ],
]) {
  test(
    `a write that fails halfway (${label}) puts main back`,
    unprivilegedPosixOnly("folder permissions"),
    withLaneWorld((world) => {
      world.put("bb.txt", "bye\n");
      const lane = world.open();
      lane.put("a/deep/new.txt", "new\n");
      lane.put("src/app.txt", "lane\n");
      lane.remove("bb.txt");
      lane.put("zz/new.txt", "new\n");
      block(world);
      try {
        const before = world.status();
        assertRefused(world, world.land(), /not landed/);
        assert.equal(world.status(), before);
        assert.equal(readIn(world.repo, "bb.txt"), "bye\n");
        assert.equal(isThere(world.repo, "a"), false);
        assert.deepEqual(noLeftovers(lane), []);
      } finally {
        if (label.startsWith("a read"))
          chmodSync(join(world.repo, "zz"), 0o700);
      }
    }),
  );
}

for (const [label, globs, code] of [
  ["a deep glob", ["src/**"], 0],
  ["several globs", ["src/*.txt", "docs/**"], 0],
  ["a leading ./", ["./src/**"], 0],
  ["a star that stops at a folder", ["*"], 1],
  ["a glob for another folder", ["docs/**"], 1],
]) {
  test(
    `--touches with ${label} exits ${code}`,
    withLaneWorld((world) => {
      const lane = world.open();
      lane.put("src/app.txt", "lane\n");
      const result = world.land("one", "--touches", ...globs);
      assert.equal(result.code, code, result.err);
      if (code === 1) {
        assertRefused(
          world,
          result,
          /outside the Touches fence[\s\S]*src\/app/,
        );
        assert.equal(world.status(), "");
      }
    }),
  );
}

test(
  "a nested git repository in the lane is refused",
  withLaneWorld((world) => {
    const lane = world.open();
    lane.put("a.txt", "a\n");
    lane.git("clone", "-q", "--no-hardlinks", world.repo, "nested");
    assertRefused(world, world.land(), /nested git repository/);
    assert.equal(world.status(), "");
  }),
);

test(
  "a lane config with keys lane open does not set is refused and nothing it names runs",
  posixOnly("shell commands"),
  withLaneWorld((world) => {
    const lane = world.open();
    const { program, ran } = plantProgram(world.lanes, "exit 1");
    lane.put(".gitattributes", "* filter=x\n");
    addConfig(
      lane.dir,
      `[core]\n\tworktree = ${world.repo}\n\tfsmonitor = ${program}\n[diff]\n\texternal = ${program}\n[filter "x"]\n\tclean = ${program}\n`,
    );
    assertRefused(world, world.land(), /\.git\/config sets core\.worktree/);
    assert.equal(ran(), false);
    assert.equal(world.status(), "");
  }),
);

test(
  "land does not depend on the owner's diff settings",
  withLaneWorld((world) => {
    for (const [key, value] of [
      ["diff.noprefix", "true"],
      ["diff.mnemonicPrefix", "true"],
      ["diff.context", "0"],
      ["apply.whitespace", "error"],
    ]) {
      world.git("config", key, value);
    }
    world.put("src/app.txt", "one\ntwo\nthree\nwip \n");
    const lane = world.open();
    lane.put("src/app.txt", "lane \ntwo\nthree\nwip \n");
    const result = world.land();
    assert.equal(result.code, 0, result.err);
    assert.equal(
      readIn(world.repo, "src/app.txt"),
      "lane \ntwo\nthree\nwip \n",
    );
  }),
);

test(
  "the comment gate reads a lane against lane-base",
  withLaneWorld((world) => {
    const lane = world.open();
    lane.put("src/note.mjs", "// narration\nexport const a = 1;\n");
    const outcome = diffComments({
      repo: lane.dir,
      base: "lane-base",
      cwd: world.workspace,
    });
    assert.equal(outcome.code, 1);
    assert.match(outcome.out, /src\/note\.mjs:1/);
  }),
);

const afterApply = (world, script) =>
  afterGit(
    world,
    `case "$*" in *--check*|*--numstat*) ;; *" apply "*) ${script} ;; esac`,
  );

test(
  "a land whose restore also fails keeps the originals and says where",
  posixOnly("shell shim"),
  withLaneWorld((world) => {
    const lane = world.open();
    lane.put("src/app.txt", "lane\n");
    const target = join(world.repo, "src/app.txt");
    const env = afterApply(
      world,
      `rm -f '${target}'; mkdir -p '${target}/x'; exit 1`,
    );
    const result = world.lane(["land", world.name, "one"], { env });
    const store = /originals are numbered in (.+):$/m.exec(result.err)?.[1];
    try {
      assertRefused(world, result, /could not restore these paths/);
      assert.match(result.err, /is only partly restored/);
      assert.match(result.err, /\n {2}src\/app\.txt\n/);
      assert.equal(readIn(store, "0"), "one\ntwo\nthree\n");
    } finally {
      if (store !== undefined) rmSync(store, { recursive: true, force: true });
    }
  }),
);

test(
  "a land whose record cannot be written says the changes are in",
  posixOnly("shell shim"),
  withLaneWorld((world) => {
    const lane = world.open();
    lane.put("src/app.txt", "lane\n");
    const record = `${lane.dir}~lane.json`;
    const env = afterApply(world, `rm -f '${record}'; mkdir -p '${record}/x'`);
    const result = world.lane(["land", world.name, "one"], { env });
    assert.equal(result.code, 1);
    assert.match(
      result.err,
      /the changes ARE in .*record could not be updated/,
    );
    assert.equal(readIn(world.repo, "src/app.txt"), "lane\n");
  }),
);
