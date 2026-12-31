import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { renderBanner } from "../../src/output/banner.mjs";
import { LOGO_UNICODE } from "../../src/output/logo.mjs";
import { questionBox } from "../../src/output/question-box.mjs";
import { summaryBlock } from "../../src/output/summary.mjs";
import { createTerminal } from "../../src/output/terminal.mjs";
import { textWidth } from "../../src/output/text-width.mjs";
import { ESC, SGR, makeStream } from "../helpers/fake-terminal.mjs";

const build = ({ columns = 100, env = {}, platform = "darwin" } = {}) =>
  createTerminal({ stream: makeStream({ columns }), env, platform });

const strip = (line) => line.replace(new RegExp(SGR, "g"), "");

const ROWS = [
  { mark: "done", label: "Engine", values: ["1.2.3"] },
  { mark: "note", label: "Note", values: ["serena needs uvx, left out"] },
  { mark: "fail", label: `git${ESC}[2J`, values: ["not found"] },
];

const block = ({ columns = 100, env = { NO_COLOR: "1" }, platform } = {}) =>
  summaryBlock(build({ columns, env, platform }), columns, {
    title: "Setting up",
    part: "2/3",
    rows: ROWS,
  });

describe("blocks", () => {
  const LOOKS = [
    ["a box", {}, [/╭─ 2\/3 Setting up ─/, /✓ Engine +1\.2\.3/, /╰─+╯/]],
    ["60 columns", { columns: 60 }, [/╭─ 2\/3 Setting up/]],
    ["under 60", { columns: 40 }, [/^── 2\/3 Setting up$/m, /✓ Engine/]],
    [
      "an old Windows console",
      { platform: "win32" },
      [/^\* 2\/3 Setting up$/m, /ok Engine +1\.2\.3/, /x git/],
    ],
    [
      "plain rows",
      { env: { MCA_PLAIN: "1", NO_COLOR: "1" } },
      [
        /^2\/3 Setting up$/m,
        /^done Engine: 1\.2\.3$/m,
        /^Note: serena needs uvx, left out$/m,
        /^failed git: not found$/m,
      ],
    ],
  ];
  for (const [name, options, shown] of LOOKS) {
    test(name, () => {
      const lines = block(options);
      const text = lines.join("\n");
      for (const pattern of shown) assert.match(text, pattern);
      assert.ok(!text.includes(ESC));
      assert.equal(lines[0], "");
      for (const line of lines) {
        assert.ok(textWidth(line) < (options.columns ?? 100), line);
      }
    });
  }

  const UNBOXED = [
    ["under 60", { columns: 40 }],
    ["an old Windows console", { platform: "win32" }],
    ["plain rows", { env: { MCA_PLAIN: "1" } }],
  ];
  for (const [name, options] of UNBOXED) {
    test(`no box lines: ${name}`, () => {
      assert.doesNotMatch(block(options).join("\n"), /[│╭╮╰╯]/);
    });
  }

  test("every box of a screen has one width", () => {
    const term = build({ env: { NO_COLOR: "1" } });
    const question = questionBox(term, 100, {
      title: "Set this up?",
      rows: [{ label: "Yes to all", detail: "everything above" }],
      cursor: 0,
    });
    const tops = [block(), question.lines].map((lines) =>
      textWidth(lines.find((line) => line.startsWith("╭"))),
    );
    assert.deepEqual(tops, [68, 68]);
  });

  const TONES = [
    ["a dark terminal", "15;0", "38;2;158;158;168"],
    ["a light terminal", "0;15", "38;2;106;106;116"],
    ["an unknown background", undefined, "38;2;128;128;138"],
  ];
  for (const [name, value, grey] of TONES) {
    test(`the frame on ${name}`, () => {
      const env = value === undefined ? {} : { COLORFGBG: value };
      const [, top] = block({ env });
      assert.ok(top.startsWith(`${ESC}[${grey}m╭─`), JSON.stringify(top));
      assert.match(strip(top), /^╭─ 2\/3 Setting up/);
    });
  }
});

describe("a short window", () => {
  const rows = [{ label: "Yes", detail: "adds a marked block ".repeat(30) }];
  const HEIGHTS = [
    ["a box", 100, 6],
    ["title lines", 44, 5],
  ];
  for (const [name, columns, height] of HEIGHTS) {
    test(`${name}: a cut explanation ends with a mark`, () => {
      const term = build({ columns, env: { NO_COLOR: "1" } });
      const { lines } = questionBox(term, columns, {
        title: "Add it?",
        rows,
        cursor: 0,
        height,
      });
      assert.ok(lines.length <= height, lines.join("\n"));
      assert.match(lines.join("\n"), /…/);
      for (const line of lines) assert.ok(textWidth(line) < columns, line);
    });
  }
});

describe("the banner for a person", () => {
  const info = {
    version: "1.2.3",
    enginePath: "/work/a/rather/long/path/to/the/kit/engine",
    home: "/work",
    harnesses: ["claude"],
    roles: 3,
    skills: 4,
  };
  const banner = (columns, env = { NO_COLOR: "1" }) =>
    renderBanner(build({ columns, env }), info, { fit: true });

  const FITS = [
    ["beside the drawing", 100, LOGO_UNICODE.length + 2, true],
    ["under it", 72, LOGO_UNICODE.length + 7, true],
    ["without it", 24, null, false],
  ];
  for (const [name, columns, height, drawn] of FITS) {
    test(`${columns} columns: ${name}`, () => {
      const lines = banner(columns);
      if (height !== null) assert.equal(lines.length, height);
      assert.equal(/⣿/.test(lines.join("")), drawn);
      for (const line of lines) assert.ok(textWidth(line) <= columns, line);
    });
  }

  test("plain rows leave the drawing out", () => {
    const text = banner(100, { MCA_PLAIN: "1", NO_COLOR: "1" }).join("\n");
    assert.match(text, /manguito-code-agency 1\.2\.3/);
    assert.doesNotMatch(text, /⣿/);
  });
});
