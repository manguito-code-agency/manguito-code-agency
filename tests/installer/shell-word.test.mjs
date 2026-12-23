import { test } from "node:test";
import assert from "node:assert/strict";
import { commandArgument } from "../../src/output/shell-word.mjs";

const AS_TYPED = [
  ["linux", "acme/mca-plugin-x@v1.0.0", "acme/mca-plugin-x@v1.0.0"],
  ["linux", "/srv/a b/plugin", "'/srv/a b/plugin'"],
  ["linux", "/srv/it's/plugin", "'/srv/it'\\''s/plugin'"],
  ["linux", "/srv/$(x)/plugin", "'/srv/$(x)/plugin'"],
  ["linux", "/srv/odd\u200bname", "/srv/oddname"],
  ["win32", "acme/mca-plugin-x@v1.0.0", "acme/mca-plugin-x@v1.0.0"],
  ["win32", "C:\\plugins\\alpha", "C:\\plugins\\alpha"],
  ["win32", "C:\\my plugins\\alpha", '"C:\\my plugins\\alpha"'],
  ["win32", "C:\\my plugins\\alpha\\", '"C:\\my plugins\\alpha"'],
  ["win32", "C:\\it's (here)\\alpha", '"C:\\it\'s (here)\\alpha"'],
  ["win32", "C:\\a,b;c=d\\alpha", '"C:\\a,b;c=d\\alpha"'],
  ["win32", "@scope\\alpha", '"@scope\\alpha"'],
];

const NOT_QUOTABLE = [
  "C:\\a$(calc)\\alpha",
  "C:\\my $env:X\\alpha",
  "C:\\a`b c\\alpha",
  "C:\\%TEMP%\\alpha",
  "C:\\R&D\\alpha",
  "C:\\a^b\\alpha",
  "C:\\a\u201d b\\alpha",
  'C:\\a" & calc\\alpha',
];

test("a suggested command argument is quoted for the shells of the system", () => {
  for (const [platform, text, word] of AS_TYPED) {
    assert.deepEqual(commandArgument(text, platform), { word, note: "" }, text);
  }
});

test("a Windows name no quoting makes safe is left to the person", () => {
  for (const text of NOT_QUOTABLE) {
    const { word, note } = commandArgument(text, "win32");
    assert.equal(word, "<folder>", text);
    assert.ok(note.includes(text), text);
  }
});
