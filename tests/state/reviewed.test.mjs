import { after, test } from "node:test";
import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { runReviewedCommand } from "../../payload/core/lib/state/cli.mjs";
import { gitIn, makeGitWorld, putFile } from "../helpers/git-world.mjs";
import { makeTempDir } from "../helpers/temp-dir.mjs";
import { posixOnly } from "../helpers/platform.mjs";

const worlds = [];

function world() {
  const made = makeGitWorld();
  worlds.push(made);
  const env = { MCA_HOOKS_DIR: makeTempDir("mca-reviewed-") };
  made.task();
  const run = (...argv) => {
    const out = [];
    const err = [];
    const code = runReviewedCommand([...argv, "--workspace", made.workspace], {
      env,
      cwd: made.workspace,
      write: (text) => out.push(text),
      writeErr: (text) => err.push(text),
    });
    return { code, out: out.join(""), err: err.join("") };
  };
  return Object.assign(made, {
    env,
    reviewed: (action, ...extra) => run(action, made.name, ...extra),
    raw: run,
    start(...extra) {
      const result = made.reviewed("start", ...extra);
      assert.equal(result.code, 0, result.out);
      return /snapshot ([0-9a-f]{8});/.exec(result.out)[1];
    },
    record: (id, ...extra) =>
      made.reviewed("record", "--snapshot", id, ...extra),
    review(...extra) {
      assert.equal(made.record(made.start(), ...extra).code, 0);
    },
    remove: (rel) => rmSync(join(made.repo, rel)),
  });
}

after(() => worlds.forEach((made) => made.cleanup()));

const commitAll = (w, message = "feat: x") => {
  w.git("add", "-A");
  w.git("commit", "-q", "-m", message);
};

const tweak = (w) => w.put("a.css", "one\n");

const unreviewedCases = [
  ["an edit", (w) => w.put("README.md", "changed\n"), "README.md"],
  [
    "a staged edit",
    (w) => (w.put("README.md", "s\n"), w.git("add", "-A")),
    "README.md",
  ],
  ["a new file", tweak, "a.css"],
  ["a deletion", (w) => w.remove("README.md"), "README.md"],
  ["a commit not on the remote", (w) => (tweak(w), commitAll(w)), "a.css"],
  [
    "a commit already pushed to the task branch",
    (w) => (
      tweak(w),
      commitAll(w),
      w.git("push", "-q", "-u", "origin", "feat/x")
    ),
    "a.css",
  ],
  [
    "a commit later reverted in the working file",
    (w) => (
      w.put("README.md", "c\n"),
      commitAll(w),
      w.put("README.md", "hello\n")
    ),
    "README.md",
  ],
];

for (const [label, change, path] of unreviewedCases) {
  test(`reviewed check refuses ${label} with no record, then accepts a review`, () => {
    const w = world();
    change(w);
    const before = w.reviewed("check");
    assert.equal(before.code, 1, before.out);
    assert.ok(before.out.includes(`  ${path}\n`), before.out);
    w.review();
    assert.equal(w.reviewed("check").code, 0);
  });
}

const afterReviewCases = [
  ["another edit", (w) => w.put("a.css", "two\n"), 1],
  ["another new file", (w) => w.put("b.css", "b\n"), 1],
  ["removing the reviewed file", (w) => w.remove("a.css"), 1],
  [
    "an edit undone",
    (w) => (w.put("a.css", "two\n"), w.put("a.css", "one\n")),
    0,
  ],
  ["committing exactly it", (w) => commitAll(w), 0],
  [
    "committing and pushing it",
    (w) => (commitAll(w), w.git("push", "-q", "-u", "origin", "feat/x")),
    0,
  ],
  [
    "a git-ignored file",
    (w) => (w.put(".git/info/exclude", "*.log\n"), w.put("x.log", "x\n")),
    0,
  ],
  [
    "moving the work to a new branch",
    (w) => w.git("switch", "-q", "-c", "feat/y"),
    0,
  ],
];

for (const [label, change, code] of afterReviewCases) {
  test(`reviewed check after a review: ${label}`, () => {
    const w = world();
    tweak(w);
    w.put("keep.css", "k\n");
    w.review();
    change(w);
    const result = w.reviewed("check");
    assert.equal(result.code, code, result.out);
  });
}

test("reviewed check refuses a reviewed edit that was taken back", () => {
  const w = world();
  w.put("README.md", "edited\n");
  tweak(w);
  w.review();
  w.put("README.md", "hello\n");
  assert.match(w.reviewed("check").out, /^refuse .*\n {2}README\.md\n$/);
});

test("start names every file to review, however many", () => {
  const w = world();
  const names = Array.from({ length: 45 }, (_, at) => `many/f${at}.js`);
  for (const name of names) w.put(name, "x\n");
  const { out } = w.reviewed("start");
  for (const name of names) assert.ok(out.includes(`  ${name}\n`), name);
});

test("record keeps what the reviewers saw, not later edits", () => {
  const w = world();
  tweak(w);
  const id = w.start();
  w.put("b.css", "late\n");
  w.record(id);
  const result = w.reviewed("check");
  assert.equal(result.code, 1);
  assert.match(result.out, /1 file\(s\) not reviewed\n {2}b\.css\n$/);
});

test("record refuses without a start, and a snapshot is used once", () => {
  const w = world();
  tweak(w);
  assert.equal(w.reviewed("record").code, 1);
  assert.equal(w.reviewed("record", "--open", "0").code, 1);
  const id = w.start();
  assert.equal(w.reviewed("record").code, 1);
  assert.equal(w.record(id).code, 0);
  assert.equal(w.record(id).code, 1);
});

test("two reviews of one repo: the older snapshot is refused and can finish", () => {
  const w = world();
  tweak(w);
  const first = w.start();
  w.put("unseen.js", "x\n");
  const second = w.start();
  const refused = w.record(first);
  assert.equal(refused.code, 1);
  assert.match(refused.out, /run start again, review only what changed/);
  assert.equal(w.reviewed("check").code, 1);
  assert.equal(w.record(second).code, 0);
  assert.match(w.reviewed("start").out, /0 file\(s\) to review/);
  assert.equal(w.record(w.start()).code, 0);
  assert.equal(w.reviewed("check").code, 0);
});

test("accepting a finding changes the count and marks no file", () => {
  const w = world();
  tweak(w);
  w.review("--open", "1");
  w.put("late.css", "nobody read\n");
  assert.equal(w.reviewed("record", "--open", "0").code, 0);
  assert.match(w.reviewed("check").out, /not reviewed\n {2}late\.css\n$/);
  w.remove("late.css");
  assert.equal(w.reviewed("check").code, 0);
});

test("a review started with --base answers check with that base", () => {
  const w = world();
  w.git("push", "-q", "origin", "HEAD:refs/heads/release");
  w.git("switch", "-q", "main");
  w.commit("up.txt", "u\n", "feat: up");
  w.git("push", "-q", "origin", "main");
  w.git("switch", "-q", "-c", "feat/y");
  tweak(w);
  w.review();
  assert.equal(w.reviewed("check", "--base", "release").code, 1);
  w.record(w.start("--base", "release"));
  assert.equal(w.reviewed("check", "--base", "release").code, 0);
});

const localRepo = () => {
  const w = world();
  w.git("remote", "remove", "origin");
  return w;
};

test("a repo with no remote is compared with HEAD, then the last record", () => {
  const w = localRepo();
  w.commit("old.txt", "1\n", "feat: old");
  tweak(w);
  assert.match(
    w.reviewed("check").out,
    /1 file\(s\) not reviewed\n {2}a\.css\n$/,
  );
  w.review();
  commitAll(w);
  assert.equal(w.reviewed("check", "--committed").code, 0);
  w.commit("new.txt", "2\n", "feat: new");
  assert.match(w.reviewed("check").out, /not reviewed\n {2}new\.txt\n$/);
  w.review();
  assert.equal(w.reviewed("check").code, 0);
});

test(
  "a filter planted in a submodule never runs; a moved pointer still counts",
  posixOnly("shell filter"),
  () => {
    const w = world();
    const origin = makeGitWorld();
    worlds.push(origin);
    w.git("submodule", "add", "-q", origin.repo, "sub");
    commitAll(w);
    w.review();
    const sub = join(w.repo, "sub");
    const marker = join(w.env.MCA_HOOKS_DIR, "ran");
    gitIn(sub, "config", "filter.x.clean", `touch '${marker}'; cat`);
    putFile(sub, ".gitattributes", "* filter=x\n");
    putFile(sub, "README.md", "HELLO\n");
    w.review();
    assert.equal(w.reviewed("check").code, 0);
    assert.equal(existsSync(marker), false);
    gitIn(sub, "config", "--unset", "filter.x.clean");
    gitIn(sub, "add", "-A");
    gitIn(sub, "commit", "-q", "-m", "feat: moved");
    w.git("add", "sub");
    assert.match(w.reviewed("check").out, /not reviewed\n {2}sub\n$/);
  },
);

const attributeCases = [
  ["no driver configured", () => {}, 1],
  ["a clean driver", (w) => w.git("config", "filter.x.clean", "cat"), 0],
];

for (const [label, configure, code] of attributeCases) {
  test(`check --committed with a filter attribute and ${label}`, () => {
    const w = world();
    configure(w);
    w.put(".gitattributes", "a.css filter=x\n");
    tweak(w);
    w.put("a.css", "old\n");
    w.git("add", "-A");
    w.put("a.css", "one\n");
    w.review();
    w.git("commit", "-q", "-m", "feat: old");
    assert.equal(w.reviewed("check", "--committed").code, code);
  });
}

for (const name of ["constructor", "__proto__"]) {
  test(`a file named ${name} is checked like any other`, () => {
    const w = world();
    tweak(w);
    w.review();
    w.put(name, "x\n");
    assert.equal(w.reviewed("check").code, 1);
    w.review();
    assert.equal(w.reviewed("check").code, 0);
  });
}

test("a replace ref does not hide a commit", () => {
  const w = world();
  w.commit("b.css", "b\n", "feat: b");
  w.git("replace", "HEAD", "HEAD~1");
  assert.match(w.reviewed("check").out, /b\.css/);
});

test("a grafts file does not hide a commit", () => {
  const w = world();
  w.commit("b.css", "b\n", "feat: b");
  const [head, before] = [
    w.git("rev-parse", "HEAD"),
    w.git("rev-parse", "main"),
  ];
  putFile(w.repo, ".git/info/grafts", `${before} ${head}\n${head}\n`);
  assert.match(w.reviewed("check").out, /b\.css/);
});

test("open findings refuse until a round records none", () => {
  const w = world();
  tweak(w);
  w.review("--open", "2");
  assert.match(w.reviewed("check").out, /^refuse reviewed: 2 must-fix/);
  w.put("a.css", "fixed\n");
  const again = w.reviewed("start").out;
  assert.match(
    again,
    /1 file\(s\) to review.*2 must-fix open.*\n {2}a\.css\n$/,
  );
  w.record(/snapshot (\w+);/.exec(again)[1]);
  assert.equal(w.reviewed("check").code, 0);
});

const committedCases = [
  ["the reviewed version", () => {}, 0],
  [
    "an older staged copy",
    (w) => {
      w.put("a.css", "old\n");
      w.git("add", "-A");
      w.put("a.css", "one\n");
      w.git("commit", "-q", "-m", "feat: old");
    },
    1,
  ],
];

for (const [label, commit, code] of committedCases) {
  test(`reviewed check --committed: ${label}`, () => {
    const w = world();
    tweak(w);
    w.review();
    commit(w);
    if (code === 0) commitAll(w);
    w.put("wip.txt", "not in the commit\n");
    const result = w.reviewed("check", "--committed");
    assert.equal(result.code, code, result.out);
  });
}

test("a clean repo has nothing to review", () => {
  assert.match(world().reviewed("check").out, /nothing to review/);
});

test(
  "a symlink and a mode change count as content",
  posixOnly("symlink and mode"),
  () => {
    const w = world();
    symlinkSync("README.md", join(w.repo, "link"));
    chmodSync(join(w.repo, "README.md"), 0o755);
    assert.match(w.reviewed("check").out, /2 file\(s\)/);
    w.review();
    commitAll(w);
    assert.equal(w.reviewed("check", "--committed").code, 0);
  },
);

test(
  "the record is private and a damaged one means review it now",
  posixOnly,
  () => {
    const w = world();
    tweak(w);
    w.review();
    const dir = join(w.env.MCA_HOOKS_DIR, "reviewed");
    const [name] = readdirSync(dir);
    assert.equal(statSync(dir).mode & 0o777, 0o700);
    assert.equal(statSync(join(dir, name)).mode & 0o777, 0o600);
    writeFileSync(join(dir, name), "{");
    assert.equal(w.reviewed("check").code, 1);
  },
);

const usageCases = [
  ["no action", []],
  ["an unknown action", ["approve", "alpha"]],
  ["a bad count", ["record", "alpha", "--open", "-1"]],
  ["a bad base", ["check", "alpha", "--base", "a..b"]],
  ["a folder outside the workspace", ["check", ".."]],
];

for (const [label, argv] of usageCases) {
  test(`reviewed usage: ${label}`, () => {
    assert.equal(world().raw(...argv).code, 2);
  });
}
