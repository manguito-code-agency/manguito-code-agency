import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { effectiveKit } from "../../src/installer/manifest.mjs";
import { checkPlugins } from "../../payload/core/lib/doctor/plugins.mjs";
import { checkPluginRequires } from "../../payload/core/lib/doctor/plugin-requires.mjs";
import { parseManifest } from "../../payload/core/lib/plugins/manifest.mjs";
import {
  configProblem,
  settleRequirements,
  systemProblem,
} from "../../payload/core/lib/plugins/requires.mjs";
import { posixOnly } from "../helpers/platform.mjs";
import {
  ORG,
  makePluginWorld,
  manifestOf,
  manifestText,
} from "../helpers/plugin-fixture.mjs";

const NAMES = { darwin: "macos", linux: "linux", win32: "windows" };
const HERE = NAMES[process.platform];
const ELSEWHERE = Object.values(NAMES).filter((name) => name !== HERE);
const OTHER_PLATFORM = process.platform === "win32" ? "linux" : "win32";

const address = (extra = {}) => ({
  kind: "config",
  key: "server",
  type: "url",
  prompt: "Which server?",
  ...extra,
});
const GUARDED = address({ secure: true });

const parsed = (extra) => parseManifest(manifestText(manifestOf("kit", extra)));

describe("the manifest keys", () => {
  const rows = [
    ["a secure url", { requires: [GUARDED] }, null],
    ["secure turned off", { requires: [address({ secure: false })] }, null],
    ["a system list", { systems: ["macos", "linux", "windows"] }, null],
    [
      "secure on a text setting",
      { requires: [address({ type: "text", secure: true })] },
      /secure.*belongs to the url type/,
    ],
    [
      "secure that is not yes or no",
      { requires: [address({ secure: "yes" })] },
      /secure.*must be one of true, false/,
    ],
    ["no system at all", { systems: [] }, /systems.*must not be empty/],
    ["an unknown system", { systems: ["darwin"] }, /must be one of macos/],
    ["a system twice", { systems: ["linux", "linux"] }, /twice/],
  ];
  for (const [name, extra, message] of rows) {
    test(name, () => {
      const result = parsed(extra);
      assert.equal(result.ok, message === null, result.reason);
      if (message !== null) assert.match(result.reason, message);
    });
  }
});

describe("an address that must be https or private", () => {
  const accepted = [
    "https://example.com",
    "http://localhost:8080",
    "http://127.0.0.1",
    "http://10.1.2.3",
    "http://172.16.0.1",
    "http://172.31.255.255",
    "http://192.168.1.20:8080",
    "http://[::1]:80",
    "http://[fd12::1]",
  ];
  const refused = [
    "http://example.com/sometopic",
    "http://8.8.8.8",
    "http://172.32.0.1",
    "http://169.254.1.1",
    "http://localhost.example.com",
    "http://10.example.com",
    "http://[2001:db8::1]",
  ];
  for (const value of accepted) {
    test(`${value} is accepted`, () => {
      assert.equal(configProblem(GUARDED, value), null);
    });
  }
  for (const value of refused) {
    test(`${value} is refused only when asked for`, () => {
      assert.match(configProblem(GUARDED, value), /^must use https/);
      assert.equal(configProblem(address(), value), null);
    });
  }

  test("an answer to the question is checked too", async () => {
    const said = [];
    const asked = ["http://example.com", "https://example.com"];
    const settled = await settleRequirements(
      [{ name: "kit", requires: [GUARDED], harnesses: [], values: {} }],
      {
        platform: process.platform,
        ui: {
          out: (line) => said.push(line),
          ask: async () => asked.shift(),
          select: async () => "recheck",
        },
      },
    );
    assert.match(said.join("\n"), /server: must use https/);
    assert.deepEqual(settled.ready[0].values, {
      server: "https://example.com",
    });
  });
});

test("a system list is judged by the running system", () => {
  assert.equal(systemProblem(undefined, "freebsd"), null);
  assert.equal(systemProblem(["macos"], "darwin"), null);
  assert.match(
    systemProblem(["macos", "linux"], "win32"),
    /^not for this OS \(it runs on macos, linux\)$/,
  );
  assert.match(systemProblem(["windows"], "freebsd"), /not for this OS/);
});

describe("adding a plugin with these limits", posixOnly("tools"), () => {
  let world;

  const publish = (name, extra) =>
    world.publish(`${ORG}/mca-plugin-${name}`, {
      manifest: manifestOf(name, extra),
      files: { "rules/r.md": `Rule of ${name}.\n` },
    });
  const rules = { contributes: { rules: ["rules/*.md"] } };
  const add = (name, ...rest) =>
    world.cli(["plugin", "add", `${ORG}/mca-plugin-${name}`, "--yes", ...rest]);
  const doctorContext = (platform) => ({
    ws: world.ws,
    lock: world.lock(),
    kit: effectiveKit(world.ws, join(import.meta.dirname, "../../payload")),
    homedir: world.home,
    env: world.env,
    platform,
  });
  const reported = async (check, platform) => {
    const rows = [];
    await check(
      (id, status, message) => rows.push(`${id} ${status}: ${message}`),
      doctorContext(platform),
    );
    return rows.join("\n");
  };

  before(async () => {
    world = makePluginWorld();
    await world.init();
    publish("net", { ...rules, requires: [GUARDED] });
    publish("away", { ...rules, systems: ELSEWHERE });
    publish("home", { ...rules, systems: [HERE] });
  });

  after(() => world.dispose());

  test("a flag with a public http address is refused", async () => {
    const done = await add(
      "net",
      "--plugin-config",
      "net.server=http://example.com",
    );
    assert.notEqual(done.code, 0, done.out);
    assert.match(done.err, /net\.server must use https/);
    assert.deepEqual(world.plugins(), []);
  });

  test("a stored public http address is refused", async () => {
    const folder = join(world.home, ".config", "mca");
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    writeFileSync(
      join(folder, "net.json"),
      '{ "server": "http://example.com" }\n',
      { mode: 0o600 },
    );
    const done = await world.cli(
      ["init", "--yes", "--no-third-party", "--plugins", "net"],
      { fetch: world.listing },
    );
    assert.equal(done.code, 1, done.out);
    assert.match(done.out, /setting server: must use https/);
    assert.deepEqual(world.plugins(), []);
  });

  test("doctor names a public http address stored later", async () => {
    const stored = join(world.home, ".config", "mca", "net.json");
    writeFileSync(stored, '{ "server": "https://example.com" }\n');
    const done = await add(
      "net",
      "--plugin-config",
      "net.server=https://example.com",
    );
    assert.equal(done.code, 0, done.err);
    writeFileSync(stored, '{ "server": "http://example.com" }\n');
    assert.match(
      await reported(checkPluginRequires, process.platform),
      /plugin-requires warn: net: setting server: must use https/,
    );
  });

  test("a plugin for other systems is not added", async () => {
    const done = await add("away");
    assert.equal(done.code, 1, done.out);
    assert.match(done.err, /away is not for this OS \(it runs on /);
    assert.ok(!world.plugins().some((item) => item.name === "away"));
  });

  test("naming it in init is refused with the reason", async () => {
    const done = await world.cli(
      ["init", "--yes", "--no-third-party", "--plugins", "away"],
      { fetch: world.listing },
    );
    assert.equal(done.code, 1, done.out);
    assert.match(done.out, /Left out away: away is not for this OS/);
    assert.ok(!world.plugins().some((item) => item.name === "away"));
  });

  test("search marks the plugins for other systems", async () => {
    const done = await world.cli(["plugin", "search"], {
      fetch: world.listing,
    });
    assert.equal(done.code, 0, done.err);
    assert.match(done.out, /^away .*not for this OS$/m);
    assert.doesNotMatch(done.out, /^home .*not for this OS/m);
  });

  test("one installed elsewhere is reported, not compiled", async () => {
    const done = await add("home");
    assert.equal(done.code, 0, done.err);
    assert.match(await reported(checkPlugins, process.platform), /plugins ok/);
    assert.match(
      await reported(checkPlugins, OTHER_PLATFORM),
      new RegExp(
        `plugins warn: .*home: not for this OS \\(it runs on ${HERE}\\), so it is left out`,
      ),
    );
    assert.doesNotMatch(
      await reported(checkPluginRequires, OTHER_PLATFORM),
      /home:/,
    );
  });
});
