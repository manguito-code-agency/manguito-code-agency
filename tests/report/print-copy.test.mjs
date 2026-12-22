import { test } from "node:test";
import assert from "node:assert/strict";
import { printCopy } from "../../payload/core/lib/report/print-copy.mjs";
import { page } from "./helpers.mjs";

const POLICY =
  /<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; [^"]*img-src data:[^"]*">/;

const links = [
  ["a sibling page", '<a href="other.html">x</a>', "<a>x</a>"],
  ["a part with a fragment", '<a href="parts/a.html#s">x</a>', "<a>x</a>"],
  ["an empty href", '<a href="">x</a>', "<a>x</a>"],
  ["a file URL", '<a href="file:///etc/x">x</a>', "<a>x</a>"],
  ["an encoded relative link", '<a href="&#x6f;.html">x</a>', "<a>x</a>"],
  ["an unquoted value", "<a id=k href=o.html>x</a>", '<a id="k">x</a>'],
  [
    "a second href",
    '<a href="#s" href="o.html" class=\'a"b\'>x</a>',
    '<a class="a&quot;b">x</a>',
  ],
  ["an SVG link", '<a xlink:href="o.html">x</a>', "<a>x</a>"],
  ["a self-closing link", '<a href="o.html"/>', "<a/>"],
  ["a fragment", '<a href="#s1">x</a>', '<a href="#s1">x</a>'],
  [
    "a web link",
    '<a href="https://example.com/a.html">x</a>',
    '<a href="https://example.com/a.html">x</a>',
  ],
];

for (const [name, from, to] of links) {
  test(`print copy: ${name}`, () => {
    const copy = printCopy(page({ body: from }));
    assert.ok(copy.includes(`<body>\n${to}\n</body>`), copy);
  });
}

test("the copy gets the policy and nothing else without a margin", () => {
  const source = page({ body: "<p>x</p>" });
  const copy = printCopy(source);
  assert.match(copy, POLICY);
  assert.equal(copy.replace(/<meta http-equiv[^>]*>/, ""), source);
});

test("a margin overrides the page rule at the end of the head", () => {
  const copy = printCopy(page(), { margin: 10 });
  assert.ok(
    copy.includes("<style>@media print{@page{margin:10mm}}</style></head>"),
    copy,
  );
});

const refused = [
  ["no charset", "<!doctype html><p>x</p>", 0, /no charset/],
  [
    "no closing head for a margin",
    page().replace("</head>", ""),
    5,
    /no-head-end/,
  ],
];

for (const [name, source, margin, message] of refused) {
  test(`a page with ${name} is refused`, () => {
    assert.throws(() => printCopy(source, { margin }), message);
  });
}
