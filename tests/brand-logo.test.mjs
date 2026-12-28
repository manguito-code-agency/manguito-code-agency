import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { optimizeSvg, svgFiles } from "../scripts/brand-logo.mjs";
import { repoRoot } from "./helpers/mca-fixture.mjs";

const MAX_BYTES = 40 * 1024;
const BRAND = join(repoRoot, "docs", "brand");
const DIAGRAMS = join(repoRoot, "docs", "diagrams");
const DIAGRAM_NAMES = ["how-it-works", "workspace-layout", "state-layout"];

const expected = [
  ...["light", "dark"].map((variant) => join(BRAND, `logo-${variant}.svg`)),
  ...DIAGRAM_NAMES.flatMap((name) =>
    ["light", "dark"].map((variant) =>
      join(DIAGRAMS, `${name}-${variant}.svg`),
    ),
  ),
];

const forbidden = [
  ["script", /<script/i],
  ["image, foreignObject or use", /<(?:image|foreignObject|use)\b/i],
  ["event attribute", /\son[a-z]+\s*=/i],
  ["href", /\b(?:xlink:)?href\s*=/i],
  ["external url", /https?:\/\/(?!www\.w3\.org\/2000\/svg)/],
];

test("every expected logo and diagram file is committed", () => {
  for (const file of expected) assert.ok(existsSync(file), file);
});

test("no stray svg sits beside the expected ones", () => {
  const found = [...svgFiles(BRAND), ...svgFiles(DIAGRAMS)].sort();
  assert.deepEqual(found, [...expected].sort());
});

for (const file of expected) {
  test(`${file.slice(repoRoot.length + 1)} is inert, small and has a viewBox`, () => {
    const text = readFileSync(file, "utf8");
    for (const [label, pattern] of forbidden) {
      assert.doesNotMatch(text, pattern, label);
    }
    assert.match(text, /<svg\b[^>]*\sviewBox="/);
    assert.ok(statSync(file).size <= MAX_BYTES);
  });
}

for (const file of expected.slice(0, 2)) {
  test(`${file.slice(repoRoot.length + 1)} is already optimised`, () => {
    const text = readFileSync(file, "utf8");
    assert.equal(optimizeSvg(text), text);
  });
}

test("optimizeSvg drops editor metadata and keeps used ids", () => {
  const input = [
    '<?xml version="1.0"?><!DOCTYPE svg PUBLIC "x" "y">',
    '<svg width="100%" viewBox="0 0 8 8" xmlns:serif="s" xml:space="preserve">',
    '<!-- note --><g id="G" serif:id="G"><path id="p" fill="url(#g1)" d="M0 0"/></g>',
    '<linearGradient id="g1"/></svg>',
  ].join("\n");
  assert.equal(
    optimizeSvg(input),
    '<svg viewBox="0 0 8 8"><g><path fill="url(#g1)" d="M0 0"/></g><linearGradient id="g1"/></svg>\n',
  );
});

const IMAGE_EXTENSION = /\.(?:svg|png|gif|jpe?g|webp)$/i;
const IMAGE_PATH = /(?:src|srcset)="([^"]+)"/g;
const MARKDOWN_IMAGE = /!\[[^\]]*\]\(([^)\s]+)\)/g;

function markdownFiles() {
  return [
    join(repoRoot, "README.md"),
    ...["contracts.md", "harnesses.md"].map((name) =>
      join(repoRoot, "docs", name),
    ),
  ].filter(existsSync);
}

test("every picture and image path in README and docs resolves", () => {
  const missing = [];
  for (const file of markdownFiles()) {
    const text = readFileSync(file, "utf8");
    const paths = [
      ...text.matchAll(IMAGE_PATH),
      ...text.matchAll(MARKDOWN_IMAGE),
    ]
      .map((match) => match[1])
      .filter(
        (path) => IMAGE_EXTENSION.test(path) && !/^(?:https?:)?\/\//.test(path),
      );
    for (const path of paths) {
      if (!existsSync(resolve(dirname(file), path)))
        missing.push(`${file}: ${path}`);
    }
  }
  assert.deepEqual(missing, []);
});

test("README embeds every diagram and opens with the banner alone", () => {
  const text = readFileSync(join(repoRoot, "README.md"), "utf8");
  for (const name of DIAGRAM_NAMES) {
    assert.ok(text.includes(`docs/diagrams/${name}-light.svg`), name);
    assert.ok(text.includes(`docs/diagrams/${name}-dark.svg`), name);
  }
  assert.ok(text.startsWith("<picture>"));
  assert.ok(text.includes("docs/banner.webp"));
  assert.ok(!text.includes("docs/brand/logo-"));
});
