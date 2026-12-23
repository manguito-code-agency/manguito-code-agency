import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { releaseRows, whatsNewLines } from "../../src/installer/whats-new.mjs";
import {
  clonePackage,
  diagramFiles,
  fakeFetcher,
  makeWorld,
} from "../helpers/mca-fixture.mjs";

const headingOf = (version) => `What's new in ${version}:`;
const HEADING = headingOf("0.2.4");

describe("whatsNewLines", () => {
  const rows = [
    ["0.2.3", "0.2.4", ["0.2.4"]],
    ["0.2.3", "0.3.0", ["0.2.4", "0.3.0"]],
    ["0.2.3", "0.2.3", []],
    ["0.2.4", "0.2.4", []],
    ["0.2.4", "0.3.0", ["0.3.0"]],
    ["0.3.0", "0.3.0", []],
    ["0.3.0", "0.3.1", ["0.3.1"]],
    ["0.2.4", "0.3.1", ["0.3.0", "0.3.1"]],
    ["0.2.4", "0.2.3", []],
    ["0.2.3+abc123", "0.2.4+def456", ["0.2.4"]],
    ["0.2.4+abc123", "0.2.4+def456", []],
    [null, "0.2.4", []],
    ["0.2.3", "not-a-version", []],
  ];
  for (const [from, to, shown] of rows) {
    test(`${from} to ${to} prints [${shown.join(", ")}]`, () => {
      const lines = whatsNewLines(from, to);
      const headings = lines.map((line) => line.slice(0, HEADING.length));
      assert.deepEqual([...new Set(headings)], shown.map(headingOf));
    });
  }
});

test("the 0.3.0 row names the new roles, offers and the helper switch", () => {
  const text = whatsNewLines("0.2.4", "0.3.0").join("\n");
  for (const phrase of [
    "accessibility-auditor",
    "seo-specialist",
    "copywriter",
    "researcher",
    "kb-mobile-accessibility",
    "WCAG 2.2",
    "mca update --statusline on",
    "MCA_SKIP_HELPERS=1",
    "mca plugins",
    "recommended plugins of the official organization only",
    "report pdf",
    "lane",
    "asked again",
    "also allows WebFetch",
    "github.com/manguito-code-agency/manguito-code-agency",
    "still redirect",
    "plugin-requires",
    "report-pdf",
  ]) {
    assert.ok(text.includes(phrase), phrase);
  }
  assert.ok(whatsNewLines("0.2.4", "0.3.0").length <= 14);
});

test("the 0.3.1 row names the tracker commands and the notify switch", () => {
  const text = whatsNewLines("0.3.0", "0.3.1").join("\n");
  for (const phrase of [
    "/mca-issues",
    "/mca-issue ",
    "/mca-start",
    "/mca-good-morning",
    ".agents/state/tracker",
    "gates.notify.enabled",
    "--trust-kit-json",
  ]) {
    assert.ok(text.includes(phrase), phrase);
  }
});

test("every row has a version, plain lines and a list of offers", () => {
  const versions = releaseRows().map((row) => row.version);
  assert.deepEqual([...new Set(versions)], versions);
  for (const row of releaseRows()) {
    assert.match(row.version, /^\d+\.\d+\.\d+$/);
    assert.ok(row.lines.length > 0);
    assert.ok(Array.isArray(row.offers));
    for (const line of row.lines) assert.doesNotMatch(line, /\n/);
  }
});

describe("upgrade and update print the release once", () => {
  let world;

  beforeEach(() => {
    world = makeWorld();
  });

  afterEach(() => world.cleanup());

  const previous = () => clonePackage(world.box, { version: "0.2.3" });

  const release = () =>
    clonePackage(world.box, {
      lists: [{ version: "0.2.3", dir: previous() }],
      version: "0.2.4",
    });

  const initPrevious = () =>
    world.mca(["init", "--yes", "--no-third-party"], {
      packageRoot: previous(),
    });

  test("a fresh init prints none", async () => {
    const result = await world.mca(["init", "--yes", "--no-third-party"]);
    assert.equal(result.code, 0, result.err);
    assert.doesNotMatch(result.out, /What's new/);
  });

  test("upgrade prints each line once per workspace", async () => {
    await initPrevious();
    const first = await world.mca(["upgrade"], { packageRoot: release() });
    assert.equal(first.code, 0, first.err);
    const printed = first.out.split("\n").filter((l) => l.includes(HEADING));
    assert.equal(printed.length, releaseRows()[0].lines.length);
    assert.match(first.out, /Note: What's new in 0\.2\.4: the kit CLI/);
    const again = await world.mca(["upgrade"], { packageRoot: release() });
    assert.doesNotMatch(again.out, /What's new/);
  });

  test("update prints the same lines", async () => {
    await initPrevious();
    const result = await world.mca(["update", "--yes"], {
      packageRoot: release(),
      fetcher: fakeFetcher({ files: diagramFiles() }),
    });
    assert.equal(result.code, 0, result.err);
    assert.match(result.out, /Note: What's new in 0\.2\.4: the kit CLI/);
  });
});
