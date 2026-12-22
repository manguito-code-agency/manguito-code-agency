import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalPath } from "../../payload/core/lib/canonical-path.mjs";
import {
  browserEnv,
  browserProblem,
  findBrowser,
} from "../../payload/core/lib/report/browsers.mjs";
import { onWindows } from "../helpers/platform.mjs";
import { makeTempDir } from "../helpers/temp-dir.mjs";

const WORKSPACE = "/work/space";
const same = (path) => path;

const find = ({ present = [], workspace = WORKSPACE, ...options }) =>
  findBrowser({
    workspace,
    home: "/sample-home",
    isFile: (path) => present.includes(path),
    realpath: same,
    ...options,
  });

const macApp = (root, app) => `${root}/${app}.app/Contents/MacOS/${app}`;
const chromeMac = macApp("/Applications", "Google Chrome");
const edgeMac = macApp("/sample-home/Applications", "Microsoft Edge");
const programs = "C:\\Program Files";
const edgeWin = `${programs}\\Microsoft\\Edge\\Application\\msedge.exe`;
const chromeWin = `${programs}\\Google\\Chrome\\Application\\chrome.exe`;

const detection = [
  ["macOS Chrome first", "darwin", {}, [edgeMac, chromeMac], chromeMac],
  ["macOS home apps", "darwin", {}, [edgeMac], edgeMac],
  [
    "Linux fixed path before PATH",
    "linux",
    { PATH: "/opt/bin" },
    ["/opt/bin/chromium", "/usr/bin/microsoft-edge"],
    "/usr/bin/microsoft-edge",
  ],
  ["Linux snap", "linux", {}, ["/snap/bin/chromium"], "/snap/bin/chromium"],
  [
    "Linux PATH entry",
    "linux",
    { PATH: "/opt/bin" },
    ["/opt/bin/chromium"],
    "/opt/bin/chromium",
  ],
  [
    "Linux PATH entry inside the workspace",
    "linux",
    { PATH: `${WORKSPACE}/bin` },
    [`${WORKSPACE}/bin/chromium`],
    null,
  ],
  [
    "Linux relative PATH entry",
    "linux",
    { PATH: "bin:." },
    ["bin/chromium", "chromium"],
    null,
  ],
  [
    "Windows Edge before Chrome",
    "win32",
    { PROGRAMFILES: programs },
    [chromeWin, edgeWin],
    edgeWin,
  ],
  [
    "Windows relative ProgramFiles",
    "win32",
    { ProgramFiles: "Program Files" },
    ["Program Files\\Google\\Chrome\\Application\\chrome.exe"],
    null,
  ],
  ["unknown platform", "aix", {}, [chromeMac], null],
];

for (const [name, platform, env, present, expected] of detection) {
  test(`detection: ${name}`, () => {
    assert.equal(find({ platform, env, present }).path, expected);
  });
}

test("a browser linked into the workspace is skipped", () => {
  const found = find({
    platform: "darwin",
    env: {},
    present: [chromeMac],
    realpath: () => `${WORKSPACE}/chrome`,
  });
  assert.equal(found.path, null);
  assert.ok(found.looked.includes(chromeMac));
});

test("--browser must be an absolute regular file outside the workspace", () => {
  const workspace = makeTempDir("mca-browser-ws-");
  const outside = makeTempDir("mca-browser-out-");
  writeFileSync(join(workspace, "chrome"), "");
  writeFileSync(join(outside, "chrome"), "");
  mkdirSync(join(outside, "dir"));
  const cases = [
    ["chrome", "not an absolute path"],
    [join(outside, "missing"), "not a file"],
    [join(outside, "dir"), "not a file"],
    [join(workspace, "chrome"), "inside the workspace"],
    [join(outside, "chrome"), null],
  ];
  for (const [path, expected] of cases) {
    assert.equal(browserProblem(path, { workspace }), expected, path);
  }
});

test(
  "--browser linking into the workspace is refused",
  { skip: onWindows },
  () => {
    const workspace = makeTempDir("mca-browser-ws-");
    const link = join(makeTempDir("mca-browser-out-"), "chrome");
    writeFileSync(join(workspace, "chrome"), "");
    symlinkSync(join(workspace, "chrome"), link);
    assert.equal(browserProblem(link, { workspace }), "inside the workspace");
  },
);

const DATA_VOLUME = "/System/Volumes/Data";

for (const [name, respell] of [
  [
    "another letter case",
    (path) => path.replace("mca-browser-ws-", "MCA-Browser-WS-"),
  ],
  ["the macOS data volume", (path) => `${DATA_VOLUME}${path}`],
]) {
  test(`--browser inside the workspace spelled with ${name} is refused`, (t) => {
    const workspace = canonicalPath(makeTempDir("mca-browser-ws-"));
    writeFileSync(join(workspace, "chrome"), "");
    const spelled = respell(join(workspace, "chrome"));
    if (!existsSync(spelled)) {
      t.skip("this file system has no such spelling");
      return;
    }
    assert.equal(
      browserProblem(spelled, { workspace }),
      "inside the workspace",
    );
  });
}

test("the browser environment keeps only the listed names", () => {
  const env = {
    Path: "p",
    HOME: "h",
    TMPDIR: "t",
    SystemRoot: "s",
    LANG: "l",
    API_TOKEN: "no",
    NODE_OPTIONS: "no",
    LD_PRELOAD: "no",
    HTTP_PROXY: "no",
  };
  assert.deepEqual(Object.keys(browserEnv(env)), [
    "Path",
    "HOME",
    "TMPDIR",
    "SystemRoot",
    "LANG",
  ]);
});
