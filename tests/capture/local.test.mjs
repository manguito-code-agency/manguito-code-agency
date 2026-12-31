import { test } from "node:test";
import assert from "node:assert/strict";
import { symlinkSync } from "node:fs";
import { join } from "node:path";
import {
  readServed,
  serveLocalPage,
} from "../../payload/core/lib/capture/local.mjs";
import { onWindows } from "../helpers/platform.mjs";
import { makeTempDir } from "../helpers/temp-dir.mjs";
import { writeAt } from "../report/helpers.mjs";
import { PAGE, shoot } from "./helpers.mjs";

const DECK = ".agents/state/references/t/deck.html";

function workspace() {
  const root = makeTempDir("mca-local-");
  for (const rel of [
    DECK,
    ".agents/state/references/t/img/a.svg",
    ".agents/state/other.svg",
    ".agents/mcp_config.json",
    ".agents/kit.json",
    ".agents/core/a.svg",
    ".agents/state/references/.hidden/a.svg",
    ".env",
    ".git/a.html",
    "site/a.CSS",
    "site/key.pem",
  ]) {
    writeAt(root, rel, rel);
  }
  return root;
}

const requests = [
  [`/${DECK}`, true],
  ["/.agents/state/references/t/img/a.svg", true],
  ["/site/a.CSS?v=1", true],
  ["/.agents/state/other.svg", true],
  ["/.env", false],
  ["/.git/a.html", false],
  ["/site/key.pem", false],
  ["/site", false],
  ["/site/missing.css", false],
  ["/%2e%2e/%2e%2e/etc/a.svg", false],
  ["/site/..%2f..%2fa.svg", false],
  ["/site%5Ca.CSS", false],
  ["/%00.svg", false],
  ["/%.svg", false],
  ["/.agents/mcp_config.json", false],
  ["/.agents/kit.json", false],
  ["/.agents/core/a.svg", false],
  ["/.AGENTS/state/other.svg", false],
  ["/.agents/state/references/.hidden/a.svg", false],
];

for (const [address, served] of requests) {
  test(`local server ${address} served: ${served}`, () => {
    const page = { root: workspace(), rel: DECK };
    assert.equal(readServed(page, address) !== null, served);
  });
}

const hiddenPages = [
  [".claude/demo/page.html", "/.claude/demo/a.svg", true],
  [".claude/demo/page.html", "/.claude/settings.json", false],
  [".claude/demo/page.html", "/.claude/settings.local.json", false],
  ["shop/.claude/page.html", "/shop/.claude/settings.local.json", false],
  ["shop/.claude/page.html", "/shop/.claude/data.json", true],
  ["site/.x/page.html", "/site/.x/a.svg", true],
  ["site/.x/page.html", "/other/.x/a.svg", false],
  [".agents/templates/page.html", "/.agents/mcp_config.json", false],
];

for (const [rel, address, served] of hiddenPages) {
  test(`a page at ${rel} is served ${address}: ${served}`, () => {
    const root = workspace();
    writeAt(root, address.slice(1), "x");
    assert.equal(readServed({ root, rel }, address) !== null, served);
  });
}

test(
  "a settings file asked for with a look-alike letter is not served",
  { skip: process.platform !== "darwin" },
  () => {
    const root = workspace();
    writeAt(root, ".claude/settings.local.json", "{}");
    const page = { root, rel: ".claude/page.html" };
    const address = "/.claude/%C5%BFettings.local.json";
    assert.equal(readServed(page, address), null);
  },
);

test("style files a page does not get are counted and named", async () => {
  const server = await serveLocalPage({ root: workspace(), rel: DECK });
  try {
    for (const path of ["/site/a.CSS", "/gone.css", "/gone.css", "/x.png"]) {
      await globalThis.fetch(new URL(path, server.url), {
        headers: server.headers,
      });
    }
    await globalThis.fetch(new URL("/stranger.css", server.url));
    assert.deepEqual([...server.missing], ["gone.css"]);
  } finally {
    server.close();
  }
});

test(
  "a report page spelled in another case is still checked",
  { skip: process.platform !== "darwin" },
  async () => {
    const result = await shoot({
      target: PAGE.replace("reports", "Reports"),
      html: "<script>1</script>",
    });
    assert.equal(result.code, 1);
    assert.equal(result.calls.length, 0);
  },
);

test("a link out of the workspace is not served", { skip: onWindows }, () => {
  const root = workspace();
  const away = makeTempDir("mca-local-away-");
  writeAt(away, "secret.svg", "secret");
  symlinkSync(join(away, "secret.svg"), join(root, "site", "file.svg"));
  symlinkSync(away, join(root, "site", "folder"));
  for (const address of ["/site/file.svg", "/site/folder/secret.svg"]) {
    assert.equal(readServed({ root, rel: DECK }, address), null, address);
  }
});

test("the local server answers only its own token, on loopback", async () => {
  const server = await serveLocalPage({ root: workspace(), rel: DECK });
  try {
    assert.equal(server.url.hostname, "127.0.0.1");
    assert.equal(server.bypass, server.url.host);
    assert.equal((await globalThis.fetch(server.url)).status, 404);
    const own = await globalThis.fetch(server.url, { headers: server.headers });
    assert.equal(await own.text(), DECK);
    assert.match(own.headers.get("content-security-policy"), /sandbox/);
    assert.equal(server.allows(`${server.url.origin}/x`), true);
    assert.equal(server.allows("data:text/plain,x"), true);
    assert.equal(server.allows("http://127.0.0.1:1/x"), false);
  } finally {
    server.close();
  }
});

test("a local page loads from its own loopback address with the hash", async () => {
  const result = await shoot({
    target: `${DECK}#3`,
    prepare: (root) => writeAt(root, DECK, "<p>x</p>"),
  });
  assert.equal(result.code, 0, result.err);
  const [{ url }] = result.paramsOf("Page.navigate");
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/\.agents\/.*deck\.html#3$/);
  const bypass = `--proxy-bypass-list=<-loopback>;${new URL(url).host}`;
  assert.ok(result.args.includes(bypass), bypass);
  assert.equal(result.paramsOf("Network.setExtraHTTPHeaders").length, 1);
});

test("a report page keeps the hash on its print copy", async () => {
  const result = await shoot({ target: `${PAGE}#s1` });
  assert.equal(result.code, 0, result.err);
  assert.match(result.paramsOf("Page.navigate")[0].url, /page\.html#s1$/);
});

const refused = [
  ["outside the workspace", "../x.html", {}, 1, /:0 outside-workspace$/m],
  ["not a page", "notes.txt", {}, 1, /notes\.txt:0 not-a-page$/m],
  ["missing", "gone.html", {}, 1, /gone\.html:0 missing$/m],
  [
    "with the network open",
    "notes.html",
    { "allow-network": true },
    2,
    /--allow-network is not for a local file/,
  ],
];

for (const [name, target, flags, code, message] of refused) {
  test(`a local file ${name} is refused`, async () => {
    const result = await shoot({
      target,
      flags,
      prepare: (root) => {
        writeAt(root, "notes.html", "x");
        writeAt(root, "notes.txt", "x");
      },
    });
    assert.equal(result.code, code);
    assert.match(result.err, message);
    assert.equal(result.calls.length, 0);
  });
}

test("a linked local page is refused", { skip: onWindows }, async () => {
  const away = makeTempDir("mca-local-away-");
  writeAt(away, "a.html", "x");
  const result = await shoot({
    target: "site/a.html",
    prepare: (root) => symlinkSync(away, join(root, "site")),
  });
  assert.equal(result.code, 1);
  assert.match(result.err, /site\/a\.html:0 symlink$/m);
  assert.equal(result.calls.length, 0);
});
