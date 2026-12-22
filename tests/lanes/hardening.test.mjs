import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import {
  addConfig,
  afterGit,
  isThere,
  plantProgram,
  readIn,
  withLaneWorld,
} from "../helpers/git-repo.mjs";
import { gitIn, putFile } from "../helpers/git-world.mjs";
import { posixOnly } from "../helpers/platform.mjs";
import { makeTempDir } from "../helpers/temp-dir.mjs";

const everyFile = (lane, attribute) => {
  lane.put(".gitattributes", `* filter=${attribute}\n`);
  lane.put("src/a.txt", "a\n");
};

const signed = (lane) => {
  const head = lane.git("rev-parse", "HEAD");
  const tree = lane.git("rev-parse", "HEAD^{tree}");
  const who = "a <a@a> 1700000000 +0000";
  const commit = `tree ${tree}\nparent ${head}\nparent ${head}\nauthor ${who}\ncommitter ${who}\ngpgsig -----BEGIN PGP SIGNATURE-----\n \n abc\n -----END PGP SIGNATURE-----\n\nx\n`;
  const id = execFileSync(
    "git",
    ["-C", lane.dir, "hash-object", "-t", "commit", "-w", "--stdin"],
    { input: commit, encoding: "utf8" },
  ).trim();
  lane.git("stash", "store", "-m", "s", id);
};

const evilRepo = (dir, program) => {
  addConfig(
    dir,
    `[core]\n\tfsmonitor = ${program}\n[filter "x"]\n\tclean = ${program}\n`,
  );
  writeFileSync(join(dir, ".gitattributes"), "* filter=x\n");
  writeFileSync(join(dir, "README.md"), "changed\n");
};

const nest = (lane, world, rel, program) => {
  rmSync(join(lane.dir, rel), { recursive: true, force: true });
  lane.git("clone", "-q", "--no-hardlinks", world.repo, rel);
  evilRepo(join(lane.dir, rel), program);
};

const otherGitDir = (lane, program) => {
  const other = join(makeTempDir("mca-gitdir-"), "git");
  cpSync(join(lane.dir, ".git"), other, { recursive: true });
  writeFileSync(
    join(other, "config"),
    `${readFileSync(join(other, "config"), "utf8")}[core]\n\tfsmonitor = ${program}\n`,
  );
  return other;
};

const REFUSED = /refusing the lane/;

const ROUTES = [
  {
    name: "a filter whose name holds =",
    refusal: REFUSED,
    plant({ lane, program }) {
      everyFile(lane, "a=b");
      addConfig(lane.dir, `[filter "a=b"]\n\tclean = ${program}\n`);
    },
  },
  {
    name: "a missing object and a promisor remote",
    refusal: REFUSED,
    before: (world) => world.put("wip.txt", "wip\n"),
    plant({ world, lane, program }) {
      const tree = lane.git("rev-parse", "HEAD^{tree}");
      rmSync(join(lane.dir, ".git/objects", tree.slice(0, 2), tree.slice(2)));
      addConfig(
        lane.dir,
        `[extensions]\n\tpartialClone = p\n[remote "p"]\n\turl = ${world.repo}\n\tpromisor = true\n\tuploadpack = ${program}\n`,
      );
    },
  },
  {
    name: "a filter in config.worktree",
    refusal: REFUSED,
    plant({ lane, program }) {
      everyFile(lane, "x");
      writeFileSync(
        join(lane.dir, ".git/config.worktree"),
        `[filter "x"]\n\tclean = ${program}\n`,
      );
      addConfig(lane.dir, "[extensions]\n\tworktreeConfig = true\n");
    },
  },
  {
    name: "hooks planted in the lanes folder and in the lane",
    plant({ lane, program }) {
      for (const folder of [
        join(dirname(lane.dir), ".no-hooks"),
        join(lane.dir, ".git/hooks"),
      ]) {
        mkdirSync(folder, { recursive: true });
        for (const hook of [
          "post-checkout",
          "post-index-change",
          "reference-transaction",
          "post-commit",
          "pre-commit",
        ]) {
          cpSync(program, join(folder, hook));
        }
      }
      lane.put("src/a.txt", "a\n");
    },
  },
  {
    name: "a signed stash and a gpg program",
    refusal: REFUSED,
    plant({ lane, program }) {
      signed(lane);
      addConfig(
        lane.dir,
        `[log]\n\tshowSignature = true\n[gpg]\n\tprogram = ${program}\n`,
      );
    },
  },
  {
    name: "an included config file",
    refusal: REFUSED,
    plant({ lane, program }) {
      everyFile(lane, "x");
      const extra = join(lane.dir, ".git/extra");
      writeFileSync(extra, `[filter "x"]\n\tclean = ${program}\n`);
      addConfig(lane.dir, `[include]\n\tpath = ${extra}\n`);
    },
  },
  {
    name: "a key hidden behind a continued line",
    refusal: REFUSED,
    plant({ lane, program }) {
      addConfig(
        lane.dir,
        `[branch "a"]\n\tremote = x \\\n[core]\n\tfsmonitor = ${program}\n`,
      );
    },
  },
  {
    name: "a commondir pointing at another git folder",
    refusal: REFUSED,
    plant({ lane, program }) {
      writeFileSync(
        join(lane.dir, ".git/commondir"),
        `${otherGitDir(lane, program)}\n`,
      );
    },
  },
  {
    name: "a .git file pointing at another git folder",
    refusal: /\.git is not a folder/,
    plant({ lane, program }) {
      const other = otherGitDir(lane, program);
      lane.remove(".git");
      writeFileSync(join(lane.dir, ".git"), `gitdir: ${other}\n`);
    },
  },
  {
    name: "borrowed objects through alternates",
    refusal: REFUSED,
    plant({ world, lane }) {
      putFile(
        lane.dir,
        ".git/objects/info/alternates",
        `${join(world.repo, ".git/objects")}\n`,
      );
    },
  },
  {
    name: "a nested repository with its own programs",
    refusal: /nested git repository/,
    drops: /nested/,
    lists: false,
    plant({ world, lane, program }) {
      nest(lane, world, "nested", program);
    },
  },
  {
    name: "programs in a repository where main has a submodule",
    lists: false,
    drops: /files in a submodule folder/,
    before(world) {
      const head = world.git("rev-parse", "HEAD");
      world.git("update-index", "--add", "--cacheinfo", `160000,${head},sub`);
      world.git("commit", "-q", "-m", "chore: submodule");
      mkdirSync(join(world.repo, "sub"));
    },
    plant({ world, lane, program }) {
      nest(lane, world, "sub", program);
    },
  },
];

for (const route of ROUTES) {
  test(
    `list, land and drop run nothing for ${route.name}`,
    posixOnly("shell programs"),
    withLaneWorld((world) => {
      route.before?.(world);
      const lane = world.open();
      const { program, ran } = plantProgram(world.lanes, "exit 1");
      route.plant({ world, lane, program });
      const listedRow = world.lane(["list"]).out;
      const dropped = world.drop();
      const landed = world.land();
      assert.equal(ran(), false);
      assert.equal(landed.code, route.refusal ? 1 : 0, landed.err);
      if (route.refusal) assert.match(landed.err, route.refusal);
      const held = route.drops ?? route.refusal;
      if (held) {
        assert.equal(dropped.code, 1);
        assert.match(dropped.err, held);
        assert.equal(lane.exists(), true);
      }
      if (route.refusal && route.lists !== false) {
        assert.match(listedRow, /changed=unreadable/);
      }
    }),
  );
}

test(
  "a record whose base is not a commit id is refused",
  withLaneWorld((world) => {
    const lane = world.open();
    const record = `${lane.dir}~lane.json`;
    const meta = JSON.parse(readFileSync(record, "utf8"));
    writeFileSync(
      record,
      JSON.stringify({ ...meta, base: `--output=${world.repo}/x` }),
    );
    assert.match(world.land().err, /holds no base commit/);
    assert.match(world.drop().err, /holds no base commit/);
    assert.equal(isThere(world.repo, "x"), false);
  }),
);

const writeLate = (lane, record) => `
for arg in "$@"; do
  case "$arg" in
    --output=*)
      echo "\${arg#--output=}" >> '${record}'
      mkdir -p '${lane.dir}/infra'
      echo late > '${lane.dir}/infra/late.txt'
      env -u GIT_OBJECT_DIRECTORY -u GIT_INDEX_FILE "$real" -C '${lane.dir}' add -A ;;
  esac
done`;

test(
  "land reads one tree, so a builder still writing cannot slip past the fence",
  posixOnly("a shell shim"),
  withLaneWorld((world) => {
    const lane = world.open();
    lane.put("src/a.txt", "a\n");
    const record = join(makeTempDir("mca-record-"), "outputs");
    const env = afterGit(world, writeLate(lane, record));
    const result = world.lane(
      ["land", world.name, "one", "--touches", "src/**"],
      { env },
    );
    assert.equal(result.code, 0, result.err);
    assert.equal(isThere(lane.dir, "infra/late.txt"), true);
    assert.equal(isThere(world.repo, "infra"), false);
    assert.equal(readIn(world.repo, "src/a.txt"), "a\n");
    const outputs = readFileSync(record, "utf8").trim().split("\n");
    for (const output of outputs) {
      assert.equal(output.startsWith(dirname(dirname(lane.dir))), false);
    }
  }),
);

const protect = (world, glob) => {
  const path = join(world.workspace, ".agents/kit.json");
  const kit = JSON.parse(readFileSync(path, "utf8"));
  kit.gates.guard.readOnlyPaths.push(glob);
  writeFileSync(path, JSON.stringify(kit));
};

for (const [name, glob, change] of [
  ["a new file", "alpha/vendor/**", (lane) => lane.put("vendor/x.txt", "x\n")],
  ["an edit", "alpha/src/app.txt", (lane) => lane.put("src/app.txt", "x\n")],
  ["a deletion", "**/app.txt", (lane) => lane.remove("src/app.txt")],
]) {
  test(
    `land refuses ${name} under a read-only path`,
    withLaneWorld((world) => {
      protect(world, glob);
      const lane = world.open();
      lane.put("free.txt", "free\n");
      change(lane);
      const result = world.land();
      assert.equal(result.code, 1);
      assert.match(result.err, /guard marks read-only/);
      assert.equal(world.status(), "");
    }),
  );
}

for (const [name, change, shown] of [
  [
    "the builder moved the lane-base tag",
    (lane) => {
      lane.put("new.txt", "x\n");
      lane.git("add", "-A");
      lane.git("commit", "-q", "-m", "feat: x");
      lane.git("tag", "-f", "lane-base");
    },
    /new\.txt/,
  ],
  [
    "the builder deleted the lane-base tag",
    (lane) => {
      lane.put("new.txt", "x\n");
      lane.git("tag", "-d", "lane-base");
    },
    /new\.txt/,
  ],
  [
    "an edit hidden with skip-worktree",
    (lane) => {
      lane.git("update-index", "--skip-worktree", "src/app.txt");
      lane.put("src/app.txt", "x\n");
    },
    /skip-worktree[\s\S]*src\/app/,
  ],
  [
    "an edit hidden with assume-unchanged",
    (lane) => {
      lane.git("update-index", "--assume-unchanged", "src/app.txt");
      lane.put("src/app.txt", "x\n");
    },
    /assume-unchanged[\s\S]*src\/app/,
  ],
  [
    "a new ignored file",
    (lane) => lane.put(".env.new", "x\n"),
    /git-ignored files:\n {2}\.env\.new/,
  ],
  [
    "a changed copy of an env file",
    (lane) => lane.put(".env.local", "KEY=new\n"),
    /git-ignored files:\n {2}\.env\.local/,
  ],
]) {
  test(
    `drop keeps the lane when ${name}`,
    withLaneWorld((world) => {
      world.put(".env.local", "KEY=value\n");
      const lane = world.open();
      change(lane);
      const result = world.drop();
      assert.equal(result.code, 1);
      assert.match(result.err, shown);
      assert.equal(lane.exists(), true);
    }),
  );
}

test(
  "drop ignores unchanged env copies and what sits in install folders",
  withLaneWorld((world) => {
    world.put(".env.local", "KEY=value\n");
    const spawn = (program, args, options) => {
      putFile(options.cwd, "node_modules/dep/index.js", "x\n");
      putFile(options.cwd, ".env.generated", "x\n");
      return { status: 0 };
    };
    world.put("pnpm-lock.yaml", "");
    const lane = world.open("one", { spawn });
    lane.put("node_modules/other/index.js", "x\n");
    const result = world.drop();
    assert.equal(result.code, 0, result.err);
  }),
);

test(
  "a lane lands twice, then a commit of landed work does not block the drop",
  withLaneWorld((world) => {
    const lane = world.open();
    lane.put("a.txt", "a\n");
    assert.equal(world.land().code, 0);
    lane.put("a.txt", "b\n");
    assert.equal(world.land().code, 0);
    lane.git("add", "-A");
    lane.git("commit", "-q", "-m", "feat: a");
    const result = world.drop();
    assert.equal(result.code, 0, result.err);
    assert.equal(readIn(world.repo, "a.txt"), "b\n");
  }),
);

for (const part of [
  "refs",
  "refs/heads",
  "objects",
  "objects/pack",
  "info",
  "logs",
]) {
  test(
    `a lane whose .git/${part} is a link is refused and main stays put`,
    posixOnly("symlinks"),
    withLaneWorld((world) => {
      const lane = world.open();
      const head = world.git("rev-parse", "HEAD");
      lane.put("src/a.txt", "a\n");
      const own = join(lane.dir, ".git", part);
      const target = join(world.repo, ".git", part);
      mkdirSync(target, { recursive: true });
      renameSync(own, `${own}.moved`);
      symlinkSync(target, own);
      const result = world.land();
      assert.equal(result.code, 1);
      assert.match(result.err, /is a link/);
      assert.equal(world.drop().code, 1);
      assert.equal(world.git("rev-parse", "HEAD"), head);
      assert.equal(world.status(), "");
    }),
  );
}

test(
  "land leaves the lane's .git untouched",
  withLaneWorld((world) => {
    const lane = world.open();
    const before = lane.git("show-ref", "--head");
    lane.put("a.txt", "a\n");
    assert.equal(world.land().code, 0);
    assert.equal(lane.git("show-ref", "--head"), before);
    assert.equal(lane.git("diff", "--cached", "--name-only"), "");
  }),
);

for (const [name, links] of [
  ["an absolute target", { "src/out": "/etc" }],
  ["a climbing target", { "src/out": "../../elsewhere" }],
  ["a target inside .git", { "src/out": "../.git/hooks" }],
  ["a chain that climbs out", { "src/up": "..", "src/out": "up/../x" }],
]) {
  test(
    `land refuses a link with ${name} and shows where it points`,
    posixOnly("symlinks"),
    withLaneWorld((world) => {
      const lane = world.open();
      for (const [rel, target] of Object.entries(links)) {
        symlinkSync(target, join(lane.dir, rel));
      }
      const result = world.land("one", "--touches", "src/**");
      assert.equal(result.code, 1);
      assert.match(result.err, /pointing outside the repository/);
      assert.ok(result.err.includes(`src/out -> ${links["src/out"]}`));
      assert.equal(world.status(), "");
    }),
  );
}

test(
  "a landed link is listed with its target",
  posixOnly("symlinks"),
  withLaneWorld((world) => {
    const lane = world.open();
    symlinkSync("app.txt", join(lane.dir, "src/alias"));
    assert.match(world.land().out, /\n {2}src\/alias -> app\.txt\n/);
  }),
);

test(
  "a push from a lane fails and the remote keeps its commit",
  withLaneWorld((world) => {
    world.put("wip.txt", "wip\n");
    const lane = world.open();
    const before = gitIn(world.remote, "rev-parse", "main");
    assert.equal(lane.git("remote", "get-url", "origin"), world.remote);
    assert.throws(() => lane.git("push", "origin", "HEAD:main"));
    assert.throws(() => lane.git("push"));
    assert.equal(gitIn(world.remote, "rev-parse", "main"), before);
  }),
);
