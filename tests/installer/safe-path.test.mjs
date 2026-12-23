import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { listTree, treeHash } from "../../payload/core/lib/digest.mjs";
import {
  REQUESTS,
  kitOwnedProblems,
  resolveInWorkspace,
} from "../../payload/core/lib/safe-path.mjs";
import { createConfinement } from "../../src/installer/confine.mjs";
import { copyTree } from "../../src/installer/links.mjs";
import { posixOnly } from "../helpers/platform.mjs";
import { makeSandbox } from "../helpers/installer-fixture.mjs";

let box;

beforeEach(() => {
  box = makeSandbox();
  box.mkdir("ws", "real");
  box.write("ws/real/file.txt", "x");
  box.mkdir("outside");
});

afterEach(() => box.cleanup());

const resolveCases = [
  ["a missing path", [], "new/deep/file.txt", {}, null],
  ["an ordinary file", [], "real/file.txt", {}, null],
  [
    "a link as an ancestor",
    [["lnk", "real"]],
    "lnk/file.txt",
    {},
    "LINK_IN_PATH",
  ],
  [
    "a link as an ancestor with leaf self",
    [["lnk", "real"]],
    "lnk/file.txt",
    { leaf: "self" },
    "LINK_IN_PATH",
  ],
  [
    "a link leaf with leaf self",
    [["lnk", "real"]],
    "lnk",
    { leaf: "self" },
    null,
  ],
  ["a link leaf into the workspace", [["lnk", "real"]], "lnk", {}, null],
  [
    "a link leaf outside the workspace",
    [["lnk", "@outside"]],
    "lnk",
    {},
    "OUTSIDE_ROOTS",
  ],
  ["a dangling link leaf", [["lnk", "gone"]], "lnk", {}, "DANGLING_LINK"],
  [
    "a link leaf into a linked folder",
    [
      ["lnk", "hop/file.txt"],
      ["hop", "real"],
    ],
    "lnk",
    {},
    "LINK_IN_PATH",
  ],
  [
    "a loop of leaf links",
    [
      ["a", "b"],
      ["b", "a"],
    ],
    "a",
    {},
    "LINK_IN_PATH",
  ],
];

for (const [label, links, rel, options, code] of resolveCases) {
  test(`resolveInWorkspace: ${label}`, () => {
    for (const [name, target] of links) {
      const to = target === "@outside" ? box.path("outside") : target;
      symlinkSync(to, box.path("ws", name));
    }
    const run = () => resolveInWorkspace(box.path("ws"), rel, options);
    if (code === null) assert.ok(run().startsWith(box.path("ws")));
    else assert.throws(run, { code });
  });
}

test("the refusal names the link and the fix", () => {
  symlinkSync("real", box.path("ws", "lnk"));
  assert.throws(() => resolveInWorkspace(box.path("ws"), "lnk/file.txt"), {
    message: /^lnk is a symbolic link.*Replace it with a real folder/,
  });
});

const treeLinks = [
  ["a loop to the parent", [["loop", ".."]]],
  [
    "two loops to itself",
    [
      ["a", "."],
      ["b", "."],
    ],
  ],
  ["a link to a file", [["note", "file.txt"]]],
];

for (const [label, links] of treeLinks) {
  test(`listTree and treeHash never descend into links: ${label}`, () => {
    box.write("tree/file.txt", "x");
    const before = treeHash(box.path("tree"));
    for (const [name, target] of links) {
      symlinkSync(target, box.path("tree", name));
    }
    const listed = listTree(box.path("tree"));
    assert.equal(
      listed.filter((entry) => entry.link !== undefined).length,
      links.length,
    );
    assert.deepEqual(
      listed.filter((entry) => entry.link === undefined).map((e) => e.rel),
      ["file.txt"],
    );
    assert.notEqual(treeHash(box.path("tree")), before);
  });

  test(`copyTree refuses a tree with links and writes nothing: ${label}`, () => {
    box.write("tree/file.txt", "x");
    for (const [name, target] of links) {
      symlinkSync(target, box.path("tree", name));
    }
    const confinement = createConfinement({
      workspace: box.path("ws"),
      engine: box.path("engine"),
      childRepos: [],
    });
    assert.throws(() => copyTree(confinement, box.path("tree"), "copy"), {
      code: "LINK_IN_TREE",
    });
    assert.equal(existsSync(box.path("ws", "copy")), false);
  });
}

test("treeHash tells a link from a file with the same name", () => {
  box.write("one/entry", "->target");
  box.mkdir("two-dir");
  symlinkSync("target", box.path("two-dir", "entry"));
  assert.notEqual(treeHash(box.path("one")), treeHash(box.path("two-dir")));
});

test("listTree reports a link given as the root", () => {
  symlinkSync("real", box.path("ws", "lnk"));
  const listed = listTree(box.path("ws", "lnk"));
  assert.equal(listed.length, 1);
  assert.equal(listed[0].link, "real");
  assert.equal(join(box.path("ws"), "lnk"), listed[0].abs);
});

const LINKED_REQUESTS = [
  ["a linked request file", `${REQUESTS}/tracker-a.json`, "file"],
  ["a linked requests folder", REQUESTS, "dir"],
];

for (const [name, rel, type] of LINKED_REQUESTS) {
  test(`${name} is a kit-owned problem`, posixOnly("links"), () => {
    const box = makeSandbox();
    const outside = join(box.root, "outside");
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(outside, "file"), "{}");
    const ws = join(box.root, "ws");
    mkdirSync(join(ws, rel, ".."), { recursive: true });
    symlinkSync(
      type === "dir" ? outside : join(outside, "file"),
      join(ws, rel),
    );
    const problems = kitOwnedProblems(ws);
    assert.deepEqual(
      problems.map((problem) => problem.code),
      ["LINK_IN_PATH"],
    );
    assert.match(problems[0].message, /state\/requests/);
    box.cleanup();
  });
}
