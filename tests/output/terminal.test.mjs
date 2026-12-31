import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { paletteOf } from "../../src/output/palette.mjs";
import { createTerminal } from "../../src/output/terminal.mjs";
import { makeStream, ESC } from "../helpers/fake-terminal.mjs";

const build = ({ stream = {}, env = {}, platform = "darwin" } = {}) =>
  createTerminal({ stream: makeStream(stream), env, platform });

describe("detection", () => {
  const rows = [
    [{ isTTY: false }, {}, "darwin", { tty: false, color: false }],
    [{}, {}, "darwin", { tty: true, color: true }],
    [{}, { TERM: "dumb" }, "darwin", { tty: false, color: false }],
    [{}, { NO_COLOR: "1" }, "darwin", { tty: true, color: false }],
    [{}, { NO_COLOR: "" }, "darwin", { tty: true, color: true }],
    [{}, { FORCE_COLOR: "0" }, "darwin", { tty: true, color: false }],
    [{ depth: 1 }, {}, "darwin", { tty: true, color: false }],
    [
      { isTTY: false },
      { FORCE_COLOR: "1" },
      "linux",
      { tty: false, color: false },
    ],
  ];
  for (const [stream, env, platform, want] of rows) {
    test(`${JSON.stringify(stream)} ${JSON.stringify(env)} ${platform}`, () => {
      const term = build({ stream, env, platform });
      assert.equal(term.tty, want.tty);
      assert.equal(term.color, want.color);
    });
  }

  test("depth follows the stream only when colour is on", () => {
    assert.equal(build({ stream: { depth: 8 } }).depth, 8);
    assert.equal(build({ env: { NO_COLOR: "1" } }).depth, 1);
  });

  const unicodeRows = [
    ["darwin", {}, true],
    ["linux", {}, true],
    ["win32", {}, false],
    ["win32", { WT_SESSION: "x" }, true],
    ["win32", { TERM_PROGRAM: "vscode" }, true],
    ["win32", { ConEmuANSI: "ON" }, true],
    ["win32", { ConEmuANSI: "OFF" }, false],
    ["linux", { TERM: "linux" }, false],
  ];
  for (const [platform, env, want] of unicodeRows) {
    test(`unicode ${platform} ${JSON.stringify(env)}`, () => {
      assert.equal(build({ platform, env }).unicode, want);
    });
  }

  const backgrounds = [
    ["15;0", "dark"],
    ["0;default;15", "light"],
    ["0;7", "light"],
    ["", null],
    ["default;default", null],
    ["0;99", null],
  ];
  for (const [value, want] of backgrounds) {
    test(`background from COLORFGBG ${JSON.stringify(value)}`, () => {
      assert.equal(build({ env: { COLORFGBG: value } }).background, want);
    });
  }

  const raw = { isTTY: true, setRawMode() {} };
  const plainRows = [
    ["a full terminal", {}, raw, false],
    ["MCA_PLAIN", { MCA_PLAIN: "1" }, raw, true],
    ["no single-key input", {}, { isTTY: true }, true],
    ["piped input", {}, { isTTY: false }, false],
    ["TERM=dumb", { TERM: "dumb" }, raw, true],
  ];
  for (const [name, env, input, want] of plainRows) {
    test(`plain rows: ${name}`, () => {
      const term = createTerminal({ stream: makeStream(), input, env });
      assert.equal(term.plain, want);
    });
  }

  test("columns defaults to 80", () => {
    assert.equal(build({ stream: { columns: undefined } }).columns, 80);
    assert.equal(build({ stream: { columns: 120 } }).columns, 120);
  });
});

describe("printable", () => {
  const rows = [
    ["plain", "plain"],
    ["a\tb", "a\tb"],
    [`x${ESC}[2Ky`, "xy"],
    ["a\rb", "ab"],
    [`${ESC}]8;;https://example.test${ESC}\\link${ESC}]8;;${ESC}\\`, "link"],
    ["a\u009b2Kb", "a2Kb"],
    ["a\u0007b\u0000c\u007fd", "abcd"],
    [`a${ESC}b`, "ab"],
    [`${ESC}[31mred${ESC}[0m`, "red"],
    ["a\nb", "ab"],
    ["a\u202eb\u202ac\u202cd", "abcd"],
    ["a\u2066b\u2069c\u200ed\u200fe\u061cf", "abcdef"],
  ];
  for (const [input, want] of rows) {
    test(JSON.stringify(input), () => {
      assert.equal(build().printable(input), want);
    });
  }

  test("non-strings are stringified", () => {
    assert.equal(build().printable(42), "42");
    assert.equal(build().printable(undefined), "");
  });
});

describe("styling", () => {
  const rows = [
    ["bold", "\u001b[1mx\u001b[0m"],
    ["dim", "\u001b[2mx\u001b[0m"],
    ["green", "\u001b[32mx\u001b[0m"],
    ["red", "\u001b[31mx\u001b[0m"],
    ["cyan", "\u001b[36mx\u001b[0m"],
  ];
  for (const [name, want] of rows) {
    test(name, () => {
      assert.equal(build()[name]("x"), want);
      assert.equal(build({ env: { NO_COLOR: "1" } })[name]("x"), "x");
    });
  }

  const paintRows = [
    [24, "#ea7b29", "\u001b[38;2;234;123;41m#\u001b[0m"],
    [8, "#ea7b29", "\u001b[38;5;172m#\u001b[0m"],
    [4, "#ea7b29", "\u001b[31m#\u001b[0m"],
    [4, "#fcd852", "\u001b[33m#\u001b[0m"],
    [4, "#5da92f", "\u001b[32m#\u001b[0m"],
    [4, "#9bd46a", "\u001b[32m#\u001b[0m"],
    [4, "#8a8a94", "\u001b[2m#\u001b[0m"],
    [8, "#8a8a94", "\u001b[38;5;245m#\u001b[0m"],
    [8, "#c24604", "\u001b[38;5;130m#\u001b[0m"],
    [1, "#ea7b29", "#"],
  ];
  for (const [depth, hex, want] of paintRows) {
    test(`paint ${hex} at depth ${depth}`, () => {
      assert.equal(build({ stream: { depth } }).paint(hex, "#"), want);
    });
  }

  test("paint leaves an empty colour alone", () => {
    assert.equal(build().paint("", " "), " ");
    assert.equal(build({ env: { NO_COLOR: "1" } }).paint("#ea7b29", "#"), "#");
  });
});

const LEVELS = [0, 95, 135, 175, 215, 255];

function rgbOf256(index) {
  if (index >= 232) return Array(3).fill(8 + 10 * (index - 232));
  const at = index - 16;
  return [Math.floor(at / 36), Math.floor(at / 6) % 6, at % 6].map(
    (step) => LEVELS[step],
  );
}

const luminance = (rgb) =>
  rgb
    .map((value) => value / 255)
    .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
    .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);

const rgbOfHex = (hex) =>
  [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));

function contrast(index, background) {
  const pair = [luminance(rgbOf256(index)), luminance(rgbOfHex(background))];
  const [high, low] = pair.sort((a, b) => b - a);
  return (high + 0.05) / (low + 0.05);
}

describe("256 colors stay readable", () => {
  const DARK = ["#000000", "#1c1c27", "#1e1e1e", "#282c34", "#002b36"];
  const LIGHT = ["#ffffff", "#fafaf7", "#fdf6e3"];
  const SIGNS = ["mango", "amber", "leaf", "red"];
  const THEMES = [
    ["dark", "15;0", DARK, ["grey", "label"], 4.5],
    ["dark", "15;0", DARK, SIGNS, 3],
    ["light", "0;15", LIGHT, ["grey", "label"], 4.5],
    ["light", "0;15", LIGHT, SIGNS, 3],
    ["unknown", undefined, [...DARK, ...LIGHT], ["grey", ...SIGNS], 2.9],
  ];
  for (const [theme, value, backgrounds, tones, floor] of THEMES) {
    test(`${theme}: ${tones.join(", ")} keep ${floor}:1`, () => {
      const env = value === undefined ? {} : { COLORFGBG: value };
      const palette = paletteOf(build({ env, stream: { depth: 8 } }));
      for (const tone of tones) {
        const index = Number(palette[tone]("x").match(/38;5;(\d+)m/)[1]);
        for (const background of backgrounds) {
          const found = contrast(index, background);
          assert.ok(found >= floor, `${tone} on ${background}: ${found}`);
        }
      }
    });
  }
});
