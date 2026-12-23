import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  LINUX_AS_ROOT,
  LINUX_BROWSER,
  page,
  writeAt,
} from "../report/helpers.mjs";
import { APP, PAGE, ROUND, shoot } from "./helpers.mjs";

const PREFIX = "network: open (--allow-network) ";
const OFFLINE = /^--(host-resolver-rules|proxy-server|proxy-bypass-list)=/;

test("four sizes: metrics, scheme, viewport WebP and design-round names", async () => {
  const result = await shoot({ flags: { sizes: "390,768,1280,1440" } });
  assert.equal(result.err, "");
  assert.equal(result.code, 0);
  assert.deepEqual(
    result.paramsOf("Emulation.setDeviceMetricsOverride"),
    [
      [390, 844, true],
      [768, 1024, false],
      [1280, 800, false],
      [1440, 900, false],
    ].map(([width, height, mobile]) => ({
      width,
      height,
      deviceScaleFactor: 1,
      mobile,
    })),
  );
  const names = [1280, 1440, 390, 768].map(
    (size) => `home-default-${size}-before.webp`,
  );
  assert.deepEqual(result.files, names);
  const bytes = readFileSync(join(result.root, ROUND, names[0])).length;
  assert.equal(result.out.split("\n").length, 5);
  assert.ok(result.out.includes(`${ROUND}/${names[0]}: ${bytes} bytes\n`));
  assert.equal(result.paramsOf("Page.captureScreenshot").length, 4);
  assert.deepEqual(result.paramsOf("Page.captureScreenshot")[0], {
    format: "webp",
    quality: 80,
    captureBeyondViewport: false,
  });
  assert.equal(result.paramsOf("Page.navigate").length, 4);
  assert.deepEqual(result.left, []);
});

for (const scheme of [undefined, "dark"]) {
  test(`colour scheme ${scheme ?? "defaults to light"}`, async () => {
    const result = await shoot({ flags: { scheme } });
    assert.deepEqual(result.paramsOf("Emulation.setEmulatedMedia"), [
      {
        features: [{ name: "prefers-color-scheme", value: scheme ?? "light" }],
      },
    ]);
  });
}

test("a dark capture leaves the light one of the same screen", async () => {
  const light = "home-default-390-before.webp";
  const result = await shoot({
    flags: { scheme: "dark" },
    prepare: (root) => writeAt(root, `${ROUND}/${light}`, "light"),
  });
  assert.equal(result.code, 0, result.err);
  assert.deepEqual(result.files, ["home-default-390-before-dark.webp", light]);
  assert.equal(readFileSync(join(result.root, ROUND, light), "utf8"), "light");
});

for (const mode of ["no-webp", "png-for-webp"]) {
  test(`${mode} falls back to JPEG 85`, async () => {
    const result = await shoot({ mode });
    assert.equal(result.code, 0, result.err);
    assert.deepEqual(result.files, ["home-default-390-before.jpg"]);
    assert.equal(result.paramsOf("Page.captureScreenshot")[1].quality, 85);
  });
}

test("a loopback URL: scripts on, closed network, guarded requests", async () => {
  const result = await shoot({ mode: "traffic" });
  assert.equal(result.code, 0, result.err);
  const [{ options }] = result.calls;
  assert.equal(options.shell, false);
  for (const flag of [
    "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1, EXCLUDE ::1",
    "--proxy-server=127.0.0.1:9",
    "--proxy-bypass-list=<-loopback>;localhost;127.0.0.0/8;[::1]",
    "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
    "--disable-quic",
  ]) {
    assert.ok(result.args.includes(flag), flag);
  }
  assert.ok(!result.args.some((arg) => arg.includes("scriptEnabled")));
  assert.ok(!result.args.includes("--no-sandbox"));
  assert.deepEqual(result.paramsOf("Emulation.setScriptExecutionDisabled"), []);
  assert.deepEqual(result.paramsOf("Fetch.enable"), [
    { patterns: [{ urlPattern: "*" }] },
  ]);
  assert.deepEqual(result.paramsOf("Browser.setDownloadBehavior"), [
    { behavior: "deny" },
  ]);
  assert.deepEqual(
    result.paramsOf("Fetch.continueRequest").map((entry) => entry.requestId),
    ["f0", "f3"],
  );
  assert.deepEqual(
    result.paramsOf("Fetch.failRequest"),
    ["f1", "f2"].map((requestId) => ({
      requestId,
      errorReason: "BlockedByClient",
    })),
  );
  assert.deepEqual(result.paramsOf("Page.handleJavaScriptDialog"), [
    { accept: false },
  ]);
});

test("a report page loads from a print copy with scripts and network off", async () => {
  const result = await shoot({ target: PAGE });
  assert.equal(result.code, 0, result.err);
  assert.ok(result.args.includes("--blink-settings=scriptEnabled=false"));
  assert.ok(result.args.includes("--host-resolver-rules=MAP * ~NOTFOUND"));
  assert.deepEqual(result.paramsOf("Emulation.setScriptExecutionDisabled"), [
    { value: true },
  ]);
  assert.equal(result.paramsOf("Network.setBlockedURLs").length, 1);
  assert.match(result.copy, /Content-Security-Policy/);
  assert.match(result.paramsOf("Page.navigate")[0].url, /^file:.*page\.html$/);
});

const open = [
  ["a URL", APP],
  ["a report page", PAGE],
];

for (const [name, target] of open) {
  test(`--allow-network with ${name}: no proxy, resolver rule or block list`, async () => {
    const result = await shoot({
      target,
      mode: "traffic",
      flags: { "allow-network": true },
    });
    assert.equal(result.code, 0, result.err);
    assert.ok(!result.args.some((arg) => OFFLINE.test(arg)));
    assert.deepEqual(result.paramsOf("Network.setBlockedURLs"), []);
    assert.deepEqual(result.paramsOf("Fetch.failRequest"), []);
    assert.equal(
      result.args.includes("--blink-settings=scriptEnabled=false"),
      target === PAGE,
    );
    const lines = `${result.out}${result.err}`.trim().split("\n");
    for (const line of lines) assert.ok(line.startsWith(PREFIX), line);
  });
}

test("--allow-network marks refusals too", async () => {
  const result = await shoot({
    target: "http://example.com/",
    flags: { "allow-network": true },
  });
  assert.equal(result.code, 2);
  assert.equal(result.calls.length, 0);
  for (const line of result.err.trim().split("\n")) {
    assert.ok(line.startsWith(PREFIX), line);
  }
});

test("blocked requests are counted across sizes", async () => {
  const result = await shoot({ mode: "blocked", flags: { sizes: "390,768" } });
  assert.equal(result.code, 0);
  assert.equal(result.err, "blocked 4 request(s)\n");
});

test("a page that never goes idle is captured after the settle", async () => {
  const result = await shoot({ mode: "busy" });
  assert.equal(result.code, 0);
  assert.match(result.err, /390-before\.webp: page did not go idle/);
  assert.equal(result.paramsOf("Page.stopLoading").length, 1);
});

const failures = [
  ["blocked-nav", /^capture blocked: the page redirected outside loopback$/m],
  ["left", /^capture blocked: the page left loopback or failed to load$/m],
  ["unreachable", /^capture blocked: the page left loopback or failed/m],
  ["load-error", /^browser refused Page\.navigate: net::ERR_FAILED$/m],
  ["no-image", /^browser returned no WebP or JPEG image$/m],
  ["crash", /^browser exited \(7\)/m],
];

for (const [mode, message] of failures) {
  test(`failure ${mode}: one line, no image, nothing left`, async () => {
    const result = await shoot({ mode });
    assert.equal(result.code, 1);
    assert.match(result.err, message);
    assert.equal(result.out, "");
    assert.deepEqual(result.files, []);
    assert.deepEqual(result.left, []);
  });
}

test("Linux as root is refused before any spawn", async () => {
  const result = await shoot({
    ...LINUX_AS_ROOT,
    flags: { browser: LINUX_BROWSER },
  });
  assert.equal(result.code, 1);
  assert.match(result.err, /^capture does not run as root on Linux/m);
  assert.equal(result.calls.length, 0);
});

test("a page failing report check is not loaded", async () => {
  const result = await shoot({
    target: PAGE,
    html: page({ body: "<script>x</script>" }),
  });
  assert.equal(result.code, 1);
  assert.match(result.err, /plan\.html:\d+ script$/m);
  assert.equal(result.calls.length, 0);
});

test("mca.mjs dispatches capture and lists it in usage", () => {
  const bin = fileURLToPath(
    new URL("../../payload/core/bin/mca.mjs", import.meta.url),
  );
  const run = (...args) =>
    spawnSync(process.execPath, [bin, ...args], { encoding: "utf8" });
  assert.match(run().stderr, /^ {7}mca\.mjs capture <url\|file> --sizes/m);
  const bare = run("capture");
  assert.equal(bare.status, 2);
  assert.match(bare.stderr, /capture takes one URL or report page/);
});
