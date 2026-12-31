import { afterEach, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { runSwarmCommand } from "../../payload/core/lib/swarm/cli.mjs";
import { agentLimit } from "../../payload/core/lib/swarm/max.mjs";
import { gitIn, makeGitWorld, putFile } from "../helpers/git-world.mjs";

const START = ".agents/state/swarm/job.snapshot.json";

let world;

function commitAll(repo, message = "chore: more") {
  gitIn(repo, "add", "-A");
  gitIn(repo, "commit", "-q", "-m", message);
}

function addRepo(name, { commit = true } = {}) {
  const repo = join(world.workspace, name);
  mkdirSync(repo);
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  if (commit) {
    putFile(repo, "README.md", "hello\n");
    commitAll(repo, "chore: init");
  }
  return repo;
}

function swarm(...argv) {
  const out = [];
  const err = [];
  const code = runSwarmCommand([...argv, "--workspace", world.workspace], {
    write: (text) => out.push(text),
    writeErr: (text) => err.push(text),
  });
  return { code, out: out.join(""), err: err.join("") };
}

function writeList(list) {
  const text = typeof list === "string" ? list : JSON.stringify(list);
  putFile(world.workspace, ".agents/state/swarm/job.json", text);
}

const part = (name, touches, repo = "alpha") => ({ name, repo, touches });
const one = (touches, repo) => ({ parts: [part("one", [touches], repo)] });
const two = (a, b) => ({
  parts: [part("first", [a]), part("second", [b])],
});

function begin(list) {
  writeList(list);
  const done = swarm("start", "job");
  assert.equal(done.code, 0, done.err);
  return done;
}

const started = () => existsSync(join(world.workspace, START));
const lines = (text) => text.split("\n");

describe("swarm", () => {
  beforeEach(() => {
    world = makeGitWorld();
    for (const rel of ["src/orders/list.js", "src/mail/send.js", "old.js"]) {
      world.put(rel, `${rel}\n`);
    }
    commitAll(world.repo);
  });

  afterEach(() => world.cleanup());

  const OVERLAPS = [
    ["the same file", "src/a.js", "src/a.js"],
    ["a folder and a file in it", "src/orders/**", "src/orders/list.js"],
    ["a file and its folder", "src/orders/new.js", "src/**"],
    ["a folder in a folder", "src/**", "src/orders/**"],
    ["another letter case", "src/Orders/list.js", "SRC/orders/**"],
  ];
  for (const [name, a, b] of OVERLAPS) {
    test(`${name} is refused and both parts are named`, () => {
      writeList(two(a, b));
      const done = swarm("start", "job");
      assert.equal(done.code, 1);
      assert.match(done.err, /refused: parts "first" and "second" overlap/);
      assert.equal(started(), false);
    });
  }

  test(
    "two roads to one file through a link are refused",
    { skip: process.platform === "win32" },
    () => {
      symlinkSync("src/orders", join(world.repo, "shortcut"));
      writeList(two("shortcut/list.js", "src/orders/**"));
      assert.match(swarm("start", "job").err, /overlap/);
    },
  );

  const APART = [
    ["names that only start alike", two("src/order/**", "src/orders/**")],
    [
      "the same path in two repos",
      {
        parts: [
          part("first", ["README.md"]),
          part("second", ["README.md"], "beta"),
        ],
      },
    ],
  ];
  for (const [name, list] of APART) {
    test(`${name} is fine`, () => {
      addRepo("beta");
      assert.match(begin(list).out, /ok: 2 parts, at most 4 agents at once/);
    });
  }

  const BAD = [
    ["no parts", { parts: [] }, /"parts" list/],
    ["a broken file", "{ nope", /"parts" list/],
    ["a part with no name", { parts: [{ repo: "alpha" }] }, /needs a "name"/],
    ["a part with no list", { parts: [part("one", [])] }, /"touches"/],
    ["an unknown repo", one("a.js", "gamma"), /not a git repository/],
    ["a path going up", one("../other/a.js"), /must be a file in the repo/],
    ["an absolute path", one("/etc/hosts"), /must be a file in the repo/],
    ["a wildcard", one("src/*.js"), /must be a file in the repo/],
    ["the whole repo", one("**"), /must be a file in the repo/],
    ["a folder written as a file", one("src/orders"), /is a folder; write/],
    ["a file written as a folder", one("old.js/**"), /is a file, not a folder/],
    [
      "two parts with one name",
      { parts: [part("one", ["a.js"]), part("One", ["b.js"])] },
      /two parts are named/,
    ],
    ["a repo without commits", one("a.js", "empty"), /no commits yet/],
  ];
  for (const [name, list, why] of BAD) {
    test(`${name} gives a reason and records nothing`, () => {
      addRepo("empty", { commit: false });
      writeList(list);
      const done = swarm("start", "job");
      assert.equal(done.code, 1);
      assert.match(done.err, why);
      assert.equal(started(), false);
    });
  }

  test(
    "a link that leaves the repo is refused",
    { skip: process.platform === "win32" },
    () => {
      symlinkSync(world.remote, join(world.repo, "away"));
      writeList(one("away/a.js"));
      assert.match(swarm("start", "job").err, /leaves the repo/);
    },
  );

  const NOT_STARTED = [
    ["a missing list file", ["start", "job"], 1, /no list file/],
    ["a check with no start", ["check", "job"], 1, /run swarm start first/],
    ["a topic that is a path", ["start", "../job"], 2, /^Usage: /],
    ["an unknown action", ["stop", "job"], 2, /^Usage: /],
  ];
  for (const [name, argv, code, why] of NOT_STARTED) {
    test(`${name} exits ${code}`, () => {
      const done = swarm(...argv);
      assert.equal(done.code, code);
      assert.match(done.err, why);
    });
  }

  const PARTS = {
    parts: [
      part("orders", ["src/orders/**"]),
      part("mail", ["src/mail/send.js", "old.js", "moved.js"]),
    ],
  };

  test("new, changed, deleted and renamed files land under their part", () => {
    begin(PARTS);
    world.put("src/orders/list.js", "changed\n");
    world.put("src/orders/new.js", "new\n");
    rmSync(join(world.repo, "src/mail/send.js"));
    world.git("mv", "old.js", "moved.js");
    const done = swarm("check", "job");
    assert.equal(done.code, 0, done.out);
    assert.deepEqual(lines(done.out).slice(1, 8), [
      "  orders (alpha): 2 changed files",
      "    src/orders/list.js",
      "    src/orders/new.js",
      "  mail (alpha): 3 changed files",
      "    moved.js",
      "    old.js",
      "    src/mail/send.js",
    ]);
  });

  const STRAYS = [
    ["a new file", () => world.put("stray.js", "x\n"), /alpha: stray\.js/],
    [
      "a rename to a name off the list",
      () => world.git("mv", "old.js", "elsewhere.js"),
      /alpha: elsewhere\.js/,
    ],
    [
      "a new branch",
      () => world.git("switch", "-q", "-c", "other"),
      /the branch was main and is now other/,
    ],
    [
      "a new commit",
      () => world.git("commit", "-q", "--allow-empty", "-m", "chore: x"),
      /the last commit moved/,
    ],
  ];
  for (const [name, act, why] of STRAYS) {
    test(`${name} fails the check`, () => {
      begin(PARTS);
      act();
      const done = swarm("check", "job");
      assert.equal(done.code, 1, done.out);
      assert.match(done.out, why);
      assert.match(done.out, /Nothing was undone/);
    });
  }

  const EARLIER = [
    ["left alone", () => {}, 0],
    ["changed again", () => world.put("notes.txt", "more\n"), 1],
    ["removed", () => rmSync(join(world.repo, "notes.txt")), 1],
    ["put back to clean", () => world.put("README.md", "hello\n"), 1],
    [
      "renamed by hand",
      () =>
        renameSync(join(world.repo, "notes.txt"), join(world.repo, "n.txt")),
      1,
    ],
  ];
  for (const [name, act, code] of EARLIER) {
    test(`earlier uncommitted work ${name} exits ${code}`, () => {
      world.put("notes.txt", "mine\n");
      world.put("README.md", "edited before\n");
      begin(PARTS);
      act();
      const done = swarm("check", "job");
      assert.equal(done.code, code, done.out);
    });
  }

  const LIMITS = [
    ["the default", {}, undefined, 4, null],
    ["a missing setting", null, undefined, 4, null],
    ["the owner's setting", { maxAgents: 6 }, undefined, 6, null],
    ["a number for this task", { maxAgents: 2 }, 6, 6, null],
    ["a task number above 16", {}, 17, 16, /using 16/],
    ["a setting above 16", { maxAgents: 40 }, undefined, 16, /using 16/],
    ["zero", {}, 0, 4, /using 4/],
    ["one", { maxAgents: 1 }, undefined, 4, /using 4/],
    ["a word", { maxAgents: "many" }, undefined, 4, /using 4/],
    ["a fraction", {}, 2.5, 4, /using 4/],
    ["one for this task", { maxAgents: 2 }, 1, 2, /using 2/],
    ["a word for this task", { maxAgents: 8 }, "many", 8, /using 8/],
  ];
  for (const [name, workflow, said, max, note] of LIMITS) {
    test(`max: ${name} is ${max}`, () => {
      const limit = agentLimit({ rules: { workflow } }, said);
      assert.equal(limit.max, max);
      if (note === null) assert.equal(limit.note, null);
      else assert.match(limit.note, note);
    });
  }

  function addSubmodule(path) {
    const inner = addRepo("library");
    world.git(
      "-c",
      "protocol.file.allow=always",
      "submodule",
      "--quiet",
      "add",
      inner,
      path,
    );
    commitAll(world.repo);
  }

  function addNested(path) {
    const dir = join(world.repo, path);
    mkdirSync(dir, { recursive: true });
    execFileSync("git", ["init", "-q", "-b", "main", dir]);
    putFile(dir, "README.md", "hello\n");
    commitAll(dir, "chore: init");
  }

  const INNER = [
    ["a submodule", addSubmodule],
    ["an untracked nested repo", addNested],
  ];
  const REACHES = [
    ["a file in", "vendor/lib/a.js"],
    ["a folder of", "vendor/lib/**"],
    ["a folder around", "vendor/**"],
  ];
  for (const [kind, add] of INNER) {
    for (const [how, touch] of REACHES) {
      test(`${how} ${kind} is refused`, () => {
        add("vendor/lib");
        writeList(one(touch));
        const done = swarm("start", "job");
        assert.equal(done.code, 1, done.out);
        assert.match(done.err, /"alpha\/vendor\/lib", a repo of its own/);
        assert.equal(started(), false);
      });
    }

    test(`${kind} is named as not checked by start and check`, () => {
      add("vendor/lib");
      const unchecked = /Not checked, repos of their own: alpha\/vendor\/lib\./;
      assert.match(begin(one("a.js")).out, unchecked);
      assert.match(swarm("check", "job").out, unchecked);
    });

    test(`${kind} listed as its own repo is checked`, () => {
      add("vendor/lib");
      const list = {
        parts: [
          part("outer", ["a.js"]),
          part("inner", ["README.md"], "alpha/vendor/lib"),
        ],
      };
      assert.doesNotMatch(begin(list).out, /repos of their own/);
      world.put("vendor/lib/stray.js", "x\n");
      const done = swarm("check", "job");
      assert.equal(done.code, 1, done.out);
      assert.match(done.out, /alpha\/vendor\/lib: stray\.js/);
    });
  }

  function addLink(target, path) {
    symlinkSync(target, join(world.repo, path));
    world.git("add", path);
    world.git("commit", "-q", "-m", "chore: link");
  }

  const LINKED = [
    ["to a folder", "../orders", "src/orders/**"],
    ["to a file", "../orders/list.js", "src/orders/list.js"],
  ];
  for (const [name, target, other] of LINKED) {
    test(
      `a link ${name} inside a listed folder counts as that part's`,
      { skip: process.platform === "win32" },
      () => {
        world.put("src/orders/list.js", "a\n");
        world.put("src/mail/send.js", "b\n");
        commitAll(world.repo);
        addLink(target, "src/mail/shared");
        writeList(two("src/mail/**", other));
        assert.match(swarm("start", "job").err, /overlap/);
        begin(one("src/mail/**"));
        world.put("src/orders/list.js", "changed\n");
        assert.equal(swarm("check", "job").code, 0);
      },
    );
  }

  test(
    "a tracked file turned into a link counts as its target before it is staged",
    { skip: process.platform === "win32" },
    () => {
      world.put("src/orders/list.js", "a\n");
      world.put("src/mail/shared", "b\n");
      commitAll(world.repo);
      rmSync(join(world.repo, "src/mail/shared"));
      symlinkSync("../orders", join(world.repo, "src/mail/shared"));
      writeList(two("src/mail/**", "src/orders/**"));
      assert.match(swarm("start", "job").err, /overlap/);
    },
  );

  const BAD_LINKS = [
    ["that leaves the repo", () => world.remote, /leaves the repo/],
    ["that is broken", () => "nowhere", /broken link/],
  ];
  for (const [name, target, why] of BAD_LINKS) {
    test(
      `a link ${name} inside a listed folder is refused`,
      { skip: process.platform === "win32" },
      () => {
        world.put("src/a.js", "a\n");
        addLink(target(), "src/away");
        writeList(one("src/**"));
        assert.match(swarm("start", "job").err, why);
        assert.equal(started(), false);
      },
    );
  }

  test("a snapshot that is a hard link is replaced, not written through", () => {
    const victim = join(world.workspace, "victim.txt");
    writeFileSync(victim, "keep");
    mkdirSync(join(world.workspace, ".agents/state/swarm"), {
      recursive: true,
    });
    linkSync(victim, join(world.workspace, START));
    begin(one("a.js"));
    assert.equal(readFileSync(victim, "utf8"), "keep");
    assert.equal(swarm("check", "job").code, 0);
  });

  const BAD_FOLDERS = [
    ["outside the workspace", () => world.remote],
    ["that climbs out", () => `${world.workspace}/alpha/../..`],
    ["that is no text", () => 5],
  ];
  for (const [name, folder] of BAD_FOLDERS) {
    test(`a recorded folder ${name} is refused by check`, () => {
      begin(one("a.js"));
      const file = join(world.workspace, START);
      const record = JSON.parse(readFileSync(file, "utf8"));
      record.repos[0].dir = folder();
      writeFileSync(file, JSON.stringify(record));
      const done = swarm("check", "job");
      assert.equal(done.code, 1);
      assert.match(done.err, /outside the workspace/);
    });
  }

  test("start prints the own setting, a task number and the note", () => {
    writeFileSync(
      join(world.workspace, ".agents/kit.json"),
      JSON.stringify({ schema: 1, rules: { workflow: { maxAgents: 3 } } }),
    );
    assert.match(begin(one("a.js")).out, /1 part, at most 3 agents/);
    const said = begin({ ...one("a.js"), max: 20 });
    assert.match(said.out, /note: .*using 16\nok: 1 part, at most 16 agents/);
  });
});
