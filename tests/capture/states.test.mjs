import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { shoot } from "./helpers.mjs";

const inputs = (result) =>
  result.sent
    .filter(({ method }) => /^(Input\.|DOM\.focus)/.test(method))
    .map(({ method, params }) => params.type ?? method);

const states = [
  ["no state", {}, []],
  ["--hover", { hover: "#a" }, ["mouseMoved"]],
  ["--focus", { focus: "#a" }, ["rawKeyDown", "keyUp", "DOM.focus"]],
  [
    "both",
    { hover: "#a", focus: "#b" },
    ["rawKeyDown", "keyUp", "DOM.focus", "mouseMoved"],
  ],
];

for (const [name, flags, expected] of states) {
  test(`${name}: input sent before the picture`, async () => {
    const result = await shoot({ flags });
    assert.equal(result.code, 0, result.err);
    assert.deepEqual(inputs(result), expected);
  });
}

test("--hover moves to the middle of the element", async () => {
  const result = await shoot({ flags: { hover: "#a" } });
  assert.deepEqual(result.paramsOf("Input.dispatchMouseEvent"), [
    { type: "mouseMoved", x: 20, y: 40 },
  ]);
});

const stateFailures = [
  ["--hover", { hover: "#missing" }, "ok", /^no element matches --hover #mi/m],
  ["--focus", { focus: "#missing" }, "ok", /^no element matches --focus #mi/m],
  ["--focus", { focus: "p" }, "unfocusable", /^--focus p: the element is hid/m],
];

for (const [name, flags, mode, message] of stateFailures) {
  test(`${name} ${mode} ${Object.values(flags)}: fails, nothing left`, async () => {
    const result = await shoot({ flags, mode });
    assert.equal(result.code, 1);
    assert.match(result.err, message);
    assert.deepEqual(result.files, []);
    assert.deepEqual(result.left, []);
  });
}

test("a <width>x<height> size is emulated and named", async () => {
  const result = await shoot({ flags: { sizes: "1920x1080,600x400" } });
  assert.equal(result.code, 0, result.err);
  assert.deepEqual(
    result
      .paramsOf("Emulation.setDeviceMetricsOverride")
      .map(({ width, height, mobile }) => [width, height, mobile]),
    [
      [1920, 1080, false],
      [600, 400, true],
    ],
  );
  assert.deepEqual(result.files, [
    "home-default-1920x1080-before.webp",
    "home-default-600x400-before.webp",
  ]);
});

for (const sizes of ["199x400", "400x4097", "400x", "x400", "0400x400"]) {
  test(`size ${sizes} is refused`, async () => {
    const result = await shoot({ flags: { sizes } });
    assert.equal(result.code, 2);
    assert.match(result.err, /--sizes takes/);
    assert.equal(result.calls.length, 0);
  });
}

test("a page that never loads ends at the run limit with exit 3", async () => {
  const result = await shoot({
    mode: "no-load",
    timings: { runMs: 300, quietMs: 20, idleMs: 100, exitMs: 2000 },
  });
  assert.equal(result.code, 3);
  assert.match(result.err, /^capture timeout after 0\.3 s: the page did not/m);
  assert.deepEqual(result.files, []);
  assert.deepEqual(result.left, []);
});

test("Ctrl-C closes the browser and removes its folder", async () => {
  const signals = new EventEmitter();
  const timer = setTimeout(() => signals.emit("SIGINT"), 500);
  const result = await shoot({ mode: "no-load", signals });
  clearTimeout(timer);
  assert.equal(result.code, 1);
  assert.match(result.err, /^capture interrupted$/m);
  assert.deepEqual(result.left, []);
  assert.equal(signals.listenerCount("SIGINT"), 0);
});
