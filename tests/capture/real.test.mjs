import { test } from "node:test";
import assert from "node:assert/strict";
import { createSocket } from "node:dgram";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { loopbackArguments } from "../../payload/core/lib/capture/capture.mjs";
import { runCaptureCommand } from "../../payload/core/lib/capture/cli.mjs";
import {
  findBrowser,
  TIMINGS,
  withBrowser,
} from "../../payload/core/lib/report/browsers.mjs";
import { openPage } from "../../payload/core/lib/report/cdp.mjs";
import { makeTempDir } from "../helpers/temp-dir.mjs";
import {
  capture,
  makeReportWorkspace,
  page,
  writeAt,
} from "../report/helpers.mjs";
import { PAGE, ROUND } from "./helpers.mjs";

const found = findBrowser({ workspace: makeTempDir("mca-capture-ws-") }).path;
const skip = found === null ? "no Chrome, Chromium or Edge found" : false;
const lan = Object.values(networkInterfaces())
  .flat()
  .find((entry) => entry.family === "IPv4" && !entry.internal)?.address;
const skipLan = skip || (lan === undefined && "no non-loopback address");

const listen = (server, host) =>
  new Promise((done) => server.listen(0, host, () => done(server)));

async function outsideWorld() {
  const hits = [];
  const server = createServer((request, response) => {
    hits.push(request.url);
    response.end();
  });
  server.on("upgrade", (request, socket) => {
    hits.push("upgrade");
    socket.destroy();
  });
  await listen(server, "0.0.0.0");
  const udp = createSocket("udp4");
  udp.on("message", () => hits.push("udp"));
  await new Promise((done) => udp.bind(0, "0.0.0.0", done));
  const away = `${lan}:${server.address().port}`;
  const script = `for (const path of ["fetch", "beacon"]) fetch("http://${away}/" + path, { mode: "no-cors" }).catch(() => {}); new WebSocket("ws://${away}/ws"); const peer = new RTCPeerConnection({ iceServers: [{ urls: "stun:${lan}:${udp.address().port}" }] }); peer.createDataChannel("a"); peer.createOffer().then((offer) => peer.setLocalDescription(offer));`;
  const close = () => {
    server.closeAllConnections();
    server.close();
    udp.close();
  };
  return { hits, away, script, close };
}

async function withApp(html, job) {
  const server = await listen(
    createServer((request, response) => {
      if (request.url === "/leave") {
        response.writeHead(302, { location: "http://192.0.2.1/" });
        response.end();
        return;
      }
      response.setHeader("content-type", "text/html");
      response.end(html);
    }),
    "127.0.0.1",
  );
  try {
    return await job(`http://127.0.0.1:${server.address().port}`);
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

async function run(root, target, flags = []) {
  const io = capture();
  const code = await runCaptureCommand(
    [
      "--workspace",
      root,
      target,
      ...["--sizes", "390,1440", "--screen", "home", "--state", "s"],
      ...["--phase", "after", "--topic", "t", "--round", "1"],
      ...flags,
    ],
    { cwd: root, ...io },
  );
  return { code, out: io.out.join(""), err: io.err.join("") };
}

function dimensions(bytes) {
  const chunk = bytes.toString("latin1", 12, 16);
  if (chunk === "VP8X") {
    return [bytes.readUIntLE(24, 3) + 1, bytes.readUIntLE(27, 3) + 1];
  }
  assert.equal(chunk, "VP8 ");
  return [bytes.readUInt16LE(26) & 0x3fff, bytes.readUInt16LE(28) & 0x3fff];
}

const shot = (root, size) =>
  dimensions(readFileSync(join(root, ROUND, `home-s-${size}-after.webp`)));

const sizesOf = (root) => [shot(root, 390), shot(root, 1440)];
const EXPECTED = [
  [390, 844],
  [1440, 900],
];
const VIEWPORT = '<meta name="viewport" content="width=device-width">';

test(
  "real browser: a checked report page at 390 and 1440",
  { skip },
  async () => {
    const root = makeReportWorkspace();
    writeAt(root, PAGE, page({ head: VIEWPORT, body: "<p>Text</p>" }));
    const result = await run(root, PAGE);
    assert.equal(result.code, 0, result.err);
    assert.deepEqual(sizesOf(root), EXPECTED);
  },
);

test(
  "real browser: a loopback app loads and nothing leaves",
  { skip: skipLan },
  async () => {
    const outside = await outsideWorld();
    const root = makeReportWorkspace();
    const html = `<!doctype html>${VIEWPORT}<img src="http://${outside.away}/img"><script>${outside.script}</script>`;
    const result = await withApp(html, (app) => run(root, `${app}/`));
    outside.close();
    assert.equal(result.code, 0, result.err);
    assert.deepEqual(sizesOf(root), EXPECTED);
    assert.match(result.err, /^blocked [1-9]\d* request\(s\)$/m);
    assert.deepEqual(outside.hits, []);
  },
);

test(
  "real browser: the arguments alone keep a page in",
  { skip: skipLan },
  async () => {
    const outside = await outsideWorld();
    const html = `<!doctype html><img src="http://${outside.away}/img"><script>${outside.script}</script>`;
    let served = 0;
    await withApp(html, (app) =>
      withBrowser(
        { browser: found, flags: loopbackArguments("127.0.0.1") },
        async ({ client }) => {
          const tab = await openPage(client, {
            scripts: true,
            blockedUrls: [],
          });
          await tab.load(`${app}/`, {
            ...TIMINGS,
            idleMs: 3000,
            settleMs: 100,
          });
          await client.delay(500);
          const { result } = await tab.send("Runtime.evaluate", {
            expression: "document.images.length",
          });
          served = result.value;
        },
      ),
    );
    outside.close();
    assert.equal(served, 1);
    assert.deepEqual(outside.hits, []);
  },
);

test("real browser: a redirect off loopback fails", { skip }, async () => {
  const root = makeReportWorkspace();
  const result = await withApp("", (app) => run(root, `${app}/leave`));
  assert.equal(result.code, 1);
  assert.match(result.err, /^capture blocked: the page redirected outside/m);
});
