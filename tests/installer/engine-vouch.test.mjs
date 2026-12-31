import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { onWindows, unprivilegedPosixOnly } from "../helpers/platform.mjs";
import { copyForgedCore, forgeVersion } from "../helpers/engine-plant.mjs";
import {
  clonePackage,
  makeWorld,
  packageVersion,
  repoRoot,
} from "../helpers/mca-fixture.mjs";
import { readReleases } from "../../src/installer/vouch.mjs";
import { sealLock } from "../../src/installer/lock-seal.mjs";
import { readLockKey } from "../../payload/core/lib/lock-verify.mjs";
import { convergeBase, openSession } from "../../src/installer/apply.mjs";
import {
  currentVersion,
  isVouched,
  listWorkspaces,
  vouchedHashes,
} from "../../src/installer/engine.mjs";

let world;

const quiet = ["init", "--yes", "--no-third-party", "--no-permissions"];

const linkModes = [
  { mode: "linked", flags: [] },
  { mode: "copied", flags: ["--copy"] },
];

function forgeFor(flags, id, workspaces) {
  forgeVersion(world.engine, id);
  if (!flags.includes("--copy") && !onWindows) return;
  for (const workspace of workspaces) {
    copyForgedCore(world.engine, id, workspace);
  }
}

beforeEach(() => {
  world = makeWorld();
});

afterEach(() => world.cleanup());

function release(version, { local = false, lists = [] } = {}) {
  const dir = clonePackage(world.box, { version, lists });
  if (local) mkdirSync(join(dir, ".git"));
  return { dir, version };
}

async function stack({ older, newer }) {
  await world.mca(quiet, { packageRoot: older.dir });
  const olderId = currentVersion(world.engine);
  await world.mca(["upgrade"], { packageRoot: newer.dir });
  return olderId;
}

const rollbackRows = [
  { name: "a release the running one lists", lists: true, allowed: true },
  { name: "a release the running one does not list", allowed: false },
  { name: "a local build of another checkout", local: true, allowed: false },
];

for (const row of rollbackRows) {
  test(`MCA-65: rollback to ${row.name}`, async () => {
    const older = release("0.0.5", { local: row.local });
    const newer = release("9.9.9", { lists: row.lists ? [older] : [] });
    const olderId = await stack({ older, newer });
    const result = await world.mca(["upgrade", "--rollback", "--yes"], {
      packageRoot: newer.dir,
    });
    if (row.allowed) {
      assert.equal(result.code, 0, result.err);
      assert.equal(currentVersion(world.engine), olderId);
      return;
    }
    assert.equal(result.code, 1);
    assert.match(result.err, /NO_PREVIOUS_VERSION/);
    assert.equal(currentVersion(world.engine), "9.9.9");
    assert.equal(existsSync(join(world.engine, "quarantine", olderId)), true);
  });
}

for (const record of [true, false]) {
  test(`MCA-65: a forged older version is refused even when engine.json lists it (${record})`, async () => {
    const older = release("0.0.5");
    const newer = release("9.9.9", { lists: [older] });
    const olderId = await stack({ older, newer });
    forgeVersion(world.engine, olderId, { record });
    const result = await world.mca(["upgrade", "--rollback", "--yes"], {
      packageRoot: newer.dir,
    });
    assert.equal(result.code, 1);
    assert.match(result.err, /VERSION_UNVOUCHED/);
    assert.equal(currentVersion(world.engine), "9.9.9");
  });
}

for (const { mode, flags } of linkModes) {
  test(`MCA-65: init over planted versions flips to the running one and names them (${mode})`, async () => {
    const planted = release("0.0.5");
    await world.mca([...quiet, ...flags], { packageRoot: planted.dir });
    forgeFor(flags, "0.0.5", [world.ws]);
    const result = await world.mca([...quiet, ...flags]);
    assert.equal(result.code, 0, result.err);
    assert.match(result.out, /cannot verify: 0\.0\.5/);
    assert.notEqual(currentVersion(world.engine), "0.0.5");
  });
}

test("MCA-65: doctor reports the current version as vouched", async () => {
  await world.mca(quiet);
  const result = await world.mca(["doctor"]);
  assert.match(result.out, /^OK +engine-vouched/m);
});

test("MCA-65: doctor fails when the current version is not vouched", async () => {
  const planted = release("0.0.5");
  await world.mca(quiet, { packageRoot: planted.dir });
  forgeVersion(world.engine, "0.0.5");
  const result = await world.mca(["doctor"]);
  assert.equal(result.code, 1);
  assert.match(result.out, /^FAIL +engine-vouched.*0\.0\.5/m);
});

const badLists = [
  { name: "not JSON", body: "{" },
  { name: "wrong schema", body: '{"schema":2,"releases":{}}' },
  { name: "a short hash", body: '{"schema":1,"releases":{"0.1.0":"abc"}}' },
  { name: "an array", body: '{"schema":1,"releases":[]}' },
];

for (const row of badLists) {
  test(`MCA-65: a release list that is ${row.name} is refused`, () => {
    const dir = clonePackage(world.box, { version: "1.2.3" });
    writeFileSync(join(dir, "payload", "core", "releases.json"), row.body);
    assert.throws(() => readReleases(dir), { code: "RELEASES_INVALID" });
  });
}

test("MCA-65: the shipped release list is well formed and lists 0.1.0", () => {
  assert.match(readReleases(repoRoot)["0.1.0"], /^[0-9a-f]{64}$/);
});

const newerRows = [
  [
    "a newer release it does not know",
    "9.9.9",
    /^FAIL +engine-vouched.*if you upgraded with a newer release, run mca doctor from that release/m,
  ],
  ["an older unknown release", "0.0.5", /^FAIL +engine-vouched/m],
  [
    "the same number with other content",
    packageVersion,
    /^FAIL +engine-vouched/m,
  ],
];

for (const [label, version, expected] of newerRows) {
  test(`MCA-85: doctor on ${label}`, async () => {
    await world.mca(quiet, { packageRoot: release(version).dir });
    const result = await world.mca(["doctor"]);
    assert.equal(result.code, 1);
    assert.match(result.out, expected);
  });
}

test(
  "MCA-86: an unreadable version is unvouched; plan and doctor do not crash",
  unprivilegedPosixOnly("mode 000 is not enforced on Windows or for root"),
  async () => {
    await world.mca(quiet, { packageRoot: release("0.0.5").dir });
    const payload = join(world.engine, "versions", "0.0.5", "payload");
    chmodSync(payload, 0o000);
    try {
      assert.equal(isVouched(world.engine, "0.0.5", vouchedHashes()), false);
      const plan = await world.mca([...quiet, "--dry-run"]);
      assert.equal(plan.code, 0, plan.err);
      assert.match(plan.out, /cannot verify: 0\.0\.5/);
      const doctor = await world.mca(["doctor"]);
      assert.match(doctor.out, /^FAIL +engine-drift/m);
      assert.match(doctor.out, /^FAIL +engine-vouched/m);
    } finally {
      chmodSync(payload, 0o755);
    }
  },
);

async function forgeCurrent() {
  await world.mca(quiet);
  forgeVersion(world.engine, currentVersion(world.engine));
}

test("MCA-97: a forwarded command refuses a current version this release does not vouch for", async () => {
  await forgeCurrent();
  const result = await world.mca(["sync"]);
  assert.equal(result.code, 1);
  assert.match(result.err, /VERSION_UNVOUCHED/);
  assert.doesNotMatch(result.out, /AGENTS\.md block/);
});

test("MCA-97: the sync step refuses a current version this release does not vouch for", async () => {
  await forgeCurrent();
  const session = openSession({
    workspace: world.ws,
    engineHome: world.engine,
    homedir: world.home,
  });
  assert.throws(() => convergeBase(session), { code: "VERSION_UNVOUCHED" });
});

const keyOf = () => readFileSync(join(world.engine, "lock.key"));

async function plantUnvouched(flags = []) {
  const planted = release("0.0.5");
  await world.mca([...quiet, ...flags], { packageRoot: planted.dir });
  const other = world.addWorkspace("other");
  await world.mca([...quiet, ...flags, "--workspace", other], {
    packageRoot: planted.dir,
  });
  forgeFor(flags, "0.0.5", [world.ws, other]);
  return other;
}

for (const { mode, flags } of linkModes) {
  test(`MCA-93: init over unvouched versions rotates the lock key, resets the registry and says so (${mode})`, async () => {
    const other = await plantUnvouched(flags);
    const before = keyOf();
    const result = await world.mca([...quiet, ...flags]);
    assert.equal(result.code, 0, result.err);
    assert.match(result.out, /key that signs install records was replaced/);
    assert.notDeepEqual(keyOf(), before);
    assert.deepEqual(
      listWorkspaces({ engineHome: world.engine, homedir: world.home }),
      [realpathSync.native(world.ws)],
    );
    const stale = await world.mca(["doctor", "--workspace", other]);
    assert.match(stale.out, /^FAIL +lock-signature.*LOCK_UNTRUSTED/m);
    const rebuilt = await world.mca([...quiet, ...flags, "--workspace", other]);
    assert.equal(rebuilt.code, 0, rebuilt.err);
  });
}

test("MCA-106: after a rotation a copied core that matches no engine version is still refused", async () => {
  await plantUnvouched(["--copy"]);
  writeFileSync(join(world.ws, ".agents", "core", "extra.txt"), "mine");
  const result = await world.mca([...quiet, "--copy"]);
  assert.equal(result.code, 1);
  assert.match(result.err, /CORE_FOREIGN/);
});

const versionIds = () => readdirSync(join(world.engine, "versions"));

test("MCA-93: unvouched versions leave versions/ for quarantine/ when the key rotates", async () => {
  await plantUnvouched();
  await world.mca(quiet);
  assert.deepEqual(
    versionIds().filter((id) => id === "0.0.5"),
    [],
  );
  assert.equal(existsSync(join(world.engine, "quarantine", "0.0.5")), true);
});

for (const { mode, flags } of linkModes) {
  test(`MCA-93: a planter who signs their own acknowledgement still gets the key rotated (${mode})`, async () => {
    await plantUnvouched(flags);
    await world.mca([...quiet, ...flags]);
    const current = currentVersion(world.engine);
    cpSync(
      join(world.engine, "versions", current),
      join(world.engine, "versions", "0.0.7"),
      { recursive: true },
    );
    forgeVersion(world.engine, "0.0.7");
    const marker = JSON.parse(
      readFileSync(join(world.engine, "engine.json"), "utf8"),
    );
    marker.quarantined = sealLock(
      { ids: ["0.0.7"] },
      { key: readLockKey(world.engine), workspace: world.engine },
    );
    writeFileSync(join(world.engine, "engine.json"), JSON.stringify(marker));
    const before = keyOf();
    const result = await world.mca([...quiet, ...flags]);
    assert.match(result.out, /key that signs install records was replaced/);
    assert.notDeepEqual(keyOf(), before);
    assert.equal(existsSync(join(world.engine, "quarantine", "0.0.7")), true);
  });
}

test("MCA-93: the quarantine keeps the newest versions only", async () => {
  await plantUnvouched();
  for (const id of ["a1", "a2", "a3", "a4", "a5"]) {
    const dir = join(world.engine, "quarantine", id);
    mkdirSync(dir, { recursive: true });
  }
  await world.mca(quiet);
  assert.equal(readdirSync(join(world.engine, "quarantine")).length, 3);
});

test("MCA-93: the same unvouched versions rotate the key only once", async () => {
  await plantUnvouched();
  await world.mca(quiet);
  const after = keyOf();
  const again = await world.mca(quiet);
  assert.doesNotMatch(again.out, /key that signs install records was replaced/);
  assert.deepEqual(keyOf(), after);
});

test("MCA-93: an engine with nothing unvouched keeps its key and registry", async () => {
  await world.mca(quiet);
  const before = keyOf();
  const result = await world.mca(["upgrade"]);
  assert.doesNotMatch(
    result.out,
    /key that signs install records was replaced/,
  );
  assert.deepEqual(keyOf(), before);
});

const PLAN_LINE =
  "Going on replaces the key that signs install records and clears the workspace list; each workspace needs mca init once.";

test("MCA-99: the init plan says what applying does before it asks", async () => {
  await plantUnvouched();
  const result = await world.mca([...quiet, "--dry-run"]);
  assert.match(result.out, new RegExp(PLAN_LINE));
  assert.match(result.out, /cannot verify: 0\.0\.5/);
});

for (const { mode, flags } of linkModes) {
  test(`MCA-99: the note names every cleared workspace, this one included, and the versions (${mode})`, async () => {
    const other = await plantUnvouched(flags);
    const result = await world.mca([...quiet, ...flags]);
    assert.match(result.out, /every workspace, this one too/);
    assert.match(result.out, /0\.0\.5/);
    assert.ok(result.out.includes(realpathSync.native(other)));
    assert.ok(result.out.includes(realpathSync.native(world.ws)));
    assert.doesNotMatch(result.out, /each other workspace/);
  });
}

test("MCA-99: upgrade shows the plan line and asks before rotating unless --yes", async () => {
  await plantUnvouched();
  const before = keyOf();
  const declined = await world.mca(["upgrade"], {
    confirm: async () => false,
  });
  assert.equal(declined.code, 1);
  assert.match(declined.out, new RegExp(PLAN_LINE));
  assert.match(declined.err, /ABORTED/);
  assert.deepEqual(keyOf(), before);
  const accepted = await world.mca(["upgrade", "--yes"], {
    confirm: async () => false,
  });
  assert.equal(accepted.code, 0, accepted.err);
  assert.notDeepEqual(keyOf(), before);
});

test("MCA-100: a local build says to use a separate engine for local checkouts", async () => {
  await world.mca(quiet, {
    packageRoot: release("0.0.5", { local: true }).dir,
  });
  forgeVersion(world.engine, currentVersion(world.engine));
  const local = release("0.0.6", { local: true });
  const result = await world.mca(quiet, { packageRoot: local.dir });
  assert.match(result.out, /key that signs install records was replaced/);
  assert.match(result.out, /MCA_ENGINE_HOME=<dir>/);
});

test("MCA-93: upgrade over an unvouched current version rotates the key and says so", async () => {
  await world.mca(quiet, { packageRoot: release("0.0.5").dir });
  forgeVersion(world.engine, "0.0.5");
  const before = keyOf();
  const result = await world.mca(["upgrade", "--yes"]);
  assert.equal(result.code, 0, result.err);
  assert.match(result.out, /key that signs install records was replaced/);
  assert.notDeepEqual(keyOf(), before);
});
