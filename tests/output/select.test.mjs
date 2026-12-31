import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { select } from "../../src/output/select.mjs";
import { ESC, SGR } from "../helpers/fake-terminal.mjs";
import { DOWN, ENTER, screenTerminal } from "../helpers/screen-terminal.mjs";

const ROWS = [
  { value: "ntfy", label: "ntfy", detail: "free app (usual choice)" },
  { value: "webhook", label: "webhook", detail: "your own address" },
  { value: "skip", label: "Skip this plugin", aliases: ["s"] },
];
const QUESTION = { title: "How should pings reach you?", rows: ROWS };

async function pick({ question = QUESTION, env = {}, ...options } = {}) {
  const term = screenTerminal(options);
  const writes = [];
  const { input, output } = term.extra.prompt;
  const write = output.write;
  output.write = (text) => {
    writes.push(text);
    return write(text);
  };
  const value = await select(question, {
    input,
    output,
    env,
    platform: "darwin",
    signals: term.signals,
  });
  return { value, term, text: writes.join("") };
}

const plain = (text) => text.replace(new RegExp(SGR, "g"), "");

describe("one choice with single keys", () => {
  const KEYS = [
    ["enter takes the first row", [ENTER], undefined, "ntfy"],
    ["enter takes the marked row", [ENTER], "webhook", "webhook"],
    ["down then enter", [DOWN, ENTER], undefined, "webhook"],
    ["q stops", ["q"], undefined, null],
    ["esc stops", [ESC], undefined, null],
  ];
  for (const [name, keys, current, value] of KEYS) {
    test(name, async () => {
      const run = await pick({ keys, question: { ...QUESTION, current } });
      assert.equal(run.value, value);
    });
  }

  test("draws a box and shrinks to one line after the answer", async () => {
    const run = await pick();
    const [screen] = run.term.screens;
    assert.match(screen, /╭─ How should pings reach you\? ─+╮/);
    assert.match(screen, /● ntfy +free app \(usual choice\)/);
    assert.match(screen, /○ webhook +your own address/);
    assert.match(plain(run.text), /◇ How should pings reach you\? {2}ntfy\n/);
  });

  const LOOKS = [
    ["a narrow window", { columns: 44 }, /^\n── How should pings/, /╭/],
    ["no color", { env: { NO_COLOR: "1" } }, /╭─ How/, new RegExp(SGR)],
  ];
  for (const [name, options, shown, hidden] of LOOKS) {
    test(name, async () => {
      const run = await pick(options);
      assert.match(run.term.screens[0], shown);
      assert.doesNotMatch(run.text, hidden);
    });
  }

  test("outside text is cleaned before color", async () => {
    const rows = [
      { value: "a", label: `a${ESC}[2J`, detail: `b${ESC}]0;x\u0007c` },
    ];
    const run = await pick({ question: { title: `t${ESC}[31m`, rows } });
    assert.doesNotMatch(run.text, /\[2J|\]0;x|\[31m/);
  });
});

describe("a question with a note", () => {
  const NOTED = {
    ...QUESTION,
    part: "Step 2 of 5:",
    note: Array.from({ length: 8 }, (_, at) => `fact ${at + 1}`),
  };
  const facts = (text) => plain(text).match(/fact \d/g) ?? [];

  test("a tall window keeps it in the box, with lines between rows", async () => {
    const run = await pick({ question: NOTED });
    const [screen] = run.term.screens;
    assert.match(screen, /╭─ Step 2 of 5: How should pings/);
    assert.equal(facts(screen).length, 8);
    assert.equal(screen.match(/│ {2}─+ {2}│/g).length, ROWS.length - 1);
  });

  for (const rows of [16, 10, 4]) {
    test(`a window of ${rows} rows still tells every fact`, async () => {
      const run = await pick({ question: NOTED, rows });
      assert.equal(new Set(facts(run.text)).size, 8);
      assert.equal(run.value, "ntfy");
    });
  }

  test("a short window has no lines between rows", async () => {
    const run = await pick({ rows: 8 });
    assert.doesNotMatch(run.term.screens[0], /│ {2}─+ {2}│/);
  });

  test("the numbered list says the step and the note", async () => {
    const run = await pick({ question: NOTED, raw: false, reply: () => "2" });
    assert.match(run.text, /Step 2 of 5: How should pings reach you\?\nfact 1/);
    assert.equal(run.value, "webhook");
  });

  test("a long question becomes a title and a note", async () => {
    const title = `Also add it? ${"It can edit code. ".repeat(4)}`.trim();
    const run = await pick({ question: { title, rows: ROWS } });
    assert.match(run.term.screens[0], /╭─ Also add it\? ─/);
    assert.match(run.term.screens[0], /│ {2}It can edit code\./);
  });
});

const MANY = {
  title: "Which branch?",
  rows: Array.from({ length: 60 }, (_, at) => ({
    value: at,
    label: `branch-${at + 1}`,
  })),
};

const framesOf = (text) => text.split(`${ESC}[J`).slice(0, -1).map(plain);

describe("more rows than the window", () => {
  const SIZES = [
    ["a box", 60],
    ["plain rows", 44],
  ];
  for (const [name, columns] of SIZES) {
    test(`${name} scrolls inside the height and follows the cursor`, async () => {
      const keys = [...Array(30).fill(DOWN), ENTER];
      const run = await pick({ keys, question: MANY, columns, rows: 24 });
      assert.equal(run.value, 30);
      const frames = framesOf(run.text);
      for (const frame of frames) {
        const lines = frame.split("\n").length - 1;
        assert.ok(lines <= 23, `${lines} lines`);
      }
      const shown = frames.at(-1);
      assert.match(shown, /● branch-31\b/);
      assert.match(shown, /rows \d+-31 of 60/);
    });
  }

  test("wraps around to the last row", async () => {
    const keys = [`${ESC}[A`, ENTER];
    const run = await pick({ keys, question: MANY, columns: 60, rows: 24 });
    assert.equal(run.value, 59);
    assert.match(framesOf(run.text).at(-1), /rows \d+-60 of 60/);
  });

  const LONG =
    "adds ~/.local/bin/mca and a marked block in ~/.bashrc and ~/.profile";
  const WRAPPED = [
    ["beside the label", "Yes", 100],
    ["beside the label in a narrow box", "Yes", 60],
    ["under a long label", "a label that takes most of it", 44],
  ];
  for (const [name, label, columns] of WRAPPED) {
    test(`a long explanation wraps ${name} and is never cut`, async () => {
      const question = {
        title: "Add it?",
        rows: [{ value: 1, label, detail: LONG }],
      };
      const run = await pick({ question, columns, rows: 24 });
      const [screen] = run.term.screens;
      assert.doesNotMatch(screen, /…/);
      const words = screen.replace(/[│╭╮╰╯─●]/g, " ").split(/\s+/);
      for (const word of LONG.split(" ")) {
        assert.ok(words.includes(word), word);
      }
      for (const line of screen.split("\n")) {
        assert.ok([...line].length < columns, line);
      }
    });
  }
});

describe("a window of a few rows", () => {
  for (const rows of [2, 3, 4]) {
    test(`${rows} rows keep the current choice on screen`, async () => {
      const run = await pick({ keys: [DOWN, ENTER], rows });
      assert.equal(run.value, "webhook");
      const frame = framesOf(run.text).at(-1);
      assert.match(frame, /● webhook/);
      assert.ok(frame.split("\n").length - 1 <= rows - 1, frame);
    });
  }
});

describe("one choice in numbered rows", () => {
  const REPLIES = [
    ["enter takes the marked row", [""], "webhook"],
    ["a number", ["1"], "ntfy"],
    ["a typed name", ["NTFY"], "ntfy"],
    ["an old letter", ["s"], "skip"],
    ["q stops", ["q"], null],
    ["a wrong one asks again", ["nope", "1"], "ntfy"],
    ["three wrong ones stop", ["x", "9", "0"], null],
  ];
  for (const [name, replies, value] of REPLIES) {
    test(name, async () => {
      const run = await pick({
        raw: false,
        replies,
        question: { ...QUESTION, current: "webhook" },
      });
      assert.equal(run.value, value);
      assert.equal(run.term.questions.length, replies.length);
    });
  }

  test("says why it stopped after three unclear answers", async () => {
    const run = await pick({ raw: false, replies: ["x", "9", "0"] });
    assert.match(run.text, /Not understood 3 times, so nothing was chosen\./);
  });

  test("lists every row with its number", async () => {
    const run = await pick({ raw: false, replies: [""] });
    assert.match(run.text, /\n1\) ntfy - free app/);
    assert.match(run.text, /\n2\) webhook - your own address/);
    assert.doesNotMatch(run.text, /[●╭│]/);
    assert.match(run.text, /enter = 1, q = stop/);
  });

  test("a closed input stops", async () => {
    const term = screenTerminal({ raw: false });
    const { input, output } = term.extra.prompt;
    input.end();
    input.resume();
    await new Promise((resolve) => input.once("end", resolve));
    assert.equal(await select(QUESTION, { input, output, env: {} }), null);
  });
});
