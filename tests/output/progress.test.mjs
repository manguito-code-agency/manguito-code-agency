import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { createTerminal } from "../../src/output/terminal.mjs";
import { createProgress } from "../../src/output/progress.mjs";
import { makeStream, makeTimers, ESC } from "../helpers/fake-terminal.mjs";

function setup({ stream = {}, env = {}, platform = "darwin" } = {}) {
  const writes = [];
  const timers = makeTimers();
  const term = createTerminal({
    stream: makeStream(stream),
    env,
    platform,
  });
  const interrupts = {
    handlers: [],
    unsubscribed: 0,
    subscribe(handler) {
      interrupts.handlers.push(handler);
      return () => {
        interrupts.unsubscribed += 1;
      };
    },
  };
  const progress = createProgress({
    term,
    write: (text) => writes.push(text),
    timers,
    interrupts,
  });
  return { progress, writes, timers, interrupts };
}

const CLEAR = `\r${ESC}[2K`;
const plain = { NO_COLOR: "1" };

describe("TTY", () => {
  test("draws the first frame, animates, then rewrites with a check", async () => {
    const { progress, writes, timers } = setup({ env: plain });
    progress.plan(8);
    await progress.step("Linking the core", async () => {
      timers.tick();
      timers.tick();
    });
    assert.deepEqual(writes, [
      `${CLEAR}[1/8] Linking the core… ⠋`,
      `${CLEAR}[1/8] Linking the core… ⠙`,
      `${CLEAR}[1/8] Linking the core… ⠹`,
      `${CLEAR}[1/8] Linking the core… ✓\n`,
    ]);
  });

  test("the interval is 80 ms, unref'd and cleared", async () => {
    const { progress, timers } = setup({ env: plain });
    await progress.step("One", () => {});
    assert.equal(timers.handles.length, 1);
    assert.equal(timers.handles[0].ms, 80);
    assert.equal(timers.handles[0].unrefed, true);
    assert.equal(timers.handles[0].cleared, true);
  });

  test("an interrupt mid-spinner stops the timer and ends the line", async () => {
    const { progress, writes, timers, interrupts } = setup({ env: plain });
    await progress.step("Fetching", () => {
      interrupts.handlers[0]();
    });
    assert.equal(writes.includes("\n"), true);
    assert.equal(
      timers.handles.every((h) => h.cleared),
      true,
    );
    assert.equal(interrupts.unsubscribed, 1);
  });

  test("a throw shows a cross, clears the interval and rethrows", async () => {
    const { progress, writes, timers } = setup({ env: plain });
    const boom = new Error("boom");
    await assert.rejects(
      progress.step("Fetching", () => {
        throw boom;
      }),
      boom,
    );
    assert.equal(writes.at(-1), `${CLEAR}[1/1] Fetching… ✗\n`);
    assert.equal(timers.handles[0].cleared, true);
  });

  test("a rejected promise behaves the same", async () => {
    const { progress, writes } = setup({ env: plain });
    await assert.rejects(
      progress.step("Fetching", () => Promise.reject(new Error("x"))),
    );
    assert.equal(writes.at(-1), `${CLEAR}[1/1] Fetching… ✗\n`);
  });

  test("returns the step's value and counts steps", async () => {
    const { progress, writes } = setup({ env: plain });
    progress.plan(2);
    assert.equal(await progress.step("A", () => 7), 7);
    await progress.step("B", () => {});
    assert.match(writes.at(-1), /\[2\/2\] B… ✓/);
  });

  test("add grows the total", async () => {
    const { progress, writes } = setup({ env: plain });
    progress.plan(1);
    progress.add(2);
    await progress.step("A", () => {});
    assert.match(writes[0], /\[1\/3\]/);
  });

  test("the total never falls behind the step number", async () => {
    const { progress, writes } = setup({ env: plain });
    await progress.step("A", () => {});
    await progress.step("B", () => {});
    assert.match(writes.at(-1), /\[2\/2\] B/);
  });

  test("colour wraps the glyph, never the line clear", async () => {
    const { progress, writes } = setup();
    await progress.step("A", () => {});
    assert.match(writes.at(-1), new RegExp(`${ESC}\\[32m✓${ESC}\\[0m\\n$`));
  });

  test("labels are sanitized and the line fits the terminal", async () => {
    const { progress, writes } = setup({
      env: plain,
      stream: { columns: 20 },
    });
    await progress.step(`bad${ESC}[2Kname that is much too long`, () => {});
    assert.ok(!writes[0].slice(CLEAR.length).includes(ESC));
    assert.ok(writes[0].slice(CLEAR.length).length <= 19);
  });

  test("around clears the line, runs, and redraws the live step", async () => {
    const { progress, writes } = setup({ env: plain });
    await progress.step("A", async () => {
      progress.around(() => writes.push("message\n"));
    });
    assert.equal(writes[1], CLEAR);
    assert.equal(writes[2], "message\n");
    assert.equal(writes[3], `${CLEAR}[1/1] A… ⠋`);
  });

  test("around with no live step just runs", () => {
    const { progress, writes } = setup({ env: plain });
    progress.around(() => writes.push("message\n"));
    assert.deepEqual(writes, ["message\n"]);
  });

  test("pause clears the line and stops the spinner until resumed", async () => {
    const { progress, writes, timers } = setup({ env: plain });
    await progress.step("A", async () => {
      const resume = progress.pause();
      assert.equal(writes.at(-1), CLEAR);
      assert.equal(timers.handles[0].cleared, true);
      writes.push("question?");
      resume();
      assert.equal(timers.handles.length, 2);
      assert.match(writes.at(-1), /\[1\/1\] A… ⠋/);
    });
    assert.match(writes.at(-1), /✓\n$/);
  });
});

describe("for a person", () => {
  const rows = [
    ["a quick step is written once", {}, 0, ["… ⠋", "\b✓\n"]],
    ["ticks redraw the glyph only", {}, 2, ["… ⠋", "\b⠙", "\b⠹", "\b✓\n"]],
    ["a cleared step leaves nothing", { transient: true }, 0, ["… ⠋", ""]],
  ];
  for (const [name, style, ticks, tails] of rows) {
    test(name, async () => {
      const { progress, writes, timers } = setup({ env: plain });
      progress.style({ append: true, ...style });
      await progress.step("A", () => {
        for (let at = 0; at < ticks; at += 1) timers.tick();
      });
      const [first, ...rest] = tails;
      assert.deepEqual(writes, [
        `${CLEAR}[1/1] A${first}`,
        ...rest.map((tail) => tail || CLEAR),
      ]);
    });
  }

  test("MCA_PLAIN prints one line and starts no timer", async () => {
    const { progress, writes, timers } = setup({ env: { MCA_PLAIN: "1" } });
    await progress.step("A", () => {});
    assert.deepEqual(writes, ["[1/1] A...\n"]);
    assert.equal(timers.handles.length, 0);
  });
});

describe("ASCII glyphs", () => {
  const legacy = { env: plain, platform: "win32" };

  test("uses dots, a slash spinner, ok and failed", async () => {
    const { progress, writes, timers } = setup(legacy);
    await progress.step("A", () => timers.tick());
    assert.deepEqual(writes, [
      `${CLEAR}[1/1] A... |`,
      `${CLEAR}[1/1] A... /`,
      `${CLEAR}[1/1] A... ok\n`,
    ]);
  });

  test("failure says failed", async () => {
    const { progress, writes } = setup(legacy);
    await assert.rejects(
      progress.step("A", () => {
        throw new Error("x");
      }),
    );
    assert.equal(writes.at(-1), `${CLEAR}[1/1] A... failed\n`);
  });
});

describe("not a terminal", () => {
  const dumb = { stream: { isTTY: false } };

  test("one plain line per step, no escape and no timer", async () => {
    const { progress, writes, timers } = setup(dumb);
    progress.plan(2);
    await progress.step("Linking the core", () => {});
    await progress.step("Writing agent files", () => {});
    assert.deepEqual(writes, [
      "[1/2] Linking the core...\n",
      "[2/2] Writing agent files...\n",
    ]);
    assert.equal(timers.handles.length, 0);
    assert.ok(!writes.join("").includes(ESC));
  });

  test("a failing step prints its line once and rethrows", async () => {
    const { progress, writes } = setup(dumb);
    await assert.rejects(
      progress.step("A", () => {
        throw new Error("x");
      }),
    );
    assert.deepEqual(writes, ["[1/1] A...\n"]);
  });

  test("around and pause are plain pass-throughs", async () => {
    const { progress, writes } = setup(dumb);
    await progress.step("A", async () => {
      progress.around(() => writes.push("m\n"));
      progress.pause()();
    });
    assert.deepEqual(writes, ["[1/1] A...\n", "m\n"]);
  });

  test("a hostile label loses its escape", async () => {
    const { progress, writes } = setup(dumb);
    await progress.step(`a${ESC}[2Kb`, () => {});
    assert.deepEqual(writes, ["[1/1] ab...\n"]);
  });
});
