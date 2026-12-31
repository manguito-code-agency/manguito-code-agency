import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { setImmediate as tick } from "node:timers/promises";
import { pickList, rawModeAvailable } from "../../src/output/pick-list.mjs";
import { makeStream, ESC } from "../helpers/fake-terminal.mjs";

const UP = `${ESC}[A`;
const DOWN = `${ESC}[B`;
const ENTER = "\r";
const CTRL_C = "\u0003";
const SHOW = `${ESC}[?25h`;
const PLAIN = { NO_COLOR: "1" };
const CONTROLS = new RegExp(`${ESC}\\[(?:\\?25[lh]|\\d*[AJ]|[0-9;]*m)`, "g");

const baseRows = () => [
  { label: "alpha", detail: "First one", ticked: true },
  { label: "beta", detail: "Second one" },
  { label: "gamma", ticked: false, locked: true, tags: ["not for this OS"] },
  { label: "delta", ticked: true, locked: true },
];

function makeInput({ isTTY = true, raw = true } = {}) {
  const input = new PassThrough();
  input.isTTY = isTTY;
  input.isRaw = false;
  input.rawCalls = [];
  if (raw) {
    input.setRawMode = (value) => {
      input.rawCalls.push(value);
      input.isRaw = value;
    };
  }
  return input;
}

function makeOutput({ rows = 40, ...options } = {}) {
  const output = Object.assign(new EventEmitter(), makeStream(options));
  output.rows = rows;
  output.text = () => output.writes.join("");
  output.screen = () => output.writes.at(-1).replace(CONTROLS, "");
  return output;
}

function makeSignals() {
  const signals = Object.assign(new EventEmitter(), { pid: 7, kills: [] });
  signals.kill = (pid, signal) => signals.kills.push([pid, signal]);
  return signals;
}

function open({
  rows = baseRows(),
  input = {},
  output = {},
  env = PLAIN,
  title,
} = {}) {
  const io = {
    input: makeInput(input),
    output: makeOutput(output),
    signals: makeSignals(),
  };
  const done = pickList(rows, { ...io, env, title, platform: "darwin" });
  return { ...io, done, rows };
}

async function press(session, ...keys) {
  for (const key of keys) {
    session.input.write(key);
    await tick();
  }
}

const labels = (result) => result.picked.map((row) => row.label);

function assertRestored({ input, output, signals }) {
  assert.equal(input.isRaw, false);
  assert.equal(input.isPaused(), true);
  for (const name of ["data", "end", "error"]) {
    assert.equal(input.listenerCount(name), 0, name);
  }
  assert.equal(output.listenerCount("resize"), 0);
  assert.deepEqual(signals.eventNames(), []);
  assert.ok(output.text().includes(SHOW));
}

describe("rawModeAvailable", () => {
  const cases = [
    ["a terminal", {}, {}, {}, true],
    ["piped input", { isTTY: false }, {}, {}, false],
    ["no setRawMode", { raw: false }, {}, {}, false],
    ["piped output", {}, { isTTY: false }, {}, false],
    ["a dumb terminal", {}, {}, { TERM: "dumb" }, false],
  ];
  for (const [name, input, output, env, want] of cases) {
    test(name, () => {
      const got = rawModeAvailable({
        input: makeInput(input),
        output: makeOutput(output),
        env,
      });
      assert.equal(got, want);
    });
  }
});

describe("raw mode keys", () => {
  const cases = [
    ["enter keeps the pre-ticks", [ENTER], ["alpha", "delta"]],
    ["space unticks", [" ", ENTER], ["delta"]],
    ["down then space", [DOWN, " ", ENTER], ["alpha", "beta", "delta"]],
    [
      "up wraps to the last row",
      [UP, UP, UP, " ", ENTER],
      ["alpha", "beta", "delta"],
    ],
    ["a ticks all but locked", ["a", ENTER], ["alpha", "beta", "delta"]],
    ["n unticks all but locked", ["n", ENTER], ["delta"]],
    [
      "space skips a locked off row",
      [DOWN, DOWN, " ", ENTER],
      ["alpha", "delta"],
    ],
    ["space skips a locked on row", [UP, " ", ENTER], ["alpha", "delta"]],
    [
      "several keys in one chunk",
      [`${DOWN} ${ENTER}`],
      ["alpha", "beta", "delta"],
    ],
    [
      "unknown keys do nothing",
      ["z", "i", "\u0001", ENTER],
      ["alpha", "delta"],
    ],
  ];
  for (const [name, keys, want] of cases) {
    test(name, async () => {
      const session = open();
      await press(session, ...keys);
      const result = await session.done;
      assert.equal(result.cancelled, false);
      assert.deepEqual(labels(result), want);
      assertRestored(session);
    });
  }

  test("picked rows are the caller's objects, left unchanged", async () => {
    const session = open();
    await press(session, "n", ENTER);
    const { picked } = await session.done;
    assert.equal(picked[0], session.rows[3]);
    assert.equal(session.rows[0].ticked, true);
  });

  for (const [name, key] of [
    ["q", "q"],
    ["Esc", ESC],
  ]) {
    test(`${name} cancels`, async () => {
      const session = open();
      await press(session, key);
      assert.deepEqual(await session.done, { cancelled: true, picked: [] });
      assert.deepEqual(session.signals.kills, []);
      assertRestored(session);
    });
  }

  test("end of input cancels", async () => {
    const session = open();
    session.input.end();
    assert.equal((await session.done).cancelled, true);
    assert.equal(session.input.isRaw, false);
  });
});

describe("every exit restores the terminal", () => {
  const interrupts = [
    ["Ctrl-C", (s) => s.input.write(CTRL_C), "SIGINT"],
    ["SIGINT", (s) => s.signals.emit("SIGINT"), "SIGINT"],
    ["SIGTERM", (s) => s.signals.emit("SIGTERM"), "SIGTERM"],
  ];
  for (const [name, fire, signal] of interrupts) {
    test(name, async () => {
      const session = open();
      fire(session);
      assert.equal((await session.done).cancelled, true);
      assert.deepEqual(session.signals.kills, [[7, signal]]);
      assertRestored(session);
    });
  }

  test("process exit", () => {
    const session = open();
    session.signals.emit("exit");
    assertRestored(session);
  });

  const boom = new Error("boom");
  const failures = [
    [
      "a throwing onInspect",
      () => {
        throw boom;
      },
    ],
    ["a rejecting onInspect", () => Promise.reject(boom)],
  ];
  for (const [name, onInspect] of failures) {
    test(name, async () => {
      const session = open({ rows: [{ label: "x", onInspect }] });
      const rejected = assert.rejects(session.done, boom);
      await press(session, "i");
      await rejected;
      assertRestored(session);
    });
  }

  test("a write that throws while drawing", async () => {
    const session = open();
    const write = session.output.write;
    session.output.write = (text) => {
      if (text.includes("alpha")) throw boom;
      return write(text);
    };
    const rejected = assert.rejects(session.done, boom);
    await press(session, DOWN);
    await rejected;
    assertRestored(session);
  });

  test("an input error", async () => {
    const session = open();
    session.input.emit("error", boom);
    await assert.rejects(session.done, boom);
    assert.equal(session.input.isRaw, false);
  });

  test("a flowing raw input stays flowing and raw", async () => {
    const input = makeInput();
    input.isRaw = true;
    input.resume();
    const output = makeOutput();
    const signals = makeSignals();
    const done = pickList(baseRows(), {
      input,
      output,
      signals,
      env: PLAIN,
    });
    await press({ input }, ENTER);
    await done;
    assert.equal(input.isRaw, true);
    assert.equal(input.isPaused(), false);
    assert.equal(input.listenerCount("data"), 0);
  });
});

describe("inspect", () => {
  const spyRows = (calls) => [
    { label: "one", onInspect: (row) => calls.push(row.label) },
    { label: "two" },
  ];

  test("runs, waits for a key, then returns to the list", async () => {
    const calls = [];
    const session = open({ rows: spyRows(calls) });
    await press(session, "i");
    assert.deepEqual(calls, ["one"]);
    assert.match(session.output.screen(), /Press any key/);
    await press(session, "q");
    assert.match(session.output.screen(), /> \[ \] one/);
    await press(session, " ", ENTER);
    assert.deepEqual(labels(await session.done), ["one"]);
  });

  test("keys are ignored while it runs, Ctrl-C is not", async () => {
    const rows = [{ label: "slow", onInspect: () => new Promise(() => {}) }];
    const session = open({ rows });
    await press(session, "i", " ", ENTER, "q");
    assert.equal(session.input.isRaw, true);
    await press(session, CTRL_C);
    assert.equal((await session.done).cancelled, true);
    assertRestored(session);
  });
});

describe("screen", () => {
  const tagged = [
    {
      label: "tracker",
      detail: "Keeps tickets in step",
      ticked: true,
      tags: [{ text: "licence: none", flagged: true }, "network", "outside"],
    },
    { label: "helper", locked: true, tags: ["not for this OS"] },
  ];

  test("shows boxes, the cursor, tags and help", async () => {
    const session = open({ rows: tagged, title: "Plugins" });
    assert.equal(
      session.output.screen(),
      [
        "",
        `╭─ Plugins ${"─".repeat(56)}╮`,
        ...[
          "",
          "> [x] tracker - Keeps tickets in step",
          "      ! licence: none  network  outside",
          "─".repeat(62),
          "  [-] helper",
          "      not for this OS",
          "",
        ].map((line) => `│  ${line.padEnd(62)}  │`),
        `╰${"─".repeat(66)}╯`,
        "  1 of 2 ticked",
        "  up/down move  space toggle  a all  n none  enter apply",
        "  esc stop  [+] [-] locked",
        "",
      ].join("\n"),
    );
    await press(session, ENTER);
  });

  test("a flagged tag is red and marked in words", async () => {
    const session = open({ rows: tagged, env: {} });
    assert.ok(
      session.output.text().includes(`${ESC}[31m! licence: none${ESC}[0m`),
    );
    await press(session, ENTER);
  });

  test("a long explanation wraps under its row and is never cut", async () => {
    const detail = "adds a marked block to two shell files ".repeat(3).trim();
    const session = open({
      rows: [{ label: "path", detail }],
      output: { columns: 30 },
    });
    const lines = session.output.screen().split("\n");
    assert.ok(lines.every((line) => line.length <= 29));
    const joined = lines.map((line) => line.trim()).join(" ");
    assert.ok(joined.includes(detail), joined);
    await press(session, ENTER);
  });

  test("lines are cut to the width, tags wrap and stay whole", async () => {
    const rows = [
      {
        label: "name".repeat(20),
        detail: "d".repeat(80),
        tags: ["needs: aaaa, bbbb", "network", "x".repeat(50), "界".repeat(30)],
      },
    ];
    const session = open({ rows, output: { columns: 30 } });
    const lines = session.output.screen().split("\n");
    for (const line of lines) {
      const wide = [...line].filter((char) => char === "界").length;
      assert.ok([...line].length + wide <= 29, line);
    }
    const joined = lines.map((line) => line.trim()).join("");
    assert.equal(joined.split("x").length - 1, 50);
    assert.equal(joined.split("界").length - 1, 30);
    assert.match(joined, /needs: aaaa, bbbb/);
    await press(session, ENTER);
  });

  test("a long list scrolls inside the height", async () => {
    const rows = Array.from({ length: 30 }, (_, i) => ({ label: `row${i}` }));
    const session = open({ rows, output: { rows: 10 } });
    const seen = () => session.output.screen().split("\n").length - 1;
    assert.equal(seen(), 9);
    assert.match(session.output.screen(), /rows 1-7 of 30/);
    await press(session, UP);
    assert.equal(seen(), 9);
    assert.match(session.output.screen(), /> \[ \] row29/);
    assert.match(session.output.screen(), /rows 24-30 of 30/);
    await press(session, DOWN);
    assert.match(session.output.screen(), /> \[ \] row0/);
    await press(session, ENTER);
  });

  test("two terminal rows still show the current row", async () => {
    const rows = [{ label: "row0" }, { label: "row1" }];
    const session = open({ rows, output: { rows: 2 } });
    assert.match(session.output.screen(), /> \[ \] row0/);
    await press(session, DOWN);
    assert.match(session.output.screen(), /> \[ \] row1/);
    await press(session, ENTER);
  });

  test("a resize redraws over the reflowed frame", async () => {
    const session = open();
    session.output.columns = 20;
    session.output.rows = 8;
    session.output.emit("resize");
    const [erase, frame] = session.output.writes.slice(-2);
    const up = Number(erase.match(/\[(\d+)A/)[1]);
    assert.ok(up > 8, `moved up ${up}`);
    assert.ok(frame.split("\n").length - 1 <= 7);
    await press(session, ENTER);
  });

  const hostile = `a${ESC}[2J${ESC}]0;t\u0007b\r\nc\u009b\u202e\t`;
  const places = [
    ["label", { label: hostile }],
    ["detail", { label: "l", detail: hostile }],
    ["tag", { label: "l", tags: [hostile] }],
    ["flagged tag", { label: "l", tags: [{ text: hostile, flagged: true }] }],
  ];
  for (const [name, row] of places) {
    test(`a hostile ${name} cannot drive the terminal`, async () => {
      const session = open({ rows: [row] });
      const screen = session.output.screen();
      assert.match(screen, /ab c/);
      for (const bad of [ESC, "\r", "\u0007", "\u009b", "\u202e", "\t"]) {
        assert.ok(!screen.includes(bad), JSON.stringify(bad));
      }
      await press(session, ENTER);
    });
  }
});

describe("numbered fallback", () => {
  async function answer(text, options = {}) {
    const session = open({ input: { raw: false }, ...options });
    session.input.end(text);
    const result = await session.done;
    return { ...session, result, text: session.output.text() };
  }

  const cases = [
    ["blank keeps the pre-ticks", "\n", ["alpha", "delta"]],
    ["numbers toggle", "1 2\n\n", ["beta", "delta"]],
    ["commas and repeats", "2, 2,2\n\n", ["alpha", "beta", "delta"]],
    ["a ticks all", "a\n\n", ["alpha", "beta", "delta"]],
    ["n unticks all", "N\n\n", ["delta"]],
    ["CRLF input", "2\r\n\r\n", ["alpha", "beta", "delta"]],
  ];
  for (const [name, text, want] of cases) {
    test(name, async () => {
      const { result, input } = await answer(text);
      assert.deepEqual(labels(result), want);
      assert.equal(input.listenerCount("data"), 0);
      assert.deepEqual(input.rawCalls, []);
    });
  }

  const refusals = [
    ["a word", "yes", /Not understood: yes\./],
    ["zero", "0", /Not understood: 0\./],
    ["past the end", "9", /numbers from 1 to 4/],
    ["one bad token", "2 x", /Not understood: 2 x\./],
    ["a locked row", "2 3", /Row 3 is locked/],
    ["escape codes", `${ESC}[2Jzz`, /Not understood: zz\./],
  ];
  for (const [name, line, message] of refusals) {
    test(`${name} is refused and changes nothing`, async () => {
      const { result, text } = await answer(`${line}\n\n`);
      assert.match(text, message);
      assert.deepEqual(labels(result), ["alpha", "delta"]);
      assert.ok(!text.includes(ESC));
    });
  }

  for (const [name, text] of [
    ["end of input", ""],
    ["end of input after a toggle", "2\n"],
    ["q", "q\n"],
  ]) {
    test(`${name} cancels`, async () => {
      const { result } = await answer(text);
      assert.deepEqual(result, { cancelled: true, picked: [] });
    });
  }

  test("an input that already ended cancels", async () => {
    const input = makeInput({ isTTY: false });
    input.resume();
    input.end();
    await new Promise((resolve) => input.once("end", resolve));
    const got = await pickList(baseRows(), {
      input,
      output: makeOutput({ isTTY: false }),
      env: PLAIN,
    });
    assert.equal(got.cancelled, true);
  });

  test("prints a numbered list and the prompt", async () => {
    const { text } = await answer("\n", { title: "Skills" });
    assert.equal(
      text,
      [
        "Skills",
        "1. [x] alpha - First one",
        "2. [ ] beta - Second one",
        "3. [-] gamma",
        "      not for this OS",
        "4. [+] delta",
        "[+] [-] = locked",
        "Numbers to toggle (e.g. 1 3), a = all, n = none, enter = done (q = stop): ",
      ].join("\n"),
    );
  });
});

test("no rows resolves at once", async () => {
  const session = open({ rows: [] });
  assert.deepEqual(await session.done, { cancelled: false, picked: [] });
  assert.equal(session.output.writes.length, 0);
});
