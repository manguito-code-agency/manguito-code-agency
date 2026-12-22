import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  anySkillFetcher,
  clonePackage,
  makeWorld,
  repoRelease,
} from "../helpers/mca-fixture.mjs";

const HOOKS = ".agents/hooks.json";
const OVERLAY = ".agents/overlay/roles/seeker.md";
const ROLE_TEXT =
  "---\nname: seeker\ndescription: team helper\ntier: fast\neffort: low\naccess: read-only\nalwaysOn: false\ntools: [read]\nhelperOf: [feature-engineer]\n---\n\nRead only.\n";
const USER_HOOKS =
  '{\n    "team-check": {\n        "PreToolUse": [{ "command": "./check.sh" }]\n    }\n}\n';

const HARNESSES = ["claude", "antigravity", "claude,antigravity"];

let world;

beforeEach(() => {
  world = makeWorld();
  world.box.write(`ws/${OVERLAY}`, ROLE_TEXT);
});

afterEach(() => world.cleanup());

const init = async (harness, extra = []) => {
  const result = await world.mca([
    "init",
    "--yes",
    "--no-third-party",
    "--trust-kit-json",
    "--harness",
    harness,
    ...extra,
  ]);
  assert.equal(result.code, 0, result.out + result.err);
  return result;
};

const mustRun = async (argv, extra) => {
  const result = await world.mca(argv, extra);
  assert.equal(result.code, 0, result.out + result.err);
  return result;
};

const helpers = () => world.json(HOOKS).helpers;

const CORE_HELPERS = {
  planner: ["explorer", "researcher"],
  "ui-design-specialist": ["copywriter"],
};
const ALL_HELPERS = { "feature-engineer": ["seeker"], ...CORE_HELPERS };

const uninstall = () => mustRun(["uninstall", "--yes"]);

async function lifecycle() {
  await mustRun(["sync"]);
  assert.deepEqual(helpers(), ALL_HELPERS);
  const pkg = clonePackage(world.box, {
    version: "9.9.9",
    lists: [repoRelease],
  });
  await mustRun(["upgrade"], { packageRoot: pkg });
  assert.deepEqual(helpers(), ALL_HELPERS);
  await mustRun(["upgrade", "--rollback", "--yes"], { packageRoot: pkg });
  assert.deepEqual(helpers(), ALL_HELPERS);
  await uninstall();
}

for (const harness of HARNESSES) {
  test(`${harness}: the kit-made hooks.json goes away on uninstall`, async () => {
    await init(harness);
    assert.ok(helpers());
    assert.equal(world.entry(HOOKS).mode, "created");
    await lifecycle();
    assert.equal(world.exists(HOOKS), false);
  });

  test(`${harness}: a user's hooks.json comes back byte for byte`, async () => {
    world.box.write(`ws/${HOOKS}`, USER_HOOKS);
    await init(harness);
    assert.ok(helpers());
    assert.ok(world.json(HOOKS)["team-check"]);
    await lifecycle();
    assert.equal(world.read(HOOKS), USER_HOOKS);
  });

  test(`${harness}: the plan and the summary list hooks.json once`, async () => {
    const plan = await init(harness, ["--dry-run"]);
    const listed = (text) =>
      text.split("\n").filter((line) => line.includes(HOOKS));
    assert.equal(listed(plan.out).length, 1, plan.out);
    const done = await init(harness);
    const [planned, report] = done.out.split("\nChanged:\n");
    assert.equal(listed(planned).length, 1, planned);
    assert.equal(listed(report).length, 1, report);
  });
}

test("a hook the user adds after init stays when uninstall strips the helpers", async () => {
  await init("claude");
  const mine = { PreToolUse: [{ command: "./mine.sh" }] };
  writeFileSync(
    join(world.ws, HOOKS),
    `${JSON.stringify({ ...world.json(HOOKS), mine }, null, 2)}\n`,
  );
  await uninstall();
  assert.deepEqual(world.json(HOOKS), { mine });
});

for (const [title, before, after] of [
  ["kit-made file", null, false],
  ["user file", USER_HOOKS, true],
]) {
  test(`helpers added by a later sync are removed: ${title}`, async () => {
    const overlay = join(world.ws, OVERLAY);
    if (before !== null) world.box.write(`ws/${HOOKS}`, before);
    writeFileSync(overlay, ROLE_TEXT.replace(/helperOf.*\n/, ""));
    await init("claude");
    writeFileSync(overlay, ROLE_TEXT);
    await mustRun(["sync"]);
    assert.ok(helpers());
    await uninstall();
    assert.equal(world.exists(HOOKS), after);
    if (after) assert.deepEqual(world.json(HOOKS), JSON.parse(before));
  });
}

test("a fresh install lists third-party skills on the first compile", async () => {
  writeFileSync(
    join(world.ws, OVERLAY),
    ROLE_TEXT.replace("helperOf:", "skills: [diagram-design]\nhelperOf:"),
  );
  const result = await world.mca(["init", "--yes", "--trust-kit-json"], {
    fetcher: anySkillFetcher,
  });
  assert.equal(result.code, 0, result.out + result.err);
  assert.match(
    world.read(".claude/agents/seeker.md"),
    /^skills:(.|\n)*?diagram-design/m,
  );
  const report = result.out.split("\nChanged:\n")[1];
  assert.equal(report.match(/ \.claude\/agents\//g)?.length, 1, report);
  assert.equal(world.exists(".agents/.backup"), false);
});
