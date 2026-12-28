import { test } from "node:test";
import assert from "node:assert/strict";
import {
  LOGO_UNICODE,
  LOGO_ASCII,
  LOGO_COLORS,
} from "../../src/output/logo.mjs";

test("the art is 16 rows and at most 28 columns, ASCII and colours match", () => {
  assert.equal(LOGO_UNICODE.length, 16);
  assert.equal(LOGO_ASCII.length, 16);
  assert.equal(LOGO_COLORS.length, 16);
  for (const row of LOGO_UNICODE) {
    assert.ok([...row].length <= 28);
    assert.equal([...row].length, [...LOGO_UNICODE[0]].length);
  }
  LOGO_ASCII.forEach((row, r) =>
    assert.equal(row.length, LOGO_UNICODE[r].length),
  );
});

test("the ASCII art is printable ASCII only", () => {
  for (const row of LOGO_ASCII) assert.match(row, /^[\x20-\x7e]*$/);
});

test("the Unicode art uses Braille cells and spaces only", () => {
  for (const row of LOGO_UNICODE) assert.match(row, /^[ ⠁-⣿]*$/u);
});

test("the ASCII art tells leaves, body and eyes apart", () => {
  assert.match(LOGO_ASCII[0], /^[ *.]*\*[ *.]*$/);
  assert.match(LOGO_ASCII[9], /#/);
  assert.doesNotMatch(LOGO_ASCII[9], /\*/);
  assert.equal(LOGO_ASCII[6].match(/o+/g).length, 2);
  assert.equal(LOGO_ASCII[14].match(/o+/g).length, 6);
});

test("the colour grid is aligned with the characters", () => {
  LOGO_UNICODE.forEach((row, r) => {
    assert.equal(LOGO_COLORS[r].length, [...row].length, `row ${r}`);
    [...row].forEach((cell, c) => {
      const hex = LOGO_COLORS[r][c];
      assert.equal(cell === " ", hex === "", `${r}:${c}`);
      if (cell !== " ") assert.match(hex, /^#[0-9a-f]{6}$/, `${r}:${c}`);
    });
  });
});
