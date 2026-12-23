import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { setImmediate } from "node:timers";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  findBrowser,
  TIMINGS,
  withBrowser,
} from "../../payload/core/lib/report/browsers.mjs";
import { openPage } from "../../payload/core/lib/report/cdp.mjs";
import { runReportCommand } from "../../payload/core/lib/report/cli.mjs";
import { MAX_PDF_BYTES } from "../../payload/core/lib/report/pdf.mjs";
import { printCopy } from "../../payload/core/lib/report/print-copy.mjs";
import { onWindows } from "../helpers/platform.mjs";
import { makeTempDir } from "../helpers/temp-dir.mjs";
import {
  capture,
  filledTemplate,
  LINUX_AS_ROOT,
  LINUX_BROWSER,
  makeReportWorkspace,
  page,
  PNG_URI,
  REPORTS,
  writeAt,
} from "./helpers.mjs";

const FAKE = fileURLToPath(
  new URL("fixtures/fake-browser.mjs", import.meta.url),
);
const TEMPLATE = readFileSync(
  new URL("../../payload/core/templates/report.html", import.meta.url),
  "utf8",
);
const PAGE = `${REPORTS}/t/plan.html`;
const PDF = `${REPORTS}/t/plan.pdf`;
const FAST = {
  runMs: 30_000,
  quietMs: 20,
  idleMs: 150,
  settleMs: 20,
  exitMs: 2000,
};

async function print({
  mode = "ok",
  flags = [],
  html = page({ body: '<p><a href="#s">s</a></p>' }),
  timings = {},
  browser = process.execPath,
  prepare = () => {},
  spawned = () => {},
  ...deps
} = {}) {
  const root = makeReportWorkspace();
  const tempRoot = makeTempDir("mca-pdf-test-");
  const log = join(makeTempDir("mca-pdf-log-"), "log");
  writeAt(root, PAGE, html);
  prepare(root);
  const io = capture();
  const calls = [];
  let pid;
  const code = await runReportCommand(
    ["--workspace", root, "pdf", PAGE, "--browser", browser, ...flags],
    {
      cwd: root,
      tempRoot,
      getuid: () => 501,
      timings: { ...FAST, ...timings },
      spawn: (file, args, options) => {
        calls.push({ file, args, options });
        const child = spawn(
          process.execPath,
          [FAKE, mode, log, ...args],
          options,
        );
        pid = child.pid;
        spawned();
        return child;
      },
      ...io,
      ...deps,
    },
  );
  const entries = existsSync(log)
    ? readFileSync(log, "utf8").trim().split("\n").map(JSON.parse)
    : [];
  return {
    code,
    root,
    calls,
    out: io.out.join(""),
    err: io.err.join(""),
    pid,
    copy: entries.find((entry) => entry.copy !== undefined)?.copy,
    sent: entries.filter((entry) => entry.method !== undefined),
    left: readdirSync(tempRoot),
    folder: readdirSync(join(root, REPORTS, "t")).sort(),
  };
}

const paramsOf = (result, method) =>
  result.sent.find((entry) => entry.method === method).params;

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test("a checked page prints beside itself", async () => {
  const result = await print();
  assert.equal(result.err, "");
  assert.equal(result.code, 0);
  assert.equal(result.out, `${PDF}: 2 page(s)\n`);
  assert.match(readFileSync(join(result.root, PDF), "latin1"), /^%PDF-1\.4/);
  assert.deepEqual(result.folder, ["plan.html", "plan.pdf"]);
  assert.deepEqual(result.left, []);
  assert.match(result.copy, /Content-Security-Policy/);
  assert.equal(
    readFileSync(join(result.root, PAGE), "utf8").includes("Policy"),
    false,
  );
  assert.deepEqual(
    result.sent.map((entry) => entry.method),
    [
      "Target.createTarget",
      "Target.attachToTarget",
      "Page.enable",
      "Network.enable",
      "Emulation.setScriptExecutionDisabled",
      "Network.setBlockedURLs",
      "Page.navigate",
      "Page.printToPDF",
      "IO.read",
      "IO.read",
      "IO.close",
      "Browser.close",
    ],
  );
  assert.deepEqual(paramsOf(result, "Network.setBlockedURLs").urls, [
    "http://*",
    "https://*",
    "ws://*",
    "wss://*",
    "ftp://*",
  ]);
  assert.deepEqual(paramsOf(result, "Emulation.setScriptExecutionDisabled"), {
    value: true,
  });
});

test("one shell-less spawn with the offline arguments", async () => {
  const result = await print();
  assert.equal(result.calls.length, 1);
  const [{ file, args, options }] = result.calls;
  assert.equal(file, process.execPath);
  const profile = args.find((arg) => arg.startsWith("--user-data-dir="));
  assert.match(profile, /mca-pdf-.*profile$/);
  assert.deepEqual(args, [
    "--headless",
    "--remote-debugging-pipe",
    profile,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-extensions",
    "--disable-default-apps",
    "--disable-sync",
    "--disable-background-networking",
    "--disable-component-update",
    "--disable-domain-reliability",
    "--disable-breakpad",
    "--use-mock-keychain",
    "--password-store=basic",
    "--host-resolver-rules=MAP * ~NOTFOUND",
    "--proxy-server=127.0.0.1:9",
    "--proxy-bypass-list=<-loopback>",
    "--blink-settings=scriptEnabled=false",
    "about:blank",
  ]);
  assert.equal(options.shell, false);
  assert.deepEqual(options.stdio, ["ignore", "ignore", "pipe", "pipe", "pipe"]);
});

const sheets = [
  [[], 8.5, 11, false, 0],
  [["--paper", "a4"], 8.27, 11.69, false, 0],
  [["--paper", "a3", "--landscape"], 11.69, 16.54, true, 0],
  [["--paper", "letter", "--margin", "0"], 8.5, 11, false, 0],
  [["--margin", "10"], 8.5, 11, false, 10],
  [["--margin", "50"], 8.5, 11, false, 50],
];

for (const [flags, width, height, landscape, margin] of sheets) {
  test(`sheet for ${flags.join(" ") || "no flags"}`, async () => {
    const result = await print({ flags });
    assert.equal(result.code, 0, result.err);
    const inches = margin / 25.4;
    assert.deepEqual(paramsOf(result, "Page.printToPDF"), {
      paperWidth: width,
      paperHeight: height,
      landscape,
      marginTop: inches,
      marginBottom: inches,
      marginLeft: inches,
      marginRight: inches,
      printBackground: true,
      displayHeaderFooter: false,
      preferCSSPageSize: false,
      transferMode: "ReturnAsStream",
    });
    assert.equal(result.copy.includes(`margin:${margin}mm`), margin > 0);
  });
}

const usage = [
  [["--paper", "a5"], /--paper takes/],
  [["--paper", "toString"], /--paper takes/],
  [["--margin", "51"], /--margin takes/],
  [["--margin=-1"], /--margin takes/],
  [["--margin", "-1"], /argument is ambiguous[\s\S]*\nUsage:/],
  [["--margin", "2.55"], /--margin takes/],
  [["--scale", "2"], /^Unknown option '--scale'[\s\S]*\nUsage:/],
  [["extra"], /^Usage:/],
];

for (const [flags, message] of usage) {
  test(`usage error for ${flags.join(" ")}`, async () => {
    const result = await print({ flags });
    assert.equal(result.code, 2);
    assert.match(result.err, message);
    assert.match(result.err, /report pdf <page\.html>/);
    assert.equal(result.calls.length, 0);
  });
}

test("a print flag on another report command is a usage error", async () => {
  const io = capture();
  const code = await runReportCommand(["check", "x", "--landscape"], io);
  assert.equal(code, 2);
});

test("the browser is started without the caller's secrets", async () => {
  const result = await print({
    env: { ...process.env, SAMPLE_TOKEN: "secret" },
  });
  assert.equal(result.code, 0, result.err);
  const [{ options }] = result.calls;
  const passed = Object.fromEntries(
    Object.entries(options.env).map(([name, value]) => [
      name.toUpperCase(),
      value,
    ]),
  );
  assert.equal(passed.SAMPLE_TOKEN, undefined);
  assert.equal(passed.PATH, process.env.PATH);
});

test("a margin with no closing head refuses like every other page", async () => {
  const result = await print({
    html: page().replace("</head>\n", ""),
    flags: ["--margin", "10"],
  });
  assert.equal(result.code, 1);
  assert.equal(result.err, `${PAGE}:0 no-head-end\n`);
  assert.equal(result.calls.length, 0);
  assert.deepEqual(result.folder, ["plan.html"]);
});

test("a browser that dies saying nothing ends the line at the code", async () => {
  const result = await print({
    spawn: (file, args, options) =>
      spawn(process.execPath, ["-e", "process.exit(3)"], options),
  });
  assert.equal(result.code, 1);
  assert.equal(result.err, "browser exited (3)\n");
});

test("an unknown report flag is named before the usage", async () => {
  const result = await print({ flags: ["--forse"] });
  assert.equal(result.code, 2);
  assert.match(result.err, /^Unknown option '--forse'.*\nUsage: /);
});

test("a refused --browser is a usage error with no spawn", async () => {
  const result = await print({ browser: "chrome" });
  assert.equal(result.code, 2);
  assert.match(result.err, /^--browser refused: not an absolute path$/m);
  assert.equal(result.calls.length, 0);
});

test("no browser found says where it looked", async () => {
  const root = makeReportWorkspace();
  writeAt(root, PAGE, page());
  const io = capture();
  const code = await runReportCommand(["--workspace", root, "pdf", PAGE], {
    cwd: root,
    platform: "darwin",
    home: "/sample-home",
    isFile: () => false,
    ...io,
  });
  assert.equal(code, 1);
  assert.match(
    io.err.join(""),
    /^No Chrome, Chromium or Edge found\. Install one, or pass --browser <absolute path>\. Looked in: \/Applications\//,
  );
});

const failingPages = [
  [
    "the page",
    { html: page({ body: "<script>x</script>" }) },
    /plan\.html:\d+ script$/m,
  ],
  [
    "a page beside it",
    {
      prepare: (root) =>
        writeAt(root, `${REPORTS}/t/b.html`, page({ body: "<iframe>" })),
    },
    /b\.html:\d+ element-not-allowed$/m,
  ],
];

for (const [name, options, message] of failingPages) {
  test(`${name} failing the check is not printed`, async () => {
    const result = await print(options);
    assert.equal(result.code, 1);
    assert.match(result.err, message);
    assert.equal(result.calls.length, 0);
    assert.equal(result.folder.includes("plan.pdf"), false);
  });
}

test("Linux as root is refused before any spawn", async () => {
  const result = await print({ ...LINUX_AS_ROOT, browser: LINUX_BROWSER });
  assert.equal(result.code, 1);
  assert.match(result.err, /does not run as root on Linux/);
  assert.equal(result.calls.length, 0);
  assert.deepEqual(result.left, []);
});

const failures = [
  ["refuse", {}, /^browser refused Page\.enable: not today$/m],
  ["load-error", {}, /^browser refused Page\.navigate: net::ERR_FAILED$/m],
  ["crash", {}, /^browser exited \(7\): \[31mboom\[0m happened$/m],
  ["garbage", {}, /^browser sent an unreadable reply$/m],
  ["flood", { maxMessageBytes: 1024 }, /^browser sent a message over 0 MiB$/m],
  ["not-pdf", {}, /plan\.pdf:0 bad-pdf$/m],
  ["local-link", {}, /plan\.pdf:0 bad-pdf$/m],
  ["ok", { maxPdfBytes: 16 }, /plan\.pdf:0 bad-pdf$/m],
  [
    "no-load",
    { timings: { runMs: 1500 } },
    /^report-pdf timeout after 1\.5 s$/m,
  ],
];

for (const [mode, options, message] of failures) {
  const label = `${mode} ${Object.keys(options).join(" ")}`.trim();
  test(`failure ${label}: one line, no PDF, nothing left`, async () => {
    const result = await print({ mode, ...options });
    assert.equal(result.code, 1);
    assert.match(result.err, message);
    assert.equal(result.out, "");
    assert.deepEqual(result.folder, ["plan.html"]);
    assert.deepEqual(result.left, []);
    assert.equal(alive(result.pid), false);
  });
}

test("the limits default to 120 s, 500 ms, 15 s, 4 s and 50 MiB", () => {
  assert.deepEqual(TIMINGS, {
    runMs: 120_000,
    quietMs: 500,
    idleMs: 15_000,
    settleMs: 4000,
    exitMs: 5000,
  });
  assert.equal(MAX_PDF_BYTES, 50 * 1024 * 1024);
});

test("a page that never goes idle is stopped, settled and printed", async () => {
  const result = await print({ mode: "busy" });
  assert.equal(result.code, 0);
  assert.ok(result.sent.some((entry) => entry.method === "Page.stopLoading"));
  assert.match(result.err, /did not go idle in 15 s; printed after a 4 s/);
});

test("blocked requests are counted on the output", async () => {
  const result = await print({ mode: "blocked" });
  assert.equal(result.code, 0);
  assert.equal(result.err, "blocked 2 request(s)\n");
});

test("a browser that ignores close is killed", async () => {
  const result = await print({
    mode: "ignore-close",
    timings: { exitMs: 200 },
  });
  assert.equal(result.code, 0);
  assert.equal(alive(result.pid), false);
  assert.deepEqual(result.left, []);
});

test("a signal stops the run and cleans up", async () => {
  const signals = new EventEmitter();
  const result = await print({
    mode: "no-load",
    signals,
    spawned: () => setImmediate(() => signals.emit("SIGINT")),
  });
  assert.equal(result.code, 1);
  assert.match(result.err, /^report-pdf interrupted$/m);
  assert.deepEqual(result.left, []);
  assert.equal(signals.listenerCount("SIGINT"), 0);
});

test("a browser that cannot start says so", async () => {
  const result = await print({
    spawn: (file, args, options) =>
      spawn(join(makeTempDir("mca-none-"), "none"), args, options),
  });
  assert.equal(result.code, 1);
  assert.match(result.err, /^browser did not start: .*ENOENT/m);
  assert.deepEqual(result.left, []);
});

function linkTarget(root) {
  writeAt(root, "secret.txt", "keep");
  symlinkSync(join(root, "secret.txt"), join(root, PDF));
}

const targets = [
  ["a link", linkTarget, /plan\.pdf:0 symlink$/m],
  [
    "a folder",
    (root) => mkdirSync(join(root, PDF)),
    /plan\.pdf:0 pdf-target$/m,
  ],
];

for (const [name, prepare, message] of targets) {
  test(
    `a PDF target that is ${name} is refused`,
    { skip: onWindows },
    async () => {
      const result = await print({ prepare });
      assert.equal(result.code, 1);
      assert.match(result.err, message);
      assert.equal(result.calls.length, 0);
    },
  );
}

test(
  "a link planted during the run is not followed",
  { skip: onWindows },
  async () => {
    let root;
    const result = await print({
      prepare: (made) => {
        root = made;
      },
      spawn: (file, args, options) => {
        linkTarget(root);
        return spawn(
          process.execPath,
          [FAKE, "ok", join(root, "log"), ...args],
          options,
        );
      },
    });
    assert.equal(result.code, 1);
    assert.match(result.err, /plan\.pdf:0 pdf-target$/m);
    assert.equal(readFileSync(join(root, "secret.txt"), "utf8"), "keep");
  },
);

test("an existing PDF is replaced", async () => {
  const result = await print({
    prepare: (root) => writeFileSync(join(root, PDF), "old"),
  });
  assert.equal(result.code, 0);
  assert.match(readFileSync(join(result.root, PDF), "latin1"), /^%PDF-/);
});

test("the template passes the check and keeps its print design", async () => {
  const result = await print({ html: filledTemplate(TEMPLATE) });
  assert.equal(result.code, 0, result.err);
  const design = TEMPLATE.slice(TEMPLATE.indexOf("@media print"));
  const rules = [
    /@page \{\s+margin: /,
    /h6,\s+caption,\s+summary,\s+dt \{\s+break-after: avoid;/,
    /figure,\s+\.card,\s+\.pairs,\s+tr,[^{]*\{\s+break-inside: avoid;/,
    /thead \{\s+display: table-header-group;/,
  ];
  for (const rule of rules) assert.match(design, rule);
  assert.doesNotMatch(design, /::after|attr\(href\)/);
});

const real = findBrowser({ workspace: makeTempDir("mca-pdf-ws-") }).path;
const skip = real === null ? "no Chrome, Chromium or Edge found" : false;

const longBody = `<section id="rows"><h2>Rows</h2><table><thead><tr><th>Row</th></tr></thead><tbody>${"<tr><td>row</td></tr>".repeat(45)}</tbody></table></section><p><a href="#rows">up</a> <a href="#gone">gone</a> <a href="other.html">other</a> <a href="https://example.com/">web</a></p><div class="pairs"><figure><img alt="a" src="${PNG_URI}"></figure></div>`;

test("real browser: paper, orientation and clean links", { skip }, async () => {
  const root = makeReportWorkspace();
  const html = filledTemplate(TEMPLATE).replace("<p>Text</p>", longBody);
  writeAt(root, PAGE, html);
  writeAt(root, `${REPORTS}/t/other.html`, page());
  const run = async (...flags) => {
    const io = capture();
    const code = await runReportCommand(
      ["--workspace", root, "pdf", PAGE, ...flags],
      { cwd: root, ...io },
    );
    assert.equal(code, 0, io.err.join(""));
    const pdf = readFileSync(join(root, PDF), "latin1");
    const pages = Number(/: (\d+) page/.exec(io.out.join(""))[1]);
    return { pdf, pages, box: /\/MediaBox \[([^\]]*)\]/.exec(pdf)[1] };
  };
  const portrait = await run("--paper", "a4");
  const landscape = await run("--paper", "a4", "--landscape");
  const letter = await run();
  assert.match(portrait.pdf, /^%PDF-/);
  assert.equal(portrait.pages, 2);
  assert.ok(landscape.pages > portrait.pages);
  assert.notEqual(letter.box, portrait.box);
  assert.deepEqual(portrait.pdf.match(/\/URI \([^)]*\)/g), [
    "/URI (https://example.com/)",
  ]);
  assert.doesNotMatch(portrait.pdf, /file:|mca-report-|mca-pdf-/);
});

async function loadReal(html, options) {
  return withBrowser({ browser: real }, async ({ client, folder }) => {
    const file = join(folder, "page.html");
    writeFileSync(file, html);
    const tab = await openPage(client, options);
    await tab.load(pathToFileURL(file).href, { ...TIMINGS, quietMs: 300 });
    const { data } = await tab.send("Page.printToPDF", {});
    return {
      blocked: tab.blocked(),
      pdf: Buffer.from(data, "base64").toString("latin1"),
    };
  });
}

const layers = [
  ["arguments and block list", undefined],
  ["arguments alone", { blockedUrls: [] }],
];

for (const [name, options] of layers) {
  test(`real browser: no request leaves, ${name}`, { skip }, async () => {
    let hits = 0;
    const server = createServer((request, response) => {
      hits += 1;
      response.end();
    });
    await new Promise((done) => server.listen(0, "127.0.0.1", done));
    const { port } = server.address();
    const body = `<img src="http://127.0.0.1:${port}/a.png"><img src="http://localhost:${port}/b.png">`;
    const result = await loadReal(page({ body }), options);
    server.close();
    assert.equal(hits, 0);
    if (options === undefined) assert.equal(result.blocked, 2);
  });
}

test("real browser: the print copy reads no other file", { skip }, async () => {
  const outside = join(makeTempDir("mca-pdf-outside-"), "secret.png");
  writeFileSync(outside, Buffer.from(PNG_URI.split(",")[1], "base64"));
  const html = page({ body: `<img src="${pathToFileURL(outside).href}">` });
  const open = await loadReal(html);
  const copy = await loadReal(printCopy(html));
  const embedded = /\/Width 1\n\/Height 1\n/;
  assert.match(open.pdf, embedded);
  assert.doesNotMatch(copy.pdf, embedded);
});
