import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { currentVersion } from "../../src/installer/engine.mjs";
import { openSession } from "../../src/installer/apply.mjs";
import { sha256 } from "../../src/installer/manifest.mjs";
import { retireRules } from "../../src/installer/permissions.mjs";
import { runUpgrade } from "../../src/installer/upgrade.mjs";
import { ALLOW, SETTINGS, allowOf } from "../helpers/allow-rules.mjs";
import { makeWorld } from "../helpers/mca-fixture.mjs";
import { posixOnly } from "../helpers/platform.mjs";
import {
  deleteWebFetch,
  upgradeToWebFetch,
} from "../helpers/web-fetch-release.mjs";

const LOCK = ".agents/kit.lock.json";
const ROLLBACK = ["upgrade", "--rollback", "--yes"];
const BY_HAND = /delete this rule from it by hand: WebFetch/;
const CANNOT_RECORD = /cannot record that you removed WebFetch/;

let world;

beforeEach(() => {
  world = makeWorld();
});

afterEach(() => world.cleanup());

const read = (root, rel) => readFileSync(`${root}/${rel}`, "utf8");
const snapshot = (roots) =>
  roots.map((root) => [read(root, LOCK), read(root, SETTINGS)]);

function assertReadableByOlder(root) {
  assert.equal(read(root, LOCK).includes("WebFetch"), false, root);
}

async function twoWorkspaces() {
  const other = world.addWorkspace("other");
  const next = await upgradeToWebFetch(world, {
    allow: ["Bash(mine)"],
    others: [other],
  });
  return { other, next };
}

function stopAt(match) {
  return {
    add() {},
    step(label, fn) {
      if (match(label)) throw new Error("stopped half way");
      return fn();
    },
  };
}

const rollbackUntil = (next, steps) =>
  runUpgrade({
    engineHome: world.engine,
    packageRoot: next,
    homedir: world.home,
    rollback: true,
    steps,
  });

test("a rollback that stops before the engine switches changes nothing", async () => {
  const { other, next } = await twoWorkspaces();
  deleteWebFetch(world);
  await world.mca(["upgrade"], { packageRoot: next });
  const before = snapshot([world.ws, other]);
  await assert.rejects(
    rollbackUntil(
      next,
      stopAt((label) => label.startsWith("Switching")),
    ),
    /stopped half way/,
  );
  assert.equal(currentVersion(world.engine), "9.9.9");
  assert.deepEqual(snapshot([world.ws, other]), before);
});

test("a rollback that stops half way leaves every lock readable by the older release", async () => {
  const { other, next } = await twoWorkspaces();
  let synced = 0;
  const second = (label) => label.startsWith("Syncing") && ++synced === 2;
  await assert.rejects(rollbackUntil(next, stopAt(second)), /stopped half way/);
  assert.equal(currentVersion(world.engine), "0.2.4");
  for (const root of [world.ws, other]) {
    assertReadableByOlder(root);
    assert.equal(read(root, SETTINGS).includes("WebFetch"), false, root);
  }
  const forward = await world.mca(["upgrade"], { packageRoot: next });
  assert.equal(forward.code, 0, forward.err);
  assert.ok(allowOf(world).includes("WebFetch"), "not recorded as declined");
  const back = await world.mca(ROLLBACK, { packageRoot: next });
  assert.equal(back.code, 0, back.err);
  assertReadableByOlder(world.ws);
});

test(
  "a workspace that fails during a rollback is told what to delete and how to recover",
  posixOnly("file modes"),
  async () => {
    const { next } = await twoWorkspaces();
    chmodSync(`${world.ws}/${SETTINGS}`, 0o000);
    const result = await world.mca(ROLLBACK, { packageRoot: next });
    chmodSync(`${world.ws}/${SETTINGS}`, 0o644);
    assert.equal(result.code, 1);
    assert.match(result.out, BY_HAND);
    assert.match(result.out, /run mca upgrade with the newer release, then/);
    assertReadableByOlder(world.ws);
  },
);

for (const [label, text] of [
  [
    "not plain JSON",
    '{ // mine\n  "permissions": { "allow": ["WebFetch"] } }\n',
  ],
  [
    "over the size limit",
    `{"pad": "${"x".repeat(1024 * 1024)}", "permissions": {"allow": ["WebFetch"]}}\n`,
  ],
]) {
  test(`a rollback over settings that are ${label} names the rule to delete`, async () => {
    const next = await upgradeToWebFetch(world, { allow: [] });
    writeFileSync(`${world.ws}/${SETTINGS}`, text);
    const result = await world.mca(ROLLBACK, { packageRoot: next });
    assert.match(result.out, BY_HAND);
    assertReadableByOlder(world.ws);
    assert.match(read(world.ws, SETTINGS), /WebFetch/);
  });
}

for (const [label, settle] of [
  ["already recorded", (next) => world.mca(["upgrade"], { packageRoot: next })],
  ["not recorded yet", () => {}],
]) {
  test(`a rollback says when it cannot keep the record of a removed rule: ${label}`, async () => {
    const next = await upgradeToWebFetch(world, { allow: [] });
    deleteWebFetch(world);
    await settle(next);
    const result = await world.mca(ROLLBACK, { packageRoot: next });
    assert.equal(result.code, 0, result.err);
    assert.match(result.out, CANNOT_RECORD);
  });
}

test("a rollback keeps the person's own WebFetch and records the file as it is", async () => {
  const next = await upgradeToWebFetch(world, { allow: ["WebFetch"] });
  const result = await world.mca(ROLLBACK, { packageRoot: next });
  assert.equal(result.code, 0, result.err);
  assert.ok(allowOf(world).includes("WebFetch"));
  assert.doesNotMatch(result.out, CANNOT_RECORD);
  assert.equal(world.entry(SETTINGS).items[ALLOW].includes("WebFetch"), false);
});

function retireInSession(prepare = () => {}) {
  const session = openSession({
    workspace: world.ws,
    engineHome: world.engine,
    homedir: world.home,
  });
  prepare(session);
  return retireRules(session, { allow: ["WebFetch"], deny: true });
}

test("retiring a rule refreshes the settings hash in the lock", async () => {
  await upgradeToWebFetch(world, { allow: [] });
  retireInSession();
  assert.equal(world.entry(SETTINGS).sha256, sha256(world.read(SETTINGS)));
});

const OWN_DENY = "Read(./secret/**)";

function addOwnDeny() {
  const settings = world.json(SETTINGS);
  settings.permissions.deny = [OWN_DENY];
  world.box.write(`ws/${SETTINGS}`, JSON.stringify(settings));
}

const breakSettings = () => world.box.write(`ws/${SETTINGS}`, "{ // mine\n");

const failSwitch = (next, meanwhile) =>
  rollbackUntil(next, {
    add() {},
    step(label, fn) {
      if (!label.startsWith("Switching")) return fn();
      meanwhile();
      throw new Error("engine busy");
    },
  });

function assertDenyKeptAndRulesBack() {
  const settings = world.json(SETTINGS);
  assert.deepEqual(settings.permissions.deny, [OWN_DENY]);
  assert.ok(allowOf(world).includes("WebFetch"));
  const entry = world.entry(SETTINGS);
  assert.ok(entry.items[ALLOW].includes("WebFetch"));
  assert.equal(entry.sha256, sha256(world.read(SETTINGS)));
}

test("an edit made while the switch fails is kept, with the kit's rules added back", async () => {
  const next = await upgradeToWebFetch(world, { allow: [] });
  await assert.rejects(failSwitch(next, addOwnDeny), /engine busy/);
  assertDenyKeptAndRulesBack();
});

test("settings broken while the switch fails are left alone and named", async () => {
  const next = await upgradeToWebFetch(world, { allow: [] });
  await assert.rejects(
    failSwitch(next, breakSettings),
    /engine busy; .*left as it is, without: WebFetch/,
  );
  assert.equal(world.read(SETTINGS), "{ // mine\n");
  const entry = world.entry(SETTINGS);
  assert.equal(entry.sha256, sha256(world.read(SETTINGS)));
  assert.equal(JSON.stringify(entry).includes("WebFetch"), false);
});

test(
  "a workspace that cannot be put back is named with its rules",
  posixOnly("file modes"),
  async () => {
    const next = await upgradeToWebFetch(world, { allow: [] });
    const lockIt = () => chmodSync(`${world.ws}/${SETTINGS}`, 0o400);
    const error = await failSwitch(next, lockIt).catch((caught) => caught);
    chmodSync(`${world.ws}/${SETTINGS}`, 0o644);
    assert.match(error.message, /engine busy; could not put back /);
    assert.ok(error.message.includes(world.ws));
    assert.match(error.message, /settings\.json: WebFetch/);
  },
);

function failLockWrite(meanwhile) {
  return () =>
    retireInSession((session) => {
      session.seal = () => {
        meanwhile();
        throw new Error("disk full");
      };
    });
}

test("settings are put back when the lock cannot be written", async () => {
  await upgradeToWebFetch(world, { allow: [] });
  const before = snapshot([world.ws]);
  assert.throws(
    failLockWrite(() => {}),
    /disk full/,
  );
  assert.deepEqual(snapshot([world.ws]), before);
});

test("an edit made before a failed lock write is kept", async () => {
  await upgradeToWebFetch(world, { allow: [] });
  assert.throws(failLockWrite(addOwnDeny), /disk full/);
  assert.deepEqual(world.json(SETTINGS).permissions.deny, [OWN_DENY]);
  assert.ok(allowOf(world).includes("WebFetch"));
});

const RECOVERY = /run mca upgrade with the newer release, then/;

for (const [label, breakIt, code] of [
  [
    "a broken kit.json",
    (root) => writeFileSync(`${root}/.agents/kit.json`, "{ broken"),
    1,
  ],
  ["no kit.json", (root) => rmSync(`${root}/.agents/kit.json`), 0],
  ["a deleted folder", (root) => rmSync(root, { recursive: true }), 0],
]) {
  test(`a rollback over ${label} exits ${code}`, async () => {
    const { other, next } = await twoWorkspaces();
    breakIt(other);
    const result = await world.mca(ROLLBACK, { packageRoot: next });
    assert.equal(result.code, code, result.out);
    assert.equal(RECOVERY.test(result.out), code === 1, result.out);
  });
}
