import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { summaryBlock } from "../../src/output/summary.mjs";
import { createTerminal } from "../../src/output/terminal.mjs";
import { textWidth } from "../../src/output/text-width.mjs";
import { ESC, makeStream } from "../helpers/fake-terminal.mjs";

const BEL = String.fromCharCode(7);
const HOSTILE = `bad${ESC}[2J${ESC}]0;title${BEL}name\r\nsecond\u202eline${BEL}`;
const LONG = "49 read and check commands run without asking ".repeat(3).trim();
const ROWS = [
  { label: "Team", values: ["9 roles, 20 kit skills"] },
  { label: "Permissions", values: [LONG] },
  { label: "Plugins", values: [HOSTILE, "x".repeat(130)] },
  { label: `No${ESC}[31mte`, values: ["last"] },
];

const render = (columns) => {
  const term = createTerminal({
    stream: makeStream({ columns }),
    env: { NO_COLOR: "1" },
  });
  return summaryBlock(term, columns, {
    title: `What setup${ESC}[1A will do`,
    rows: ROWS,
  });
};
const squeezed = (lines) => lines.join("").replace(/[\s│]+/g, "");

describe("summaryBlock", () => {
  const WIDTHS = [
    [40, 39, true],
    [60, 59, false],
    [100, 76, false],
  ];
  for (const [columns, widest, stacked] of WIDTHS) {
    test(`at ${columns} columns`, () => {
      const lines = render(columns);
      for (const line of lines) {
        assert.ok(textWidth(line) <= widest, `${textWidth(line)}: ${line}`);
        assert.ok(
          [...line].every((c) => c >= " " && c !== "\u202e"),
          JSON.stringify(line),
        );
      }
      assert.match(lines[1], /^(╭─|──) What setup will do/);
      assert.equal(
        lines.some((line) => line.replace(/│/g, "").trim() === "Permissions"),
        stacked,
      );
      const all = squeezed(lines);
      for (const text of [LONG, "badname second", "x".repeat(130), "Note"]) {
        assert.ok(all.includes(text.replace(/\s+/g, "")), text);
      }
    });
  }

  test("values of one row line up beside its label", () => {
    const lines = render(100);
    const at = (text) => lines.find((line) => line.includes(text));
    assert.equal(
      at("9 roles").indexOf("9 roles"),
      at("badname").indexOf("badname"),
    );
  });

  const COMMAND = 'export PATH="$PATH:$HOME/.local/bin"';
  for (const columns of [40, 60, 100]) {
    test(`a whole value stays in one piece at ${columns} columns`, () => {
      const term = createTerminal({
        stream: makeStream({ columns }),
        env: { NO_COLOR: "1" },
      });
      const lines = summaryBlock(term, columns, {
        title: "The mca command",
        rows: [{ label: "This terminal", values: [COMMAND], whole: true }],
      });
      assert.ok(
        lines.some((line) => line.includes(COMMAND)),
        lines.join("\n"),
      );
      if (columns >= 60) {
        const widths = new Set(lines.filter(Boolean).map(textWidth));
        assert.equal(widths.size, 1);
      }
    });
  }
});

describe("marks and long labels", () => {
  const painted = (rows, columns = 100) =>
    summaryBlock(
      createTerminal({
        stream: makeStream({ columns, depth: 24 }),
        env: { COLORFGBG: "15;0" },
      }),
      columns,
      { title: "Setting up", rows },
    ).join("\n");

  test("a note colors its mark and leaves the word plain", () => {
    const text = painted([{ mark: "note", label: "Note", values: ["x"] }]);
    assert.ok(text.includes(`!${ESC}[0m Note`), JSON.stringify(text));
  });

  const LABEL = "a-very-long-plugin-identifier-".repeat(4);
  for (const columns of [44, 60, 100]) {
    test(`a very long label wraps at ${columns} columns`, () => {
      const term = createTerminal({
        stream: makeStream({ columns }),
        env: { NO_COLOR: "1" },
      });
      const lines = summaryBlock(term, columns, {
        title: "Setting up",
        rows: [{ mark: "done", label: LABEL, values: ["installed 1.0.0"] }],
      });
      for (const line of lines) assert.ok(textWidth(line) < columns, line);
      assert.ok(squeezed(lines).includes(LABEL));
    });
  }
});

describe("width of signs", () => {
  const WIDTHS = [
    ["\u00a9\u00ae\u2122", 3],
    ["\u26a0", 1],
    ["\u26a0\ufe0f", 2],
    ["1\ufe0f\u20e3", 2],
    ["\u2705", 2],
    ["\u{1f96d}", 2],
    ["\u6f22", 2],
  ];
  for (const [text, width] of WIDTHS) {
    test(JSON.stringify(text), () => assert.equal(textWidth(text), width));
  }
});
