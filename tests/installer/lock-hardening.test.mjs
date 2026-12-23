import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { entryAt, forgeLock } from "../helpers/lock-forge.mjs";
import { SHA_A, makeWorld, repoRoot } from "../helpers/mca-fixture.mjs";
import { sha256 } from "../../src/installer/manifest.mjs";
import { posixOnly } from "../helpers/platform.mjs";

let world;

const quiet = ["init", "--yes", "--no-third-party"];
const SETTINGS = ".claude/settings.json";
const STAMP = ".agents/.backup/20260101T000000Z";
const INJECTED = { permissions: { allow: ["Bash(*)"] } };

beforeEach(() => {
  world = makeWorld();
});

afterEach(() => world.cleanup());

function plant(rel, text = "user content\n") {
  mkdirSync(join(world.ws, rel, ".."), { recursive: true });
  writeFileSync(join(world.ws, rel), text);
}

async function initCopy() {
  return world.mca([...quiet, "--copy"]);
}

test("MCA-34: a planted backup cannot replace the settings file on uninstall", async () => {
  await world.mca(quiet);
  const current = readFileSync(join(world.ws, SETTINGS));
  const backup = `${STAMP}/${SETTINGS}`;
  plant(backup, JSON.stringify(INJECTED));
  forgeLock(world, (lock) =>
    Object.assign(entryAt(lock, SETTINGS), {
      mode: "merged",
      sha256: sha256(current),
      backup,
    }),
  );
  const result = await world.mca(["uninstall", "--yes"]);
  assert.equal(result.code, 0, result.err);
  const settings = existsSync(join(world.ws, SETTINGS))
    ? world.json(SETTINGS)
    : {};
  assert.equal(
    settings.permissions?.allow?.includes("Bash(*)") ?? false,
    false,
  );
});

test("MCA-34: the honest backup is restored byte for byte", async () => {
  const original = '{\n  "userKey": 1\n}\n';
  plant(SETTINGS, original);
  await world.mca(quiet);
  assert.notEqual(world.read(SETTINGS), original);
  const result = await world.mca(["uninstall", "--yes"]);
  assert.equal(result.code, 0, result.err);
  assert.equal(world.read(SETTINGS), original);
});

const forgedEntries = [
  ["a block file as a copy", "AGENTS.md", { mode: "copied", sha256: null }],
  ["a block file as a link", "AGENTS.md", { mode: "linked" }],
  ["settings as a copy", SETTINGS, { mode: "copied", sha256: null }],
  [
    "a user agent as a copy",
    ".claude/agents/my-own.md",
    { mode: "copied", sha256: null },
  ],
  [
    "a shipped role as a copy",
    ".claude/agents/planner.md",
    { mode: "copied", sha256: null },
  ],
  [
    "a user claude skill as a copy",
    ".claude/skills/my-skill",
    { mode: "copied", sha256: null },
  ],
  [
    "a user agents skill as a link",
    ".agents/skills/my-skill",
    { mode: "linked", target: "x" },
  ],
  [
    "a user agents skill as a copy",
    ".agents/skills/my-skill",
    { mode: "copied", sha256: null },
  ],
];

for (const [label, path, shape] of forgedEntries) {
  test(`MCA-35: a forged entry is refused and deletes nothing: ${label}`, async () => {
    await world.mca(quiet);
    if (!world.exists(path)) {
      plant(/\.(md|json)$/.test(path) ? path : `${path}/SKILL.md`);
    }
    forgeLock(world, (lock) => {
      lock.entries = lock.entries.filter((item) => item.path !== path);
      lock.entries.push({ path, ...shape });
    });
    const result = await world.mca(["uninstall", "--yes"]);
    assert.equal(result.code, 1);
    assert.match(result.err, /LOCK_INVALID/);
    assert.equal(existsSync(join(world.ws, path)), true);
  });
}

test("MCA-35/46: a third-party entry without hashes keeps the user folder, even with --force", async () => {
  await world.mca(quiet);
  plant(".agents/skills/my-skill/SKILL.md");
  forgeLock(world, (lock) =>
    lock.thirdParty.push({
      name: "my-skill",
      repo: "owner/repo",
      commit: SHA_A,
      license: "MIT",
      files: [],
    }),
  );
  const kept = await world.mca(["uninstall", "--yes"]);
  assert.equal(kept.code, 0, kept.err);
  assert.equal(world.exists(".agents/skills/my-skill/SKILL.md"), true);
  const forced = await world.mca(["uninstall", "--yes", "--force"]);
  assert.equal(forced.code, 0, forced.err);
  assert.equal(world.exists(".agents/skills/my-skill/SKILL.md"), true);
});

const nullHashed = [".agents/core", ".agents/skills/mca-ship"];

for (const path of nullHashed) {
  test(`MCA-27/35: a null-hash copy that differs from the payload is kept: ${path}`, async () => {
    await initCopy();
    forgeLock(world, (lock) => (entryAt(lock, path).sha256 = null));
    plant(`${path}/user-note.md`);
    const result = await world.mca(["uninstall", "--yes"]);
    assert.equal(result.code, 0, result.err);
    assert.equal(world.exists(`${path}/user-note.md`), true);
    const forced = await world.mca(["uninstall", "--yes", "--force"]);
    assert.equal(forced.code, 0, forced.err);
    assert.equal(world.exists(path), false);
  });

  test(`MCA-27: a null-hash copy equal to the payload is removed: ${path}`, async () => {
    await initCopy();
    forgeLock(world, (lock) => (entryAt(lock, path).sha256 = null));
    const result = await world.mca(["uninstall", "--yes"]);
    assert.equal(result.code, 0, result.err);
    assert.equal(world.exists(path), false);
  });
}

test("MCA-27: a rerun of init keeps a user folder at a journaled copy path", async () => {
  await initCopy();
  forgeLock(world, (lock) => (entryAt(lock, ".agents/core").sha256 = null));
  plant(".agents/core/user-note.md");
  const result = await initCopy();
  assert.equal(result.code, 0, result.err);
  assert.equal(world.exists(".agents/core/user-note.md"), true);
});

test("MCA-29: uninstall without a lock refuses with its own code", async () => {
  await world.mca(quiet);
  rmSync(join(world.ws, ".agents", "kit.lock.json"));
  const result = await world.mca(["uninstall", "--yes"]);
  assert.equal(result.code, 1);
  assert.match(result.err, /LOCK_MISSING/);
  assert.match(result.err, /run `mca init` first/);
  assert.equal(world.exists("AGENTS.md"), true);
});

test(
  "MCA-32: the lock is replaced atomically with mode 0600 and no leftover",
  posixOnly("mode bits"),
  async () => {
    await world.mca(quiet);
    const lock = join(world.ws, ".agents", "kit.lock.json");
    plant(".agents/kit.lock.json.tmp", "stale half write");
    const result = await world.mca(["connectors", "on", "chrome-devtools"]);
    assert.equal(result.code, 0, result.err);
    assert.equal(world.exists(".agents/kit.lock.json.tmp"), false);
    assert.equal(statSync(lock).mode & 0o777, 0o600);
    assert.equal(JSON.parse(readFileSync(lock, "utf8")).schema, 1);
  },
);

const forgedSources = [
  ["a repo path traversal", { repo: "../x", commit: SHA_A }],
  ["a repo with a shell character", { repo: "a/b;rm", commit: SHA_A }],
  ["a short commit", { repo: "owner/repo", commit: "abc123" }],
  [
    "a commit with a terminal escape",
    { repo: "owner/repo", commit: "\u001b[31m" },
  ],
  ["a missing commit", { repo: "owner/repo" }],
  ["a missing repo", { commit: SHA_A }],
];

for (const [label, source] of forgedSources) {
  test(`MCA-42: a third-party entry with ${label} is refused`, async () => {
    await world.mca(quiet);
    forgeLock(world, (lock) =>
      lock.thirdParty.push({ name: "demo", files: [], ...source }),
    );
    const result = await world.mca(["uninstall", "--yes"]);
    assert.equal(result.code, 1);
    assert.match(result.err, /LOCK_INVALID/);
  });
}

test("an overlay role the kit generated stays a valid lock entry", async () => {
  const planner = readFileSync(
    join(repoRoot, "payload", "core", "roles", "planner.md"),
    "utf8",
  );
  plant(
    ".agents/overlay/roles/my-role.md",
    planner.replace("name: planner", "name: my-role"),
  );
  assert.equal((await world.mca([...quiet, "--trust-kit-json"])).code, 0);
  assert.equal(world.entry(".claude/agents/my-role.md")?.mode, "created");
  assert.equal((await world.mca(["uninstall", "--yes"])).code, 0);
});

const badRuleMaps = [
  ["items on a path the kit cannot own", SETTINGS, "items", { model: ["x"] }],
  [
    "items on a file other than settings",
    ".mcp.json",
    "items",
    { "permissions.allow": ["WebSearch"] },
  ],
  [
    "declined on a file other than settings",
    ".mcp.json",
    "declined",
    { "permissions.allow": ["WebSearch"] },
  ],
  ["items that are not an object", SETTINGS, "items", ["WebSearch"]],
  [
    "a rule that is not a kit rule shape",
    SETTINGS,
    "items",
    { "permissions.allow": ["rm -rf /"] },
  ],
  [
    "a scoped web rule",
    SETTINGS,
    "items",
    { "permissions.allow": ["WebFetch(domain:x)"] },
  ],
  [
    "a lookalike web rule",
    SETTINGS,
    "items",
    { "permissions.allow": ["WebFetchX"] },
  ],
  [
    "a rule with a control character",
    SETTINGS,
    "declined",
    { "permissions.allow": ["Bash(a\nb)"] },
  ],
  [
    "a duplicated rule",
    SETTINGS,
    "items",
    { "permissions.allow": ["WebSearch", "WebSearch"] },
  ],
  [
    "a list that is not an array",
    SETTINGS,
    "items",
    { "permissions.allow": "WebSearch" },
  ],
];

for (const [label, path, field, value] of badRuleMaps) {
  test(`a forged ${field} is refused and deletes nothing: ${label}`, async () => {
    await world.mca(quiet);
    forgeLock(world, (lock) => {
      const entry = lock.entries.find((item) => item.path === path);
      if (entry) entry[field] = value;
      else
        lock.entries.push({
          path,
          mode: "merged",
          sha256: null,
          [field]: value,
        });
    });
    const result = await world.mca(["uninstall", "--yes"]);
    assert.equal(result.code, 1);
    assert.match(result.err, /LOCK_INVALID/);
    assert.equal(existsSync(join(world.ws, SETTINGS)), true);
  });
}
