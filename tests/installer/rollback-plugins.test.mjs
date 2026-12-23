import { afterEach, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { currentVersion } from "../../src/installer/engine.mjs";
import {
  clonePackage,
  repoRelease,
  snapshotTree,
} from "../helpers/mca-fixture.mjs";
import { sha256 } from "../../payload/core/lib/digest.mjs";
import { entryAt, forgeLock } from "../helpers/lock-forge.mjs";
import { posixOnly } from "../helpers/platform.mjs";
import {
  busySwitch,
  rollbackWith,
  stopAt,
} from "../helpers/rollback-steps.mjs";
import {
  ORG,
  makePluginWorld,
  manifestOf,
  roleText,
} from "../helpers/plugin-fixture.mjs";
import {
  hasTag,
  lockOf,
  lockReader,
  plantRelease,
  runRelease,
  taggedRelease,
} from "../helpers/tagged-release.mjs";

const SETTINGS = ".claude/settings.json";
const PATH_RULE = ".claude/rules/mca-full-web.md";
const SKILL = ".claude/skills/full-ping/SKILL.md";
const RULE = "Ping rarely.";
const DENIED = "mcp__sym__edit_code";
const OWN_DENY = "Read(./private/**)";
const ROLLBACK = ["upgrade", "--rollback", "--yes"];

const hook = (harness, event) => ({
  id: `${harness}-hook`,
  harness,
  event,
  script: "bin/hook.mjs",
});

const PLUGIN = manifestOf("full", {
  harnesses: ["claude", "antigravity"],
  contributes: {
    rules: ["rules/*.md"],
    pathRules: ["path-rules/*.md"],
    roles: ["roles/*.md"],
    skills: ["skills/*"],
    connectors: [
      {
        name: "sym",
        type: "stdio",
        command: "uvx",
        args: ["sym@1.0.0"],
        deny: ["edit_code"],
      },
    ],
    hooks: [
      hook("claude", "SubagentStart"),
      hook("antigravity", "PreInvocation"),
    ],
    roleUses: { explorer: { connectors: { sym: ["look"] } } },
  },
});

const FILES = {
  "rules/quiet.md": `${RULE}\n`,
  "path-rules/web.md": "---\npaths: ['web/**']\n---\n\nWeb only.\n",
  "roles/full-maker.md": roleText("full-maker"),
  "skills/ping/SKILL.md": "---\nname: ping\ndescription: d\n---\nbody\n",
  "bin/hook.mjs": "export {};\n",
};

const skip = posixOnly("tools").skip || !hasTag("v0.2.4") || !hasTag("v0.3.0");

let world;
let next;
let older;
let other;

async function setUp(tag, { workspaces = 1, files = FILES } = {}) {
  world = makePluginWorld();
  older = taggedRelease(world.box, tag);
  next = clonePackage(world.box, {
    lists: [{ ...repoRelease, version: "0.0.0" }, older],
    version: "9.9.9",
  });
  other = workspaces > 1 ? world.addWorkspace("other") : null;
  world.publish(`${ORG}/mca-plugin-full`, { manifest: PLUGIN, files });
  for (const cwd of roots()) {
    await ok(["init", "--yes", "--no-third-party"], {
      cwd,
      packageRoot: undefined,
    });
  }
  enableAntigravity();
  for (const cwd of roots()) {
    const review = ["init", "--yes", "--no-third-party", "--trust-kit-json"];
    await ok(review, { cwd, packageRoot: undefined });
    const add = ["plugin", "add", `${ORG}/mca-plugin-full`, "--yes"];
    await ok(add, { cwd, packageRoot: undefined });
  }
  const own = currentVersion(world.engine);
  await ok(["upgrade"]);
  rmSync(join(world.engine, "versions", own), { recursive: true, force: true });
  plantRelease(older, world);
}

async function ok(argv, extra = {}) {
  const done = await world.cli(argv, { packageRoot: next, ...extra });
  assert.equal(done.code, 0, `${argv.join(" ")}: ${done.out}${done.err}`);
  return done;
}

function enableAntigravity() {
  for (const root of roots()) {
    const file = join(root, ".agents", "kit.json");
    const kit = JSON.parse(readFileSync(file, "utf8"));
    kit.harnesses.antigravity = { enabled: true };
    writeFileSync(file, JSON.stringify(kit, null, 2));
  }
}

const roots = () => [world.ws, other].filter(Boolean);
const trees = () => roots().map((root) => snapshotTree(root));
const read = (rel, root = world.ws) => readFileSync(join(root, rel), "utf8");
const has = (rel, root = world.ws) => existsSync(join(root, rel));

const PLUGIN_TRACES = [
  [SETTINGS, DENIED],
  [SETTINGS, "plugin-hook"],
  [".mcp.json", '"sym"'],
  [".agents/hooks.json", "mca-plugin-"],
  [".claude/agents/explorer.md", "mcp__sym__look"],
  ["AGENTS.md", RULE],
];

const PLUGIN_FILES = [PATH_RULE, SKILL, ".claude/agents/full-maker.md"];

function assertWired(root) {
  for (const [rel, text] of PLUGIN_TRACES) {
    assert.ok(read(rel, root).includes(text), `${rel} lacks ${text}`);
  }
  for (const rel of PLUGIN_FILES) assert.ok(has(rel, root), rel);
}

function assertReleased(root) {
  for (const [rel, text] of PLUGIN_TRACES) {
    if (!has(rel, root)) continue;
    assert.equal(read(rel, root).includes(text), false, `${rel} has ${text}`);
  }
  for (const rel of PLUGIN_FILES) assert.equal(has(rel, root), false, rel);
  const lock = lockOf(root);
  assert.equal(lock.plugins.length, 1);
  assert.equal(JSON.stringify(lock.entries).includes("full"), false);
}

async function assertOlderAccepts() {
  const load = await lockReader(older, world.engine);
  for (const root of roots()) load(root);
}

const rollback = (steps) => rollbackWith(world, next, steps);

const failSwitch = (meanwhile) => rollback(busySwitch(meanwhile));

function stopAtSync(number) {
  let seen = 0;
  return stopAt((label) => label.startsWith("Syncing") && ++seen === number);
}

function editSettings(edit) {
  const settings = world.json(SETTINGS);
  edit(settings);
  world.box.write(`ws/${SETTINGS}`, JSON.stringify(settings));
}

const addOwnDeny = () =>
  editSettings((settings) => {
    settings.permissions.deny = [OWN_DENY];
  });

describe("plugins across a rollback below 0.3.0", { skip }, () => {
  beforeEach(() => setUp("v0.2.4", { workspaces: 2 }));
  afterEach(() => world.dispose());

  test("a failed engine switch leaves every workspace as it was", async () => {
    roots().forEach(assertWired);
    const before = trees();
    await assert.rejects(failSwitch(), /^Error: engine busy$/);
    assert.equal(currentVersion(world.engine), "9.9.9");
    assert.deepEqual(trees(), before);
  });

  for (const number of [1, 2]) {
    test(`stopped before sync ${number}, the real 0.2.4 accepts every lock`, async () => {
      await assert.rejects(rollback(stopAtSync(number)), /stopped half way/);
      assert.equal(currentVersion(world.engine), "0.2.4");
      roots().forEach(assertReleased);
      await assertOlderAccepts();
    });
  }

  test("a full rollback is accepted by the real 0.2.4, and upgrading brings the plugin back", async () => {
    const back = await ok(ROLLBACK);
    assert.match(back.out, /plugin full is switched off/);
    roots().forEach(assertReleased);
    await assertOlderAccepts();
    const doctor = runRelease(older, ["doctor"], {
      cwd: world.ws,
      home: world.home,
      engine: world.engine,
    });
    assert.doesNotMatch(doctor.stdout + doctor.stderr, /LOCK_INVALID/);
    await ok(["upgrade"]);
    roots().forEach(assertWired);
  });

  test("a settings edit made while the switch fails is kept, with the plugin's entries back", async () => {
    await assert.rejects(failSwitch(addOwnDeny), /engine busy/);
    assert.deepEqual(world.json(SETTINGS).permissions.deny.sort(), [
      OWN_DENY,
      DENIED,
    ]);
    assertWired(world.ws);
    assert.deepEqual(world.entry(SETTINGS).items["permissions.deny"], [DENIED]);
  });

  test("settings broken while the switch fails are left alone and named", async () => {
    await assert.rejects(
      failSwitch(() => world.box.write(`ws/${SETTINGS}`, "{ // mine\n")),
      /engine busy; .*settings\.json changed during the rollback/,
    );
    assert.equal(world.read(SETTINGS), "{ // mine\n");
    assert.ok(has(SKILL));
    assert.equal(JSON.stringify(world.entry(SETTINGS)).includes(DENIED), false);
  });

  test("a plugin file edited by hand is moved aside, and put back when the switch fails", async () => {
    world.box.write(`ws/${PATH_RULE}`, "mine\n");
    const before = trees();
    await assert.rejects(failSwitch(), /engine busy/);
    assert.deepEqual(trees(), before);
    const back = await ok(ROLLBACK);
    assert.match(back.out, /mca-full-web\.md moved to \.agents\/\.removed/);
  });

  for (const [name, spoil] of [
    ["as the kit leaves it", () => {}],
    [
      "that already holds the edited hash",
      () =>
        forgeLock(world, (lock) => {
          entryAt(lock, PATH_RULE).sha256 = sha256(read(PATH_RULE));
        }),
    ],
  ]) {
    test(`an edited path rule with a record ${name} is moved aside`, async () => {
      const mine = `${read(PATH_RULE)}\nMy own line.\n`;
      world.box.write(`ws/${PATH_RULE}`, mine);
      spoil();
      await rollback();
      assert.equal(has(PATH_RULE), false);
      const removed = join(world.ws, ".agents", ".removed");
      const copies = readdirSync(removed)
        .map((stamp) => join(removed, stamp, PATH_RULE))
        .filter((path) => existsSync(path));
      assert.deepEqual(
        copies.map((path) => readFileSync(path, "utf8")),
        [mine],
      );
    });
  }

  test("a plugin file written by hand during a failed switch is not overwritten", async () => {
    await assert.rejects(
      failSwitch(() => world.box.write(`ws/${PATH_RULE}`, "new\n")),
      /mca-full-web\.md changed during the rollback/,
    );
    assert.equal(world.read(PATH_RULE), "new\n");
  });

  test("a workspace that cannot be released stops the rollback before the switch", async () => {
    const before = trees();
    chmodSync(join(other, ".agents"), 0o500);
    const result = await world.cli(ROLLBACK, { packageRoot: next });
    chmodSync(join(other, ".agents"), 0o755);
    assert.equal(result.code, 1);
    assert.match(result.err, /RELEASE_FAILED|the engine was not switched/);
    assert.equal(currentVersion(world.engine), "9.9.9");
    assert.deepEqual(trees(), before);
  });

  for (const [name, edit] of [
    ["an unchanged", () => {}],
    ["an edited", () => world.box.write(`ws/${SKILL}`, "mine\n")],
  ]) {
    test(`${name} plugin file that cannot be removed stops the rollback`, async () => {
      edit();
      const folder = join(world.ws, dirname(SKILL));
      const before = trees();
      chmodSync(folder, 0o500);
      const result = await world.cli(ROLLBACK, { packageRoot: next });
      chmodSync(folder, 0o755);
      assert.equal(result.code, 1, result.out);
      assert.match(result.err, /cannot remove .*; the engine was not switched/);
      assert.equal(result.err.split("full-ping/SKILL.md").length, 2);
      assert.match(result.err, /delete it by hand or make its folder/);
      assert.equal(currentVersion(world.engine), "9.9.9");
      assert.deepEqual(trees(), before);
    });
  }

  test("a plugin file put back after a failed switch keeps its mode", async () => {
    world.box.write(`ws/${PATH_RULE}`, "mine\n");
    const files = [PATH_RULE, SKILL].map((rel) => join(world.ws, rel));
    for (const file of files) chmodSync(file, 0o755);
    await assert.rejects(failSwitch(), /engine busy/);
    for (const file of files) {
      assert.equal(statSync(file).mode & 0o777, 0o755, file);
    }
  });

  test("a workspace with a broken kit file is released too, and the rollback reports failure", async () => {
    writeFileSync(join(other, ".agents", "kit.json"), "{ broken");
    const result = await world.cli(ROLLBACK, { packageRoot: next });
    assert.equal(result.code, 1, result.out);
    await assertOlderAccepts();
  });
});

describe("a plugin rule sharing a line with the kit block", { skip }, () => {
  const files = { ...FILES, "rules/quiet.md": `## Team\n\n${RULE}\n` };

  beforeEach(() => setUp("v0.2.4", { files }));
  afterEach(() => world.dispose());

  test("is taken out without a note that it may still be there", async () => {
    const back = await ok(ROLLBACK);
    assert.match(back.out, /plugin full is switched off/);
    assert.doesNotMatch(back.out, /may still be there/);
    assertReleased(world.ws);
  });
});

describe("plugins across a rollback to 0.3.0", { skip }, () => {
  beforeEach(() => setUp("v0.3.0"));
  afterEach(() => world.dispose());

  test("the plugin stays wired and the real 0.3.0 accepts the lock", async () => {
    const plugins = () => lockOf(world.ws).plugins;
    const before = plugins();
    const back = await ok(ROLLBACK);
    assert.doesNotMatch(back.out, /switched off/);
    assert.equal(currentVersion(world.engine), "0.3.0");
    assertWired(world.ws);
    assert.deepEqual(plugins(), before);
    await assertOlderAccepts();
  });
});
