import assert from "node:assert/strict";

const SMALL_SIZE = 1500;
const BIG_SIZE = 30000;
const SMALL_RUNS = 7;
const BIG_RUNS = 15;
const WARM_RUNS = 2;
const GROWTH_ALLOWED = 80;
const NOISE_FLOOR_MS = 0.25;

function fastest(prepare, size, runs, enough = 0) {
  let best = Infinity;
  for (let run = 0; run < runs && best > enough; run += 1) {
    const work = prepare(size);
    const started = process.hrtime.bigint();
    work();
    best = Math.min(best, Number(process.hrtime.bigint() - started) / 1e6);
  }
  return best;
}

export function assertLinear(prepare) {
  fastest(prepare, SMALL_SIZE, WARM_RUNS);
  const small = fastest(prepare, SMALL_SIZE, SMALL_RUNS);
  const allowed = Math.max(small, NOISE_FLOOR_MS) * GROWTH_ALLOWED;
  const big = fastest(prepare, BIG_SIZE, BIG_RUNS, allowed);
  assert.ok(
    big <= allowed,
    `${BIG_SIZE / SMALL_SIZE}x the input took ${big.toFixed(2)} ms against ${small.toFixed(2)} ms (allowed ${allowed.toFixed(2)} ms)`,
  );
}
