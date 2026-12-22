import { test } from "node:test";
import assert from "node:assert/strict";
import { checkReportPdf } from "../payload/core/lib/doctor/report-pdf.mjs";

const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

function check(present) {
  const found = [];
  checkReportPdf((...line) => found.push(line), {
    ws: "/work/space",
    env: {},
    homedir: "/sample-home",
    platform: "darwin",
    isFile: (path) => present.includes(path),
    realpath: (path) => path,
  });
  return found;
}

const cases = [
  ["a browser", [CHROME], `browser for report pdf: ${CHROME}`],
  ["no browser", [], "no browser found; report pdf unavailable"],
];

for (const [label, present, message] of cases) {
  test(`report-pdf is ok with ${label}`, () => {
    assert.deepEqual(check(present), [["report-pdf", "ok", message]]);
  });
}
