import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { assistantUsage, usageBlock } from "../helpers/transcript-turn.mjs";
import {
  NOW,
  OTHER_SESSION,
  makeWorld,
  runCost,
  runJson,
  writeMain,
} from "../helpers/cost-world.mjs";
import { HOUR, limitWindow, runStatusline, statusInput } from "./helpers.mjs";

const DAY = 24 * HOUR;

let world;
beforeEach(() => {
  world = makeWorld();
});
afterEach(() => rmSync(world.root, { recursive: true, force: true }));

const turn = (id, input, hoursAgo) =>
  assistantUsage({
    id,
    usage: usageBlock(input, 0, 0, 0, 0),
    at: new Date(NOW - hoursAgo * HOUR * 1000).toISOString(),
  });

function chats() {
  writeMain(world, [turn("m1", 100, 1)]);
  writeMain(world, [turn("o1", 300, 1), turn("o2", 100, 4)], {
    session: OTHER_SESSION,
  });
}

const session = limitWindow(NOW, 40, 2 * HOUR);
const week = limitWindow(NOW, 60, 3 * DAY);

async function save(limits, at = NOW) {
  await runStatusline(statusInput(limits), {
    env: world.env,
    now: () => at,
  });
}

const cases = [
  [
    "both windows",
    { five_hour: session, seven_day: week },
    "This chat: ≈10% of the current session window, ≈12% of the weekly limit",
    "(session 40% used, week 60% used)",
    { session: 10, week: 12 },
  ],
  [
    "the session window only",
    { five_hour: session },
    "This chat: ≈10% of the current session window, weekly limit % needs /usage",
    "(session 40% used)",
    { session: 10, week: null },
  ],
  [
    "the week only",
    { seven_day: week },
    "This chat: session window % needs /usage, ≈12% of the weekly limit",
    "(week 60% used)",
    { session: null, week: 12 },
  ],
];

for (const [label, limits, line, used, percents] of cases) {
  test(`cost shows ${label}`, async () => {
    chats();
    await save(limits);
    const { out } = runCost(world);
    assert.ok(out.includes(`${line}\n`), out);
    assert.ok(out.includes(`from the status line ${used}.`), out);
    assert.match(out, /Estimate: /);
    assert.match(out, /Local transcripts only/);
    const { share } = runJson(world).data;
    assert.deepEqual(share.limitPercent, percents);
    assert.equal(share.estimate, true);
  });
}

test("json names each fresh window and its reset", async () => {
  chats();
  await save({ five_hour: session });
  const { share } = runJson(world).data;
  assert.deepEqual(share.account, {
    session: {
      usedPercent: 40,
      resetsAt: new Date(session.resets_at * 1000).toISOString(),
    },
    week: null,
  });
  assert.equal(
    share.windowStartedAt,
    new Date((session.resets_at - 5 * HOUR) * 1000).toISOString(),
  );
});

test("figures past their reset leave the output as it was", async () => {
  chats();
  const plain = [runCost(world).out, runJson(world).out];
  const before = NOW - 8 * DAY * 1000;
  await save(
    {
      five_hour: limitWindow(before, 40, HOUR),
      seven_day: limitWindow(before, 60, DAY),
    },
    before,
  );
  assert.deepEqual([runCost(world).out, runJson(world).out], plain);
});
