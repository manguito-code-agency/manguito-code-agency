import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { releaseHash } from "../../scripts/release-hash.mjs";
import { posixOnly } from "../helpers/platform.mjs";

const SCRIPT = fileURLToPath(
  new URL("../../scripts/release.mjs", import.meta.url),
);
const CONFIG = [
  "user.name=t",
  "user.email=t@example.com",
  "commit.gpgsign=false",
  "tag.gpgsign=false",
  "core.autocrlf=false",
  "core.hooksPath=no-hooks",
].flatMap((entry) => ["-c", entry]);

const PINS = [
  { file: "install.sh", pattern: 'TAG="v{version}"' },
  { file: "README.md", pattern: "kit#v{version}" },
  { file: "README.md", pattern: "kit/v{version}/" },
];
const HISTORY = "Removed in 1.0.0. Known limitations in 1.0.0.";

const json = (value) => `${JSON.stringify(value, null, 2)}\n`;
const whatsNew = (version) =>
  `export const releaseRows = () => [{ version: "${version}", lines: ["new"] }];\n`;

const FILES = {
  "package.json": json({
    name: "kit",
    version: "1.0.0",
    files: ["src", "payload"],
  }),
  "install.sh": '#!/bin/sh\nTAG="v1.0.0"\n',
  "README.md": `npx kit#v1.0.0 init\nnpx kit#v1.0.0 update\nraw/kit/v1.0.0/x\n${HISTORY}\n`,
  "payload/core/releases.json": json({ schema: 1, releases: { "0.9.0": "a" } }),
  "src/installer/whats-new.mjs": whatsNew("1.1.0"),
  "scripts/release-pins.json": json(PINS),
};

const COMMITS = [
  ["feat(cli): add a thing"],
  ["fix: mend a thing"],
  ["docs: describe a thing"],
  ["feat!: drop a thing"],
  ["refactor: move", "BREAKING CHANGE: moved"],
  ["not conventional"],
];

let box;
let repo;

const git = (...args) =>
  execFileSync("git", ["-C", repo, ...CONFIG, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });

const read = (file) => readFileSync(join(repo, file), "utf8");

function write(file, text) {
  mkdirSync(dirname(join(repo, file)), { recursive: true });
  writeFileSync(join(repo, file), text);
}

function commit(...messages) {
  git("add", "-A");
  git(
    "commit",
    "--allow-empty",
    ...messages.flatMap((message) => ["-m", message]),
  );
}

function change(file, text) {
  write(file, text);
  commit("chore: change a fixture");
}

const run = (...args) =>
  spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: repo,
    encoding: "utf8",
    env: { ...process.env, TMPDIR: box, TMP: box, TEMP: box },
  });

const state = () => ({
  status: git("status", "--porcelain", "--untracked-files=all"),
  head: git("rev-parse", "HEAD"),
  refs: git("for-each-ref"),
});

beforeEach(() => {
  box = mkdtempSync(join(tmpdir(), "release-test-"));
  repo = join(box, "repo");
  mkdirSync(repo);
  git("init", "-b", "main");
  for (const [file, text] of Object.entries(FILES)) write(file, text);
  commit("chore: release 1.0.0");
  git("tag", "-a", "v1.0.0", "-m", "v1.0.0");
  for (const messages of COMMITS) commit(...messages);
});

afterEach(() => rmSync(box, { recursive: true, force: true }));

describe("a release", () => {
  test("moves the version, every pin and the previous fingerprint", () => {
    const before = state();
    const result = run("1.1.0");
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(read("package.json")).version, "1.1.0");
    assert.equal(read("install.sh"), '#!/bin/sh\nTAG="v1.1.0"\n');
    assert.equal(
      read("README.md"),
      `npx kit#v1.1.0 init\nnpx kit#v1.1.0 update\nraw/kit/v1.1.0/x\n${HISTORY}\n`,
    );
    assert.deepEqual(JSON.parse(read("payload/core/releases.json")).releases, {
      "0.9.0": "a",
      "1.0.0": releaseHash("v1.0.0", repo).hash,
    });
    assert.equal(state().head, before.head);
    assert.equal(state().refs, before.refs);
    assert.equal(git("diff", "--cached"), "");
    assert.match(result.stdout, /README\.md: 2 x kit#v\{version\}/);
    assert.match(result.stdout, /^ {2}README\.md:4$/m);
  });

  test("prints the commands and drafts notes by commit type", () => {
    const { stdout } = run("1.1.0");
    const notes = /^Draft notes: (.+)$/m.exec(stdout)[1];
    const commands = stdout.slice(stdout.indexOf("  git add")).trimEnd();
    assert.deepEqual(commands.split("\n"), [
      "  git add -u",
      '  git commit -m "chore: release 1.1.0"',
      "  git push origin HEAD",
      "",
      "Then, once CI is green on that commit:",
      "  git tag -a v1.1.0 -m v1.1.0",
      "  git push origin v1.1.0",
      `  gh release create v1.1.0 --verify-tag --title v1.1.0 --notes-file '${notes}'`,
    ]);
    const lines = readFileSync(notes, "utf8")
      .replace(/ \([0-9a-f]+\)$/gm, "")
      .split("\n")
      .filter(Boolean);
    const section = (title) => {
      const start = lines.indexOf(`## ${title}`) + 1;
      const end = lines.findIndex((l, at) => at >= start && l.startsWith("##"));
      return lines.slice(start, end === -1 ? undefined : end).sort();
    };
    assert.equal(lines[0], "# v1.1.0");
    assert.deepEqual(section("Breaking changes"), ["- drop a thing", "- move"]);
    assert.deepEqual(section("Features"), ["- cli: add a thing"]);
    assert.deepEqual(section("Fixes"), ["- mend a thing"]);
    assert.deepEqual(section("Other"), [
      "- docs: describe a thing",
      "- not conventional",
    ]);
  });

  test("keeps a fingerprint that is already recorded", () => {
    const hash = releaseHash("v1.0.0", repo).hash;
    const list = `{"schema":1,"releases":{"1.0.0":"${hash}"}}\n`;
    change("payload/core/releases.json", list);
    const result = run("1.1.0");
    assert.equal(result.status, 0, result.stderr);
    assert.equal(read("payload/core/releases.json"), list);
  });
});

const refusals = [
  ["no version", [], /^usage:/],
  ["a leading v", ["v1.1.0"], /not a version/],
  ["two parts", ["1.1"], /not a version/],
  ["a leading zero", ["01.1.0"], /not a version/],
  ["a prerelease", ["1.1.0-rc.1"], /not a version/],
  ["the current version", ["1.0.0"], /not higher/],
  ["a lower version", ["0.9.9"], /not higher/],
  ["an untracked file", ["1.1.0"], /not clean/, () => write("stray.txt", "x")],
  ["a modified file", ["1.1.0"], /not clean/, () => write("install.sh", "x")],
  ["a detached HEAD", ["1.1.0"], /detached/, () => git("checkout", "--detach")],
  [
    "an existing new tag",
    ["1.1.0"],
    /already exists/,
    () => git("tag", "v1.1.0"),
  ],
  [
    "a missing previous tag",
    ["1.1.0"],
    /tag v1\.0\.0 is missing/,
    () => git("tag", "-d", "v1.0.0"),
  ],
  [
    "a pin with no match",
    ["1.1.0"],
    /install\.sh: no match/,
    () => change("install.sh", "#!/bin/sh\n"),
  ],
  [
    "a stale pin beside a current one",
    ["1.1.0"],
    /kit#v0\.9\.0 is not at version 1\.0\.0/,
    () => change("README.md", `${FILES["README.md"]}kit#v0.9.0\n`),
  ],
  [
    "a pin outside the repository",
    ["1.1.0"],
    /not a tracked regular file/,
    () =>
      change(
        "scripts/release-pins.json",
        json([{ file: "../x", pattern: "{version}" }]),
      ),
  ],
  [
    "a pattern without the placeholder",
    ["1.1.0"],
    /in each pattern/,
    () =>
      change(
        "scripts/release-pins.json",
        json([{ file: "install.sh", pattern: "TAG" }]),
      ),
  ],
  [
    "another recorded fingerprint",
    ["1.1.0"],
    /another fingerprint/,
    () =>
      change(
        "payload/core/releases.json",
        json({ schema: 1, releases: { "1.0.0": "b" } }),
      ),
  ],
  [
    "a missing what's-new row",
    ["1.1.0"],
    /no row for 1\.1\.0/,
    () => change("src/installer/whats-new.mjs", whatsNew("1.0.0")),
  ],
];

function refused(args, message, arrange = () => {}) {
  arrange();
  const before = state();
  const result = run(...args);
  assert.notEqual(result.status, 0, result.stdout);
  assert.match(result.stderr, message);
  assert.deepEqual(state(), before);
}

describe("a refusal leaves the tree untouched", () => {
  for (const [label, ...row] of refusals) {
    test(label, () => refused(...row));
  }

  test("a failure outside the checks is one line, not a stack", () => {
    rmSync(join(repo, ".git"), { recursive: true });
    const result = run("1.1.0");
    assert.equal(result.status, 1);
    assert.match(result.stderr, /^release: .*not a git repository.*\n$/);
  });

  test(
    "a linked pin file",
    posixOnly("symlinks need extra rights on Windows"),
    () =>
      refused(["1.1.0"], /not a tracked regular file/, () => {
        rmSync(join(repo, "install.sh"));
        symlinkSync("README.md", join(repo, "install.sh"));
        commit("chore: link");
      }),
  );
});
