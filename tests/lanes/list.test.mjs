import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { renameSync } from "node:fs";
import { join } from "node:path";
import { checkLanes } from "../../payload/core/lib/doctor/lanes.mjs";
import { makeLaneWorld, withLaneWorld } from "../helpers/git-repo.mjs";
import { mcaBin } from "../helpers/compiler-fixture.mjs";

const DAY = 24 * 60 * 60 * 1000;

function doctor(world, now = Date.now()) {
  const checks = [];
  checkLanes((id, status, message) => checks.push({ id, status, message }), {
    ws: world.workspace,
    env: world.env,
    now,
  });
  return checks;
}

test(
  "list shows this workspace's lanes with base, branch and changed count",
  withLaneWorld((world) => {
    assert.equal(world.lane(["list"]).out, "no lanes\n");
    const lane = world.open("one");
    world.open("two");
    lane.put("src/app.txt", "x\n");
    lane.put("new.txt", "x\n");
    const base = world.git("rev-parse", "HEAD").slice(0, 7);
    const rows = world.lane(["list"]).out.trimEnd().split("\n");
    assert.equal(rows.length, 2);
    assert.equal(
      rows[0],
      `alpha  lane=one  base=${base}  branch=main  changed=2  ${lane.dir}`,
    );
    assert.match(rows[1], /lane=two .* changed=0 /);
    const other = makeLaneWorld();
    try {
      const env = { MCA_LANES_DIR: world.lanes };
      assert.equal(other.lane(["list"], { env }).out, "no lanes\n");
    } finally {
      other.dispose();
    }
  }),
);

for (const argv of [
  [],
  ["merge"],
  ["open", "alpha"],
  ["open", "alpha", "one", "extra"],
  ["open", "alpha", "one", "--force"],
  ["land", "alpha", "one", "extra"],
  ["land", "alpha", "one", "--touches"],
  ["drop", "alpha"],
  ["list", "alpha"],
  ["list", "--bogus"],
]) {
  test(
    `lane ${argv.join(" ") || "without arguments"} is a usage error`,
    withLaneWorld((world) => {
      const result = world.lane(argv);
      assert.equal(result.code, 2);
      assert.match(result.err, /^(lane: .*\n)?Usage: mca\.mjs lane open/);
    }),
  );
}

test(
  "an unknown lane flag is named before the usage",
  withLaneWorld((world) => {
    const result = world.lane(["drop", "alpha", "one", "--forse"]);
    assert.equal(result.code, 2);
    assert.match(result.err, /^lane: Unknown option '--forse'.*\nUsage: /);
  }),
);

test(
  "mca.mjs dispatches lane",
  withLaneWorld((world) => {
    const run = spawnSync(
      process.execPath,
      [mcaBin, "lane", "list", "--workspace", world.workspace],
      { encoding: "utf8", env: world.env },
    );
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stdout, "no lanes\n");
  }),
);

test(
  "doctor lanes: none, one open, one old, one whose base left main",
  withLaneWorld((world) => {
    assert.deepEqual(doctor(world), [
      { id: "lanes", status: "ok", message: "0 open lane(s)" },
    ]);
    world.open("one");
    assert.equal(doctor(world)[0].message, "1 open lane(s)");
    const [old] = doctor(world, Date.now() + 8 * DAY);
    assert.equal(old.status, "warn");
    assert.match(old.message, /alpha one is older than 7 days/);
    world.git("commit", "-q", "--amend", "-m", "chore: rewritten");
    const [moved] = doctor(world);
    assert.equal(moved.status, "warn");
    assert.match(moved.message, /left the main history/);
  }),
);

test(
  "doctor lanes warns about a refused lanes folder",
  withLaneWorld((world) => {
    const env = { MCA_LANES_DIR: join(world.workspace, "lanes") };
    const [check] = doctor({ workspace: world.workspace, env });
    assert.equal(check.status, "warn");
    assert.match(check.message, /inside the workspace/);
  }),
);

test(
  "doctor lanes says a lane lost its repo, not that history moved",
  withLaneWorld((world) => {
    world.open("one");
    renameSync(world.repo, `${world.repo}-moved`);
    const [check] = doctor(world);
    assert.equal(check.status, "warn");
    assert.match(check.message, /alpha one has lost its repo/);
    assert.doesNotMatch(check.message, /main history/);
    renameSync(`${world.repo}-moved`, world.repo);
  }),
);
