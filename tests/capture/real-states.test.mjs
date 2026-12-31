import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, symlinkSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { runCaptureCommand } from "../../payload/core/lib/capture/cli.mjs";
import {
  findBrowser,
  TIMINGS,
  withBrowser,
} from "../../payload/core/lib/report/browsers.mjs";
import { openPage } from "../../payload/core/lib/report/cdp.mjs";
import { onWindows } from "../helpers/platform.mjs";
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

const DECK = ".agents/state/references/t/deck.html";
const STYLE =
  "button{font-size:32px;border:0}button:hover{background:#0a0}button:focus-visible{outline:8px solid #f0f}";
const SLIDES = `<!doctype html><style>${STYLE}</style><h1 id="n"></h1><button>Press</button><script>n.textContent="Slide "+location.hash.slice(1)</script>`;

async function withServer(handle, job) {
  const server = createServer(handle);
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  try {
    return await job(`http://127.0.0.1:${server.address().port}`);
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

async function run(
  root,
  target,
  { state = "plain", flags = [], ...deps } = {},
) {
  const io = capture();
  const code = await runCaptureCommand(
    [
      ...["--workspace", root, target, "--sizes", "600x400"],
      ...["--screen", "deck", "--state", state, "--phase", "after"],
      ...["--topic", "t", "--round", "1", ...flags],
    ],
    { cwd: root, ...io, ...deps },
  );
  return { code, err: io.err.join("") };
}

const picture = (root, state) =>
  readFileSync(join(root, ROUND, `deck-${state}-600x400-after.webp`));

const statePages = [
  ["a local file", DECK, SLIDES],
  [
    "a report page",
    PAGE,
    page({ head: `<style>${STYLE}</style>`, body: '<a href="#x">Go</a>' }),
  ],
];

for (const [name, rel, html] of statePages) {
  test(`real browser: ${name} shows hover and focus`, { skip }, async () => {
    const root = makeReportWorkspace();
    writeAt(root, rel, html);
    const element = rel === PAGE ? "a" : "button";
    const states = { plain: [], focus: ["--focus", element] };
    if (rel !== PAGE) states.hover = ["--hover", element];
    for (const [state, flags] of Object.entries(states)) {
      const result = await run(root, `${rel}#3`, { state, flags });
      assert.equal(result.code, 0, result.err);
    }
    for (const state of Object.keys(states).slice(1)) {
      assert.notDeepEqual(picture(root, state), picture(root, "plain"), state);
    }
  });
}

test(
  "real browser: one slide address twice returns in under 15 s",
  { skip },
  async () => {
    const root = makeReportWorkspace();
    writeAt(root, DECK, SLIDES);
    const shots = [];
    for (const [state, slide] of [
      ["first", 2],
      ["again", 2],
      ["next", 3],
    ]) {
      const from = Date.now();
      const result = await run(root, `${DECK}#${slide}`, { state });
      assert.equal(result.code, 0, result.err);
      assert.ok(Date.now() - from < 15_000, `${state} took too long`);
      shots.push(picture(root, state));
    }
    assert.deepEqual(shots[1], shots[0]);
    assert.notDeepEqual(shots[2], shots[0]);
  },
);

test(
  "real browser: moving to another # address does not wait for a load",
  { skip },
  async () => {
    const html = (request, response) => response.end(SLIDES);
    await withServer(html, (app) =>
      withBrowser(
        { browser: found, flags: [], timings: { ...TIMINGS, runMs: 10_000 } },
        async ({ client }) => {
          const tab = await openPage(client, {
            scripts: true,
            blockedUrls: [],
          });
          for (const slide of [1, 2]) {
            await tab.load(`${app}/#${slide}`, TIMINGS);
          }
        },
      ),
    );
  },
);

test(
  "real browser: a local page reaches nothing but its own folder tree",
  { skip: skip || onWindows },
  async () => {
    const away = makeTempDir("mca-capture-away-");
    writeAt(away, "secret.svg", "<svg xmlns='http://www.w3.org/2000/svg'/>");
    const root = makeReportWorkspace();
    symlinkSync(join(away, "secret.svg"), join(root, "out.svg"));
    const hits = [];
    const other = (request, response) => {
      hits.push(request.url);
      response.end();
    };
    await withServer(other, async (address) => {
      const socket = address.replace("http", "ws");
      writeAt(
        root,
        "a.html",
        `<!doctype html><img src="${address}/img"><img src="out.svg"><img src="file://${away}/secret.svg"><iframe src="file://${away}/secret.svg"></iframe><script>fetch("${address}/fetch").catch(()=>{});new WebSocket("${socket}/ws");navigator.sendBeacon("${address}/beacon");window.open("${address}/popup");document.title=String(document.images[2].naturalWidth)</script>`,
      );
      const result = await run(root, "a.html");
      assert.equal(result.code, 0, result.err);
      assert.match(result.err, /^blocked [1-9]\d* request\(s\)$/m);
    });
    assert.deepEqual(hits, []);
  },
);

test(
  "real browser: a page that never loads ends at the limit and is closed",
  { skip },
  async () => {
    const root = makeReportWorkspace();
    const tempRoot = makeTempDir("mca-capture-temp-");
    const from = Date.now();
    const result = await withServer(
      () => {},
      (app) =>
        run(root, `${app}/`, {
          tempRoot,
          timings: { ...TIMINGS, runMs: 4000 },
        }),
    );
    assert.equal(result.code, 3);
    assert.match(result.err, /^capture timeout after 4 s/m);
    assert.ok(Date.now() - from < 15_000);
    assert.deepEqual(readdirSync(tempRoot), []);
  },
);
