import { after, test } from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { commitCheck as commitCheckOf } from "../../payload/core/lib/git/check.mjs";
import { gitIn, makeGitWorld, verdictOf } from "../helpers/git-world.mjs";
import { makeTempDir } from "../helpers/temp-dir.mjs";
import { posixOnly } from "../helpers/platform.mjs";

const MODES = ["checkpoint", "draft", "ship", "push"];
const TOKEN = `ghp_${"a1B2".repeat(9)}`;
const worlds = [];

function world(options) {
  const made = makeGitWorld(options);
  worlds.push(made);
  return made;
}

after(() => worlds.forEach((made) => made.cleanup()));

const directKit = (repos) => ({ rules: { git: { directBranchRepos: repos } } });

const branchCases = MODES.flatMap((mode) => [
  [`main refuses in ${mode}`, mode, () => {}, "refuse"],
  [`a task branch passes in ${mode}`, mode, (w) => w.task(), "ok"],
  [
    `a detached HEAD refuses in ${mode}`,
    mode,
    (w) => w.git("switch", "-q", "--detach"),
    "refuse",
  ],
]);

for (const [label, mode, setup, expected] of branchCases) {
  test(`branch: ${label}`, () => {
    const w = world();
    setup(w);
    const result = w.check(mode);
    assert.equal(verdictOf(result.out, "branch"), expected, result.out);
  });
}

test("branch: the refusal names the switch command and changes nothing", () => {
  const w = world();
  const result = w.check("ship");
  assert.match(result.out, /git switch -c <type>\/<topic>/);
  assert.equal(result.code, 1);
  assert.equal(w.git("branch", "--show-current"), "main");
});

test("branch: protectedBranches from kit.json and the base both refuse", () => {
  const w = world({
    kit: { gates: { guard: { protectedBranches: ["rel"] } } },
  });
  w.task("rel");
  assert.equal(verdictOf(w.check("ship").out, "branch"), "refuse");
  w.task("feat/y");
  const onBase = w.check("ship", { extra: ["--base", "feat/y"] });
  assert.equal(verdictOf(onBase.out, "branch"), "refuse");
});

const directCases = [
  ["checkpoint", ["alpha"], "ok"],
  ["ship", ["alpha"], "ok"],
  ["push", ["alpha"], "ok"],
  ["draft", ["alpha"], "warn"],
  ["checkpoint", ["other"], "refuse"],
  ["ship", ["other"], "refuse"],
  ["draft", ["other"], "refuse"],
  ["push", [], "refuse"],
];

for (const [mode, repos, expected] of directCases) {
  test(`direct branch repos ${JSON.stringify(repos)} on main in ${mode}: ${expected}`, () => {
    const w = world({ kit: directKit(repos) });
    const result = w.check(mode);
    assert.equal(verdictOf(result.out, "branch"), expected, result.out);
    if (expected === "refuse") assert.match(result.out, /git switch -c/);
    if (expected === "warn") assert.match(result.out, /local commit only/);
  });
}

const ON_MAIN = [
  ["checkpoint", "main", "ok", /the owner said so/],
  ["ship", "main", "ok", /the owner said so/],
  ["push", "main", "ok", /the owner said so/],
  ["draft", "main", "warn", /local commit only/],
  ["ship", "develop", "refuse", /agreed to develop, but the repo is on main/],
];
for (const [mode, branch, expected, words] of ON_MAIN) {
  test(`--on ${branch} on main in ${mode}: ${expected}`, () => {
    const result = world().check(mode, { extra: ["--on", branch] });
    assert.equal(verdictOf(result.out, "branch"), expected, result.out);
    assert.match(result.out, words);
  });
}

test("--on holds for one run and refuses a name that is not a branch", () => {
  const w = world();
  w.check("ship", { extra: ["--on", "main"] });
  const later = w.check("ship");
  assert.equal(verdictOf(later.out, "branch"), "refuse");
  assert.match(later.out, /rerun with --on main/);
  assert.equal(w.check("ship", { extra: ["--on", "../x"] }).code, 2);
});

test("direct branch repos: a detached HEAD still refuses", () => {
  const w = world({ kit: directKit(["alpha"]) });
  w.git("switch", "-q", "--detach");
  assert.equal(verdictOf(w.check("ship").out, "branch"), "refuse");
});

test("direct branch repos: an entry that is not a folder name refuses every mode", () => {
  const w = world({ kit: directKit(["alpha", "../x"]) });
  w.task();
  for (const mode of MODES) {
    const result = w.check(mode);
    assert.equal(verdictOf(result.out, "config"), "refuse", result.out);
    assert.equal(result.code, 1);
  }
});

const progressCases = [
  ["MERGE_HEAD", "file"],
  ["CHERRY_PICK_HEAD", "file"],
  ["REVERT_HEAD", "file"],
  ["BISECT_LOG", "file"],
  ["rebase-merge", "dir"],
  ["rebase-apply", "dir"],
];

for (const [name, kind] of progressCases) {
  test(`in-progress: ${name} refuses`, () => {
    const w = world();
    w.task();
    const path = join(w.repo, ".git", name);
    if (kind === "dir") mkdirSync(path);
    else writeFileSync(path, "x\n");
    for (const mode of ["checkpoint", "ship"]) {
      assert.equal(verdictOf(w.check(mode).out, "in-progress"), "refuse");
    }
  });
}

test("in-progress: a clean repo passes", () => {
  const w = world();
  w.task();
  assert.equal(verdictOf(w.check("ship").out, "in-progress"), "ok");
});

test("remote: no remote refuses", () => {
  const w = world();
  w.task();
  w.git("remote", "remove", "origin");
  assert.equal(verdictOf(w.check("draft").out, "remote"), "refuse");
});

test("remote: a push URL of no_push refuses", () => {
  const w = world();
  w.task();
  w.git("remote", "set-url", "--push", "origin", "no_push");
  assert.equal(verdictOf(w.check("ship").out, "remote"), "refuse");
});

test("remote: credentials in the URL warn and never print", () => {
  const w = world();
  w.task();
  w.git("remote", "set-url", "origin", "https://user:s3cret@example.com/x.git");
  const result = w.check("ship");
  assert.equal(verdictOf(result.out, "remote"), "warn");
  assert.match(result.out, /origin https:\/\/example\.com\/x\.git/);
  assert.doesNotMatch(result.out, /s3cret|user:/);
});

test("remote: the upstream remote of the branch wins over origin", () => {
  const w = world();
  w.task();
  const other = makeTempDir("mca-other-");
  execFileSync("git", ["init", "-q", "--bare", other]);
  w.git("remote", "add", "fork", other);
  w.git("config", "branch.feat/x.remote", "fork");
  assert.match(w.check("ship").out, /ok remote: fork /);
});

test("remote: the check does not reach the network", () => {
  const w = world();
  w.task();
  w.git("remote", "set-url", "origin", "ssh://127.0.0.1:1/none.git");
  const started = Date.now();
  const result = w.check("ship");
  assert.equal(result.code, 0, result.out);
  assert.ok(Date.now() - started < 5000);
});

const nameCases = [
  [".env", true],
  [".env.local", true],
  ["id_rsa", true],
  ["id_ed25519", true],
  ["x.pem", true],
  ["deploy.key", true],
  ["cert.p12", true],
  ["cert.pfx", true],
  ["sub/.env", true],
  [".env.example", false],
  [".env.sample", false],
  [".env.template", false],
  ["notes.txt", false],
];

for (const [file, refused] of nameCases) {
  test(`files: ${file} ${refused ? "refuses" : "passes"}`, () => {
    const w = world();
    w.task();
    w.put(file, "A=1\n");
    const verdict = verdictOf(w.check("checkpoint").out, "files");
    assert.equal(verdict, refused ? "refuse" : "ok");
  });
}

test("files: a deleted secret-named file does not refuse", () => {
  const w = world();
  w.git("switch", "-q", "-c", "feat/x");
  w.commit(".env.local", "A=1\n", "chore: add");
  w.git("rm", "-q", "--", ".env.local");
  assert.equal(verdictOf(w.check("checkpoint").out, "files"), "ok");
});

test("files: nothing to commit warns", () => {
  const w = world();
  w.task();
  assert.equal(verdictOf(w.check("ship").out, "files"), "warn");
});

const secretCases = [
  ["an untracked file", (w) => w.put("src/a.txt", `key ${TOKEN}\n`)],
  [
    "a staged new file",
    (w) => {
      w.put("src/a.txt", `key ${TOKEN}\n`);
      w.git("add", "--", "src/a.txt");
    },
  ],
  ["an edit to a tracked file", (w) => w.put("README.md", `hello\n${TOKEN}\n`)],
];

for (const [label, setup] of secretCases) {
  for (const mode of ["checkpoint", "ship"]) {
    test(`secrets: ${label} refuses in ${mode} and never prints the value`, () => {
      const w = world();
      w.task();
      setup(w);
      const result = w.check(mode);
      assert.equal(verdictOf(result.out, "secrets"), "refuse");
      assert.match(result.out, /GitHub token/);
      assert.match(result.out, /a\.txt|README\.md/);
      assert.ok(!result.out.includes("a1B2a1B2"));
      assert.equal(result.code, 1);
    });
  }
}

test("secrets: a token removed from the diff passes", () => {
  const w = world();
  w.task();
  w.put("README.md", "hello\nnothing here\n");
  assert.equal(verdictOf(w.check("ship").out, "secrets"), "ok");
});

test("secrets: a repo with no commits is scanned too", () => {
  const w = world();
  const fresh = join(w.workspace, "fresh");
  mkdirSync(fresh);
  execFileSync("git", ["init", "-q", "-b", "feat/z", fresh]);
  writeFileSync(join(fresh, "a.txt"), `x ${TOKEN}\n`);
  gitIn(fresh, "add", "--", "a.txt");
  const result = w.check("checkpoint", { target: "fresh" });
  assert.equal(verdictOf(result.out, "secrets"), "refuse", result.out);
});

test("secrets: an untracked file over 1 MiB is not read", () => {
  const w = world();
  w.task();
  w.put("big.txt", `${TOKEN}\n${"x".repeat(2 * 1024 * 1024)}`);
  assert.equal(verdictOf(w.check("checkpoint").out, "secrets"), "ok");
});

test(
  "secrets: an untracked FIFO is not read and never hangs",
  posixOnly("mkfifo"),
  () => {
    const w = world();
    w.task();
    execFileSync("mkfifo", [join(w.repo, "pipe")]);
    const result = w.check("checkpoint");
    assert.equal(verdictOf(result.out, "secrets"), "ok", result.out);
  },
);

const sizeCases = [
  [11 * 1024 * 1024, "warn"],
  [51 * 1024 * 1024, "refuse"],
  [1024, "ok"],
];

for (const [bytes, expected] of sizeCases) {
  test(`size: ${bytes} bytes is ${expected}`, posixOnly("sparse files"), () => {
    const w = world();
    w.task();
    const path = w.put("blob.bin", "");
    truncateSync(path, bytes);
    assert.equal(verdictOf(w.check("ship").out, "size"), expected);
  });
}

const AI_TRAILER = "fix: x\n\nCo-authored-by: Claude <noreply@anthropic.com>";
const messageCases = [
  ["fix: x", {}, "ok"],
  ["feat(api)!: x", {}, "ok"],
  ["fix(): x", {}, "ok"],
  ["update stuff", {}, "refuse"],
  ["feat:x", {}, "refuse"],
  ["nope: x", {}, "refuse"],
  ["Fix: x.", {}, "refuse"],
  ["update stuff", { conventionalCommits: false }, "ok"],
  ["fix: x\n\nCo-authored-by: Sam <sam@example.com>", {}, "ok"],
  [AI_TRAILER, {}, "refuse"],
  [AI_TRAILER, { noAiAttribution: false }, "ok"],
  ["fix: x\n\nGenerated with Claude Code", {}, "refuse"],
  ["fix: x\n\nGenerated with a template", {}, "ok"],
  ["Merge branch 'a' into b", {}, "ok"],
  ['Revert "feat: x"', {}, "ok"],
];

for (const [message, toggles, expected] of messageCases) {
  test(`messages: ${JSON.stringify(message)} ${JSON.stringify(toggles)} is ${expected}`, () => {
    const w = world({ kit: { rules: { git: toggles } } });
    w.task();
    w.commit("a.txt", "a\n", message);
    const result = w.check("push");
    assert.equal(verdictOf(result.out, "messages"), expected, result.out);
    if (expected === "refuse") {
      assert.ok(result.out.includes(w.git("rev-parse", "--short=8", "HEAD")));
      assert.equal(result.code, 1);
    }
  });
}

test("messages: pushed commits are not checked again", () => {
  const w = world();
  w.task();
  w.commit("a.txt", "a\n", "update stuff");
  w.git("push", "-q", "-u", "origin", "feat/x");
  const result = w.check("push");
  assert.equal(verdictOf(result.out, "messages"), "ok", result.out);
  assert.match(result.out, /0 commit/);
});

function advanceBase(w, count) {
  const clone = makeTempDir("mca-clone-");
  execFileSync("git", ["clone", "-q", w.remote, clone]);
  for (let at = 0; at < count; at += 1) {
    writeFileSync(join(clone, `n${at}.txt`), `${at}\n`);
    gitIn(clone, "add", "--", `n${at}.txt`);
    gitIn(clone, "commit", "-q", "-m", `chore: n${at}`);
  }
  gitIn(clone, "push", "-q", "origin", "main");
  w.git("fetch", "-q", "origin");
}

for (const mode of ["draft", "ship", "push"]) {
  test(`base-behind: a base ahead by 2 warns naming 2 in ${mode}`, () => {
    const w = world();
    w.task();
    advanceBase(w, 2);
    const result = w.check(mode);
    assert.equal(verdictOf(result.out, "base-behind"), "warn");
    assert.match(result.out, /2 commit\(s\)/);
  });
}

test("base-behind: an up-to-date base passes", () => {
  const w = world();
  w.task();
  assert.equal(verdictOf(w.check("ship").out, "base-behind"), "ok");
});

test("base: baseByRepo wins over base", () => {
  const w = world({
    kit: {
      rules: {
        git: { pr: { base: "develop", baseByRepo: { alpha: "feat/x" } } },
      },
    },
  });
  w.task();
  const result = w.check("ship");
  assert.match(result.out, /ok base: feat\/x/);
  assert.equal(verdictOf(result.out, "branch"), "refuse");
});

test("base: the configured base is used without origin/HEAD", () => {
  const w = world({ kit: { rules: { git: { pr: { base: "main" } } } } });
  w.task();
  w.git("remote", "set-head", "origin", "-d");
  assert.match(w.check("ship").out, /ok base: main/);
});

test("base: an empty base with no origin/HEAD refuses naming the key", () => {
  const w = world();
  w.task();
  w.git("remote", "set-head", "origin", "-d");
  const result = w.check("draft");
  assert.equal(verdictOf(result.out, "base"), "refuse");
  assert.match(result.out, /run git fetch|which of these/);
  assert.equal(verdictOf(w.check("checkpoint").out, "base"), "warn");
});

const UNCLEAR = [
  ["a develop branch beside the default", "develop", {}, "refuse"],
  ["a dev branch beside the default", "dev", {}, "refuse"],
  ["another branch only", "topic", {}, "ok"],
  ["a saved branch", "develop", { baseByRepo: { alpha: "main" } }, "ok"],
  ["an empty saved branch", "develop", { base: "" }, "refuse"],
];
for (const [name, branch, pr, verdict] of UNCLEAR) {
  test(`base: ${name} is ${verdict} for a ship`, () => {
    const w = world({ kit: { rules: { git: { pr } } } });
    w.git("push", "-q", "origin", `main:${branch}`);
    w.task();
    const result = w.check("ship");
    assert.equal(verdictOf(result.out, "base"), verdict, result.out);
    assert.equal(
      new RegExp(`goes into: main, ${branch}, then`).test(result.out),
      verdict === "refuse",
    );
    assert.equal(verdictOf(w.check("checkpoint").out, "base"), "ok");
    const named = w.check("ship", { extra: ["--base", branch] });
    assert.equal(verdictOf(named.out, "base"), "ok");
  });
}

test("base: a commit needs no pull request branch", () => {
  const w = world();
  w.git("push", "-q", "origin", "main:develop");
  w.task();
  w.put("MSG", "feat: x\n");
  const argv = ["check", "alpha", "--for", "commit", "--message-file"];
  const result = w.run([...argv, join(w.name, "MSG")]);
  assert.equal(result.code, 0, result.out);
  assert.equal(verdictOf(result.out, "base"), null);
  const onMain = w.run([...argv, join(w.name, "MSG"), "--on", "main"]);
  assert.equal(onMain.code, 0, onMain.out);
});

const BASE_FILE = [".agents", "state", "ship", "alpha", "BASE"];
const AS_LAST = /ok base: develop \(as last time\)/;

function answered({ pr, mode = "ship", branches = ["develop"] } = {}) {
  const w = world({ kit: { rules: { git: { pr } } } });
  for (const name of branches) w.git("push", "-q", "origin", `main:${name}`);
  w.task();
  const first = w.check(mode, { extra: ["--base", "develop"] });
  return { w, first, file: join(w.workspace, ...BASE_FILE) };
}

for (const mode of ["ship", "draft"]) {
  test(`base: the branch passed to a ${mode} check is used next time`, () => {
    const { w } = answered({ mode });
    for (const next of ["ship", "draft", "push"]) {
      const result = w.check(next);
      assert.match(result.out, AS_LAST);
      assert.equal(result.code, 0, result.out);
    }
    assert.doesNotMatch(w.check("checkpoint").out, AS_LAST);
  });
}

const NOT_KEPT = [
  ["a push check", { mode: "push" }],
  ["a checkpoint check", { mode: "checkpoint" }],
  ["a saved setting", { pr: { base: "main" } }],
  ["a repo with one clear branch", { branches: [] }],
];
for (const [name, options] of NOT_KEPT) {
  test(`base: ${name} remembers nothing`, () => {
    assert.equal(existsSync(answered(options).file), false);
  });
}

test("base: a refused check remembers nothing", () => {
  const w = world();
  w.git("push", "-q", "origin", "main:develop");
  const result = w.check("ship", { extra: ["--base", "develop"] });
  assert.equal(result.code, 1);
  assert.equal(existsSync(join(w.workspace, ...BASE_FILE)), false);
});

test("base: a saved setting beats the remembered branch", () => {
  const { w } = answered();
  const saved = { rules: { git: { pr: { base: "main" } } } };
  writeFileSync(
    join(w.workspace, ".agents", "kit.json"),
    JSON.stringify(saved),
  );
  assert.match(w.check("ship").out, /ok base: main\n/);
});

test("base: a remembered branch the remote dropped is asked again", () => {
  const { w } = answered({ branches: ["develop", "dev"] });
  w.git("push", "-q", "origin", "--delete", "develop");
  const result = w.check("ship");
  assert.equal(verdictOf(result.out, "base"), "refuse", result.out);
});

test("base: the remembered branch itself is asked where it goes", () => {
  const { w } = answered();
  w.git("switch", "-q", "develop");
  const { out } = w.check("ship");
  assert.equal(verdictOf(out, "base"), "refuse", out);
  assert.match(out, /main/);
});

test(
  "base: a linked state file is neither read nor written",
  posixOnly("links"),
  () => {
    const { w, file } = answered();
    const outside = join(makeTempDir("mca-outside-"), "kept");
    writeFileSync(outside, "develop\n");
    rmSync(file);
    symlinkSync(outside, file);
    assert.equal(verdictOf(w.check("ship").out, "base"), "refuse");
    w.check("ship", { extra: ["--base", "dev"] });
    assert.equal(readFileSync(outside, "utf8"), "develop\n");
  },
);

test("base: a direct branch repo on its default is never asked", () => {
  const w = world({
    kit: { rules: { git: { directBranchRepos: ["alpha"] } } },
  });
  w.git("push", "-q", "origin", "main:develop");
  assert.equal(verdictOf(w.check("ship").out, "base"), "ok");
});

test("base: a --base flag wins over the kit", () => {
  const w = world({ kit: { rules: { git: { pr: { base: "develop" } } } } });
  w.task();
  assert.match(
    w.check("ship", { extra: ["--base", "main"] }).out,
    /ok base: main/,
  );
});

test("comments: a comment in the change refuses ship and warns draft and checkpoint", () => {
  const w = world();
  w.task();
  w.put("src/a.mjs", `export const a = 1;\n${"/".repeat(2)} narrates\n`);
  assert.equal(verdictOf(w.check("ship").out, "comments"), "refuse");
  assert.equal(verdictOf(w.check("draft").out, "comments"), "warn");
  assert.equal(verdictOf(w.check("checkpoint").out, "comments"), "warn");
});

test("comments: the check is skipped when the comments gate is off", () => {
  const w = world({ kit: { gates: { comments: { enabled: false } } } });
  w.task();
  w.put("src/a.mjs", `export const a = 1;\n${"/".repeat(2)} narrates\n`);
  assert.equal(verdictOf(w.check("ship").out, "comments"), "ok");
});

test("a repo given from inside itself resolves", () => {
  const w = world();
  w.task();
  const result = w.run(["check", ".", "--for", "checkpoint"], { cwd: w.repo });
  assert.equal(result.code, 0, result.out + result.err);
});

test("usage: the workspace itself, an outside repo and a non-git folder exit 2", () => {
  const w = world();
  const outside = makeTempDir("mca-outside-");
  execFileSync("git", ["init", "-q", outside]);
  mkdirSync(join(w.workspace, "plain"));
  for (const target of [".", w.workspace, outside, "plain", "missing"]) {
    const result = w.check("ship", { target });
    assert.equal(result.code, 2, `${target}: ${result.out}${result.err}`);
    assert.match(result.err, /Usage:/);
  }
});

test("usage: a linked repo folder exits 2", posixOnly("symlink"), () => {
  const w = world();
  symlinkSync(w.repo, join(w.workspace, "linked"));
  assert.equal(w.check("ship", { target: "linked" }).code, 2);
});

test(
  "usage: a folder inside a linked folder exits 2",
  posixOnly("symlink"),
  () => {
    const w = world();
    mkdirSync(join(w.workspace, "real"));
    symlinkSync(join(w.workspace, "real"), join(w.workspace, "hop"));
    assert.equal(w.check("ship", { target: "hop/alpha" }).code, 2);
  },
);

const usageCases = [
  ["no --for", ["check", "alpha"]],
  ["a mode the helper does not know", ["check", "alpha", "--for", "bogus"]],
  ["commit without a message file", ["check", "alpha", "--for", "commit"]],
  [
    "a message file with another mode",
    ["check", "alpha", "--for", "ship", "--message-file", "m.txt"],
  ],
  ["a bad base", ["check", "alpha", "--for", "ship", "--base", "--x"]],
  ["a base with dots", ["check", "alpha", "--for", "ship", "--base", "a..b"]],
  ["no repo", ["check", "--for", "ship"]],
  ["an unknown action", ["push", "alpha"]],
  ["no action", []],
];

for (const [label, argv] of usageCases) {
  test(`usage: ${label} exits 2`, () => {
    const w = world();
    assert.equal(w.run(argv).code, 2);
  });
}

test("the helper only reads: nothing changes in the repo or its remote", () => {
  const w = world();
  w.task();
  w.put("a.txt", "x\n");
  const before = [w.git("status", "--porcelain"), w.git("rev-parse", "HEAD")];
  const remoteBefore = gitIn(w.remote, "for-each-ref");
  for (const mode of MODES) w.check(mode);
  assert.deepEqual(
    [w.git("status", "--porcelain"), w.git("rev-parse", "HEAD")],
    before,
  );
  assert.equal(gitIn(w.remote, "for-each-ref"), remoteBefore);
});

test("redact: a line holding a token is withheld, the others are cut clean", () => {
  const w = world();
  const dir = join(w.workspace, ".agents", "state", "ship", "alpha");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "CHECKS.txt"),
    `pnpm test → failed at a.test.mjs:3\npnpm lint → token ${TOKEN}\n\npnpm x → \u001b[31mred\n`,
  );
  const result = w.run(["redact", ".agents/state/ship/alpha/CHECKS.txt"]);
  assert.equal(result.code, 0, result.err);
  const lines = result.out.trimEnd().split("\n");
  assert.equal(lines.length, 3);
  assert.equal(lines[0], "pnpm test → failed at a.test.mjs:3");
  assert.equal(lines[1], "(line withheld: looks like a secret)");
  assert.ok(!result.out.includes("a1B2"));
  assert.ok(!result.out.includes("\u001b"));
  assert.equal(lines[2], "pnpm x \u2192 [31mred");
});

test("redact: a file outside the workspace or over 64 KiB exits 2", () => {
  const w = world();
  const outside = makeTempDir("mca-redact-");
  writeFileSync(join(outside, "x.txt"), "a\n");
  const big = join(w.workspace, "big.txt");
  writeFileSync(big, "x\n".repeat(40000));
  assert.equal(w.run(["redact", join(outside, "x.txt")]).code, 2);
  assert.equal(w.run(["redact", "big.txt"]).code, 2);
  assert.equal(w.run(["redact", "missing.txt"]).code, 2);
});

function runCommitCheck(w, message, { file = "alpha/MSG.txt" } = {}) {
  w.put("MSG.txt", message);
  return w.check("commit", { extra: ["--message-file", file] });
}

const commitRows = [
  [
    "a good header",
    "feat: add x\n",
    "ok",
    /ok commit: follows the kit's template/,
  ],
  [
    "a bad header",
    "Feat: add x.\n",
    "refuse",
    /refuse commit: type-enum[\s\S]*fixed example: feat: add x[\s\S]*type-case/,
  ],
  ["no type", "update stuff\n", "refuse", /refuse commit: type-/],
  [
    "a body warning only",
    "feat: add x\nbody\n",
    "warn",
    /warn commit: body-leading-blank/,
  ],
  [
    "an AI trailer",
    "feat: x\n\nCo-authored-by: Claude <noreply@anthropic.com>\n",
    "refuse",
    /no-ai-attribution/,
  ],
  [
    "a human co-author",
    "feat: x\n\nCo-authored-by: Sam <sam@example.com>\n",
    "ok",
    /ok commit/,
  ],
  ["a merge header", "Merge branch 'a' into b\n", "ok", /ok commit/],
  ["a PR title line", "Feat: Add the thing.", "refuse", /type-case/],
];

for (const [label, message, expected, pattern] of commitRows) {
  test(`commit check: ${label} is ${expected}`, () => {
    const w = world();
    const result = runCommitCheck(w, message);
    assert.equal(verdictOf(result.out, "commit"), expected, result.out);
    assert.match(result.out, pattern);
    assert.equal(result.code, expected === "refuse" ? 1 : 0);
  });
}

test("commit check: a repo's own static config wins over the template", () => {
  const w = world();
  w.put(
    ".commitlintrc.json",
    JSON.stringify({ rules: { "type-enum": [2, "always", ["feat"]] } }),
  );
  assert.equal(
    verdictOf(runCommitCheck(w, "fix: x\n").out, "commit"),
    "refuse",
  );
  assert.match(
    runCommitCheck(w, "fix: x\n").out,
    /rules from alpha\/\.commitlintrc\.json/,
  );
  assert.equal(verdictOf(runCommitCheck(w, "feat: x\n").out, "commit"), "ok");
});

test("commit check: a bad commitRules entry is a warning, the rest applies", () => {
  const w = world({ kit: { rules: { git: { commitRules: { nope: [2] } } } } });
  const result = runCommitCheck(w, "feat: x\n");
  assert.match(
    result.out,
    /warn commit: rules\.git\.commitRules\.nope is not a valid rule/,
  );
  assert.match(result.out, /ok commit/);
});

const stub = (body) =>
  `const fs = require("node:fs");\nconst args = process.argv.slice(2);\n${body}\n`;
const STUB_FAIL = stub(
  'console.log("subject may not be empty [subject-empty]");\nconsole.log("edit " + fs.readFileSync(args[args.indexOf("--edit") + 1], "utf8").trim() + " cwd " + args[args.indexOf("--cwd") + 1]);\nprocess.exit(1);',
);
const STUB_PASS = stub("process.exit(0);");

function codeWorld(cli) {
  const w = world();
  w.put("commitlint.config.js", "module.exports = {};");
  w.put(".gitignore", "node_modules/\n");
  if (cli !== null) w.put("node_modules/@commitlint/cli/cli.js", cli);
  return w;
}

test("commit check: a code config runs the repo's installed commitlint", () => {
  const w = codeWorld(STUB_FAIL);
  const result = runCommitCheck(w, "anything goes\n");
  assert.equal(result.code, 1);
  assert.match(
    result.out,
    /refuse commit: subject may not be empty \[subject-empty\]/,
  );
  assert.match(result.out, /\s{2}edit anything goes cwd .*alpha/);
});

const MARKER_CLI = (marker) =>
  stub(`fs.writeFileSync(${JSON.stringify(marker)}, "ran");\nprocess.exit(0);`);

for (const [name, setup] of [
  [
    "a tracked cli.js",
    (w) => {
      w.git("add", "-f", "node_modules/@commitlint/cli/cli.js");
    },
  ],
  [
    "node_modules that is not ignored",
    (w) => {
      w.put(".gitignore", "other/\n");
    },
  ],
]) {
  test(`commit check: a repo that commits its own node_modules is refused (${name})`, () => {
    const marker = join(makeTempDir("mca-marker-"), "ran.txt");
    const w = codeWorld(MARKER_CLI(marker));
    setup(w);
    const result = runCommitCheck(w, "anything goes\n");
    assert.equal(result.code, 1);
    assert.match(
      result.out,
      /refuse commit: alpha commits its own node_modules; commitlint not run — ask the owner/,
    );
    assert.equal(existsSync(marker), false);
  });
}

test("commit check: a passing repo commitlint is ok", () => {
  const w = codeWorld(STUB_PASS);
  const result = runCommitCheck(w, "anything goes\n");
  assert.equal(result.code, 0);
  assert.match(result.out, /ok commit: checked by the repo's commitlint/);
});

test("commit check: a code config with commitlint not installed warns and still checks AI lines", () => {
  const w = codeWorld(null);
  const warned = runCommitCheck(w, "anything goes\n");
  assert.equal(warned.code, 0);
  assert.match(
    warned.out,
    /warn commit: alpha\/commitlint\.config\.js is code and commitlint is not installed/,
  );
  const refused = runCommitCheck(
    w,
    "x\n\nCo-authored-by: Claude <noreply@anthropic.com>\n",
  );
  assert.equal(refused.code, 1);
  assert.match(refused.out, /no-ai-attribution/);
});

test(
  "commit check: an installed commitlint reached through a link inside the repo runs",
  posixOnly("symlink"),
  () => {
    const w = codeWorld(null);
    w.put("store/cli.js", STUB_PASS);
    mkdirSync(join(w.repo, "node_modules", "@commitlint"), { recursive: true });
    symlinkSync(
      join(w.repo, "store"),
      join(w.repo, "node_modules", "@commitlint", "cli"),
    );
    assert.match(
      runCommitCheck(w, "x\n").out,
      /ok commit: checked by the repo's commitlint/,
    );
  },
);

test(
  "commit check: a commitlint link that leaves the repo is not run",
  posixOnly("symlink"),
  () => {
    const w = codeWorld(null);
    const outside = makeTempDir("mca-outside-cli-");
    writeFileSync(join(outside, "cli.js"), STUB_FAIL);
    mkdirSync(join(w.repo, "node_modules", "@commitlint"), { recursive: true });
    symlinkSync(outside, join(w.repo, "node_modules", "@commitlint", "cli"));
    const result = runCommitCheck(w, "x\n");
    assert.equal(result.code, 0);
    assert.match(result.out, /warn commit: .*not installed/);
  },
);

test("commit check: a repo commitlint that hangs is refused after the timeout", () => {
  const w = codeWorld(stub("setTimeout(() => {}, 60000);"));
  w.put("MSG.txt", "x\n");
  const checks = commitCheckOf({
    repo: { dir: w.repo, key: "alpha" },
    kit: {},
    text: "x\n",
    messageFile: join(w.repo, "MSG.txt"),
    timeoutMs: 400,
  });
  assert.equal(checks[0].verdict, "refuse");
  assert.match(checks[0].detail, /did not finish in 0 s/);
});

test(
  "commit check: a message file outside the workspace, a FIFO and a big file exit 2",
  posixOnly("mkfifo"),
  () => {
    const w = world();
    const outside = makeTempDir("mca-outside-msg-");
    writeFileSync(join(outside, "m.txt"), "feat: x\n");
    execFileSync("mkfifo", [join(w.repo, "pipe.txt")]);
    w.put("big.txt", "x".repeat(65 * 1024));
    for (const file of [
      join(outside, "m.txt"),
      "alpha/pipe.txt",
      "alpha/big.txt",
      "alpha/missing.txt",
    ]) {
      const result = w.check("commit", { extra: ["--message-file", file] });
      assert.equal(result.code, 2, file);
    }
  },
);

test("messages: a repo's static config decides which unpushed commits refuse", () => {
  const w = world();
  w.put(
    ".commitlintrc.json",
    JSON.stringify({ rules: { "type-enum": [2, "always", ["feat", "fix"]] } }),
  );
  w.task();
  w.commit("a.txt", "a\n", "chore: tidy");
  const result = w.check("push");
  assert.equal(verdictOf(result.out, "messages"), "refuse", result.out);
  assert.match(result.out, /type-enum/);
});

test("messages: a code config checks only the AI lines", () => {
  const w = world();
  w.put("commitlint.config.js", "module.exports = {};");
  w.task();
  w.commit("a.txt", "a\n", "anything");
  assert.equal(verdictOf(w.check("push").out, "messages"), "ok");
});
