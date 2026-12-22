import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { diffComments } from "../../payload/core/lib/hooks/diff.mjs";
import {
  addConfig,
  afterGit,
  commitIn,
  isThere,
  plantProgram,
  readIn,
  withLaneWorld,
} from "../helpers/git-repo.mjs";
import { gitIn, putFile } from "../helpers/git-world.mjs";
import { posixOnly } from "../helpers/platform.mjs";
import { makeTempDir } from "../helpers/temp-dir.mjs";

const SL = "/".repeat(2);
const CLI = fileURLToPath(
  new URL("../../payload/core/bin/mca.mjs", import.meta.url),
);

const comments = (world, repo, base, options = {}) =>
  diffComments({ repo, base, cwd: world.workspace, ...options });

const emptyFilter = (variable) => (dir, program) => {
  addConfig(dir, `[filter ""]\n\t${variable} = ${program}\n`);
  putFile(dir, ".gitattributes", "* filter=\n");
  putFile(dir, "README.md", "changed\n");
};

const nestedWorktree = (dir, program) => {
  const nested = join(dir, "nested");
  gitIn(dir, "clone", "-q", "--no-hardlinks", dir, "nested");
  emptyFilter("clean")(nested, program);
  addConfig(dir, `[core]\n\tworktree = ${nested}\n`);
};

const PLANTS = [
  ["an empty filter name with clean", emptyFilter("clean"), /filter|unusual/],
  [
    "an empty filter name with process",
    emptyFilter("process"),
    /filter|unusual/,
  ],
  ["core.worktree pointing at a nested repository", nestedWorktree, /./],
];

for (const [name, plant, reason] of PLANTS) {
  test(
    `the comment gate on a lane runs nothing for ${name}`,
    posixOnly("shell programs"),
    withLaneWorld((world) => {
      const lane = world.open();
      const { program, ran } = plantProgram(world.lanes, "cat");
      plant(lane.dir, program);
      const outcome = comments(world, lane.dir, "lane-base");
      assert.equal(ran(), false);
      assert.equal(outcome.code, 2);
      assert.match(outcome.out, /refusing the lane/);
    }),
  );

  test(
    `the comment gate and git check run nothing in a repository with ${name}`,
    posixOnly("shell programs"),
    withLaneWorld((world) => {
      world.task();
      world.commit("z.txt", "z\n", "feat: z");
      const { program, ran } = plantProgram(world.lanes, "cat");
      plant(world.repo, program);
      const checked = world.check("ship");
      const gated = comments(world, world.repo);
      assert.equal(ran(), false);
      assert.match(`${checked.out}${checked.err}`, reason);
      assert.ok([0, 2].includes(gated.code), gated.out);
    }),
  );
}

test(
  "the comment gate on a lane uses the kit's base by default, from any folder of it",
  withLaneWorld((world) => {
    world.put("src/wip.mjs", `${SL} owner wip\nexport const w = 1;\n`);
    const lane = world.open();
    lane.put("src/wip.mjs", `${SL} owner wip\nexport const w = 2;\n`);
    assert.equal(comments(world, lane.dir).code, 0);
    lane.put("src/new.mjs", `${SL} narration\nexport const a = 1;\n`);
    commitIn(lane);
    lane.git("tag", "-f", "lane-base");
    for (const [repo, base] of [
      [lane.dir, undefined],
      [join(lane.dir, "src"), "lane-base"],
    ]) {
      const outcome = comments(world, repo, base);
      assert.equal(outcome.code, 1, outcome.out);
      assert.match(outcome.out, /src\/new\.mjs:1/);
      assert.doesNotMatch(outcome.out, /wip\.mjs/);
    }
    assert.match(
      comments(world, lane.dir, "main").out,
      /in a lane the base is lane-base, not main/,
    );
  }),
);

const treeOf = (lane, rel) => {
  lane.git("add", "-A");
  return lane.git("rev-parse", `${lane.git("write-tree")}:${rel}`);
};

const objectPath = (lane, id) =>
  join(lane.dir, ".git", "objects", id.slice(0, 2), id.slice(2));

const overwrite = (lane, from, to) => {
  chmodSync(objectPath(lane, to), 0o644);
  copyFileSync(objectPath(lane, from), objectPath(lane, to));
};

const twoFolders = (world) => {
  world.commit("pkg/a/one.txt", "1\n", "chore: a");
  world.commit("pkg/ci/run.sh", "echo ok\n", "chore: b");
  return world.open();
};

test(
  "a lane tree object swapped during land changes nothing that lands",
  posixOnly("a shell shim"),
  withLaneWorld((world) => {
    const lane = twoFolders(world);
    lane.put("pkg/a/one.txt", "2\n");
    lane.put("pkg/ci/run.sh", "echo swapped\n");
    const swapped = treeOf(lane, "pkg");
    lane.put("pkg/ci/run.sh", "echo ok\n");
    const clean = treeOf(lane, "pkg");
    chmodSync(objectPath(lane, clean), 0o644);
    const env = afterGit(
      world,
      `case " $* " in *" diff-tree "*) cp -f '${objectPath(lane, swapped)}' '${objectPath(lane, clean)}' ;; esac`,
    );
    const result = world.lane(
      ["land", world.name, "one", "--touches", "pkg/a/**"],
      { env },
    );
    assert.equal(result.code, 0, result.err);
    assert.equal(readIn(world.repo, "pkg/a/one.txt"), "2\n");
    assert.equal(readIn(world.repo, "pkg/ci/run.sh"), "echo ok\n");
  }),
);

test(
  "a lane that forges its own base still shows its work and keeps it",
  withLaneWorld((world) => {
    const lane = twoFolders(world);
    const base = lane.git("rev-parse", "HEAD:pkg");
    lane.put("pkg/a/one.txt", "2\n");
    overwrite(lane, treeOf(lane, "pkg"), base);
    assert.match(world.lane(["list"]).out, /changed=1 /);
    assert.match(world.drop().err, /pkg\/a\/one\.txt/);
    assert.equal(world.land().code, 0);
    assert.equal(readIn(world.repo, "pkg/a/one.txt"), "2\n");
  }),
);

for (const command of [
  "./tools/f.sh",
  "sh tools/f.sh %f",
  '"$(git rev-parse --show-toplevel)"/tools/f.sh',
  "REPO/tools/f.sh",
  "node ./tools",
  "tools/f --quiet",
]) {
  test(
    `land refuses a change to what main's filter \`${command}\` runs`,
    posixOnly("shell programs"),
    withLaneWorld((world) => {
      world.commit("tools/f.sh", "#!/bin/sh\ncat\n", "chore: f");
      world.git(
        "config",
        "filter.own.smudge",
        command.replace("REPO", world.repo),
      );
      const lane = world.open();
      lane.put("tools/f.sh", "#!/bin/sh\necho changed\n");
      const result = world.land();
      assert.equal(result.code, 1);
      assert.match(result.err, /a git setting of .* would run/);
      assert.match(result.err, /\n {2}tools\/f\.sh\n/);
      assert.equal(world.status(), "");
    }),
  );
}

const SCRIPT = "tools/f.sh";

for (const [key, value, changed = SCRIPT] of [
  ["core.hooksPath", ".husky", ".husky/post-index-change"],
  ["core.hooksPath", ".husky/_", ".husky/pre-commit"],
  ["core.fsmonitor", `./${SCRIPT}`],
  ["diff.own.textconv", `sh ${SCRIPT}`],
  ["diff.own.command", SCRIPT],
  ["diff.external", SCRIPT],
  ["merge.own.driver", `${SCRIPT} %O %A %B`],
  ["filter.own.smudge", "cd tools && ./f.sh"],
  ["filter.own.smudge", "cd tools && sh f.sh"],
  ["filter.own.smudge", "sh ./run"],
  ["filter.own.smudge", "node ./linked"],
  ["filter.own.smudge", "sh linked/f.sh", "linked"],
]) {
  test(
    `land refuses a change to ${changed} when main sets ${key} to \`${value}\``,
    posixOnly("shell programs and links"),
    withLaneWorld((world) => {
      symlinkSync(SCRIPT, join(world.repo, "run"));
      symlinkSync("tools", join(world.repo, "linked"));
      world.commit(SCRIPT, "#!/bin/sh\ncat\n", "chore: f");
      world.git("add", "-A");
      world.git("commit", "-q", "-m", "chore: links");
      world.git("config", key, value);
      const lane = world.open();
      rmSync(join(lane.dir, changed), { force: true });
      lane.put(changed, "#!/bin/sh\necho changed\n");
      const result = world.land();
      assert.equal(result.code, 1);
      assert.match(result.err, /a git setting of .* would run/);
      assert.ok(result.err.includes(`\n  ${changed}\n`), result.err);
      assert.equal(world.status(), "");
    }),
  );
}

for (const [label, inLane] of [
  ["a lane", true],
  ["a checkout", false],
]) {
  test(
    `the comment gate reads ${label} as text whatever .gitattributes says`,
    withLaneWorld((world) => {
      world.commit("src/a.mjs", "export const a = 1;\n", "feat: a");
      const dir = inLane ? world.open().dir : world.repo;
      putFile(dir, ".gitattributes", "*.mjs -diff\n");
      putFile(dir, "src/a.mjs", `${SL} narration\nexport const a = 2;\n`);
      const gated = comments(world, dir, inLane ? "lane-base" : "HEAD");
      assert.equal(gated.code, 1, gated.out);
      assert.match(gated.out, /src\/a\.mjs:1 /);
    }),
  );
}

test(
  "a land that was killed leaves a backup that the next lane command names",
  posixOnly("shell shim and signals"),
  withLaneWorld((world) => {
    const lane = world.open();
    lane.put("src/app.txt", "lane\n");
    const temp = makeTempDir("mca-killed-");
    const shim = afterGit(
      world,
      'case "$*" in *--check*|*--numstat*) ;; *" apply "*) kill -9 $PPID ;; esac',
    );
    const run = (argv, extra = {}) =>
      spawnSync(
        process.execPath,
        [CLI, "lane", ...argv, "--workspace", world.workspace],
        {
          cwd: world.workspace,
          env: { ...world.env, TMPDIR: temp, ...extra },
          encoding: "utf8",
        },
      );
    try {
      assert.equal(run(["land", world.name, "one"], shim).signal, "SIGKILL");
      const [backup] = readdirSync(temp).filter((name) =>
        name.startsWith("mca-lane-backup-"),
      );
      assert.ok(run(["list"]).stderr.includes(join(temp, backup)));
      assert.deepEqual(JSON.parse(readIn(temp, `${backup}/paths.json`)), {
        repo: world.repo,
        paths: ["src/app.txt"],
      });
      assert.equal(readIn(temp, `${backup}/0`), "one\ntwo\nthree\n");
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  }),
);

test(
  "a filter that names no changed path does not stop a land",
  posixOnly("shell programs"),
  withLaneWorld((world) => {
    world.git("config", "filter.own.clean", "cat -- %f");
    const lane = world.open();
    lane.put("tools/g.sh", "g\n");
    const result = world.land();
    assert.equal(result.code, 0, result.err);
  }),
);

test(
  "a link that is retargeted, a file turned into a link and a mode change are read from the patch",
  posixOnly("symlinks and modes"),
  withLaneWorld((world) => {
    symlinkSync("app.txt", join(world.repo, "src/alias"));
    world.put("src/tool.sh", "x\n");
    world.put("src/file.txt", "f\n");
    world.git("add", "-A");
    world.git("commit", "-q", "-m", "chore: link");
    const lane = world.open();
    const relink = (rel, target) => {
      rmSync(join(lane.dir, rel));
      symlinkSync(target, join(lane.dir, rel));
    };
    relink("src/alias", "../../elsewhere");
    const refused = world.land();
    assert.match(
      refused.err,
      /pointing outside[\s\S]*src\/alias -> \.\.\/\.\.\/elsewhere/,
    );
    relink("src/alias", "tool.sh");
    relink("src/file.txt", "tool.sh");
    chmodSync(join(lane.dir, "src/tool.sh"), 0o755);
    const landed = world.land();
    assert.equal(landed.code, 0, landed.err);
    assert.match(landed.out, /^landed 3 file\(s\)/);
    assert.match(landed.out, /src\/alias -> tool\.sh\n/);
    assert.match(landed.out, /src\/file\.txt -> tool\.sh\n/);
    assert.equal(statSync(join(world.repo, "src/tool.sh")).mode & 0o111, 0o111);
  }),
);

for (const rel of [".gitattributes", "src/.gitignore"]) {
  test(
    `a named pipe as ${rel} makes one lane unreadable, not the others`,
    posixOnly("named pipes"),
    withLaneWorld((world) => {
      const lane = world.open();
      world.open("good");
      const started = performance.now();
      assert.equal(world.lane(["list"]).code, 0);
      const seconds = Math.ceil((performance.now() - started) / 100);
      const limit = Math.max(6, seconds);
      execFileSync("mkfifo", [join(lane.dir, rel)]);
      const options = { timeoutMs: limit * 1000 };
      const listed = world.lane(["list"], options).out;
      assert.match(listed, /lane=good .* changed=0 /);
      assert.match(listed, /lane=one .* changed=unreadable /);
      const dropped = world.lane(["drop", world.name, "one"], options);
      assert.match(dropped.err, new RegExp(`did not finish within ${limit} s`));
      const gated = comments(world, lane.dir, "lane-base", options);
      assert.equal(gated.code, 2);
      assert.match(gated.out, /did not finish within/);
      assert.equal(world.drop("one", "--force").code, 0);
    }),
  );
}

test(
  "the next lane command removes views left by dead processes, and nothing else",
  withLaneWorld((world) => {
    const gone = spawnSync(process.execPath, ["-e", ""]).pid;
    const HEAD = "ref: refs/heads/mca-view\n";
    const folders = [
      [`mca-lane-view-${gone}-aaaaaa`, HEAD],
      [`mca-lane-view-${process.pid}-bbbbbb`, HEAD],
      [`mca-lane-view-${gone}-cccccc`, "someone else's\n"],
      [`mca-lane-view-${gone}-long-name`, HEAD],
    ].map(([name, head]) => {
      const folder = join(tmpdir(), name);
      mkdirSync(folder, { mode: 0o700 });
      putFile(folder, "HEAD", head);
      return folder;
    });
    try {
      assert.equal(world.lane(["list"]).code, 0);
      assert.deepEqual(
        folders.map((folder) => isThere(folder)),
        [false, true, true, true],
      );
    } finally {
      for (const folder of folders) {
        rmSync(folder, { recursive: true, force: true });
      }
    }
  }),
);
