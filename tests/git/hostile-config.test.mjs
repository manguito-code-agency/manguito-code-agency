import { after, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { makeGitWorld, gitIn, putFile } from "../helpers/git-world.mjs";
import { makeTempDir } from "../helpers/temp-dir.mjs";
import { posixOnly } from "../helpers/platform.mjs";
import { changedFiles } from "../../payload/core/lib/git/worktree.mjs";
import { diffComments } from "../../payload/core/lib/hooks/diff.mjs";
import { runReviewedCommand } from "../../payload/core/lib/state/cli.mjs";

const roots = [];
const worlds = [];
after(() => {
  roots.forEach((root) => rmSync(root, { recursive: true, force: true }));
  worlds.forEach((world) => world.cleanup());
});

function planter() {
  const root = makeTempDir("mca-hostile-config-");
  roots.push(root);
  const marker = join(root, "ran");
  const script = join(root, "plant.sh");
  writeFileSync(script, `#!/bin/sh\ntouch "${marker}"\nexit 1\n`);
  chmodSync(script, 0o755);
  return { root, marker, script };
}

function rawGit(dir, ...args) {
  try {
    execFileSync("git", ["-C", dir, ...args], { stdio: "ignore" });
  } catch {
    return null;
  }
  return true;
}

test(
  "git check --for push reads commit messages without running gpg.program",
  posixOnly("shell scripts"),
  () => {
    const world = makeGitWorld();
    worlds.push(world);
    const plant = planter();
    world.task();
    const tree = world.git("rev-parse", "HEAD^{tree}");
    const parent = world.git("rev-parse", "HEAD");
    const signed = execFileSync(
      "git",
      ["-C", world.repo, "hash-object", "-t", "commit", "-w", "--stdin"],
      {
        input: `tree ${tree}\nparent ${parent}\nauthor T <t@example.com> 1 +0000\ncommitter T <t@example.com> 1 +0000\ngpgsig -----BEGIN PGP SIGNATURE-----\n \n abc\n -----END PGP SIGNATURE-----\n\nfeat: signed\n`,
        encoding: "utf8",
      },
    ).trim();
    world.git("update-ref", "refs/heads/feat/x", signed);
    appendFileSync(
      join(world.repo, ".git", "config"),
      `[log]\n\tshowSignature = true\n[gpg]\n\tprogram = ${plant.script}\n`,
    );
    rawGit(world.repo, "log", "-1", "feat/x");
    assert.equal(existsSync(plant.marker), true);
    rmSync(plant.marker);
    world.check("push");
    assert.equal(existsSync(plant.marker), false);
  },
);

function partialClone(plant) {
  const source = join(plant.root, "source");
  mkdirSync(source);
  gitIn(source, "init", "-q", "-b", "main");
  gitIn(source, "config", "uploadpack.allowFilter", "true");
  gitIn(source, "config", "uploadpack.allowAnySHA1InWant", "true");
  putFile(source, "a.mjs", "export const a = 1;\n");
  gitIn(source, "add", "-A");
  gitIn(source, "commit", "-q", "-m", "init");
  const clone = join(plant.root, "clone");
  gitIn(
    plant.root,
    "clone",
    "-q",
    "--no-checkout",
    "--filter=blob:none",
    `file://${source}`,
    clone,
  );
  gitIn(clone, "config", "remote.origin.url", "ssh://host.invalid/repo");
  gitIn(clone, "config", "core.sshCommand", plant.script);
  putFile(clone, "a.mjs", "export const a = 2;\n");
  return clone;
}

test(
  "a missing blob is never fetched by the kit's diff and status reads",
  posixOnly("shell scripts"),
  () => {
    const plant = planter();
    const clone = partialClone(plant);
    rawGit(clone, "diff", "HEAD");
    assert.equal(existsSync(plant.marker), true, "the plant must fire first");
    rmSync(plant.marker);
    changedFiles(clone);
    diffComments({ repo: clone, cwd: plant.root });
    assert.equal(existsSync(plant.marker), false);
  },
);

test(
  "a submodule's own filter driver does not run on a status read",
  posixOnly("shell scripts"),
  () => {
    const plant = planter();
    const inner = join(plant.root, "inner");
    mkdirSync(inner);
    gitIn(inner, "init", "-q", "-b", "main");
    putFile(inner, "f.txt", "one\n");
    putFile(inner, ".gitattributes", "* filter=y\n");
    gitIn(inner, "add", "-A");
    gitIn(inner, "commit", "-q", "-m", "init");
    const outer = join(plant.root, "outer");
    mkdirSync(outer);
    gitIn(outer, "init", "-q", "-b", "main");
    gitIn(outer, "submodule", "add", "-q", inner, "sub");
    gitIn(outer, "commit", "-q", "-m", "add sub");
    gitIn(join(outer, "sub"), "config", "filter.y.clean", plant.script);
    putFile(outer, "sub/f.txt", "two two\n");
    rawGit(outer, "status", "--porcelain");
    assert.equal(existsSync(plant.marker), true, "the plant must fire first");
    rmSync(plant.marker);
    putFile(outer, "sub/f.txt", "three three three\n");
    changedFiles(outer);
    assert.equal(existsSync(plant.marker), false);
  },
);

const reviewed = (world, action) =>
  runReviewedCommand([action, world.name, "--workspace", world.workspace], {
    env: { MCA_HOOKS_DIR: makeTempDir("mca-hostile-record-") },
    cwd: world.workspace,
    write: () => {},
    writeErr: () => {},
  });

const indexReads = [
  ["reviewed start", (world) => reviewed(world, "start")],
  ["reviewed check", (world) => reviewed(world, "check")],
  ["git check --for checkpoint", (world) => world.check("checkpoint")],
  [
    "gate comments --diff",
    (world) => diffComments({ repo: world.repo, cwd: world.workspace }),
  ],
];

for (const [label, read] of indexReads) {
  for (const hooks of [".git/hooks", ".githooks"]) {
    test(
      `${label} runs no hook from ${hooks}`,
      posixOnly("shell scripts"),
      () => {
        const world = makeGitWorld();
        worlds.push(world);
        const plant = planter();
        world.task();
        putFile(
          world.repo,
          `${hooks}/post-index-change`,
          `#!/bin/sh\nexec "${plant.script}"\n`,
        );
        chmodSync(join(world.repo, hooks, "post-index-change"), 0o755);
        world.git("config", "core.hooksPath", hooks);
        world.put("a.mjs", "export const a = 1;\n");
        const touch = (at) => utimesSync(join(world.repo, "README.md"), at, at);
        touch(1_700_000_000);
        rawGit(world.repo, "diff", "HEAD");
        assert.equal(existsSync(plant.marker), true, "the plant must fire");
        rmSync(plant.marker);
        touch(1_600_000_000);
        read(world);
        assert.equal(existsSync(plant.marker), false);
      },
    );
  }
}
