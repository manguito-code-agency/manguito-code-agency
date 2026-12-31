import { afterEach, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { statusLineCommand } from "../../src/installer/statusline.mjs";
import { InstallerError } from "../../src/installer/confine.mjs";
import { pluginConfigPath } from "../../payload/core/lib/plugins/config-store.mjs";
import {
  catalogFiles,
  clonePackage,
  diagramFiles,
  fakeFetcher,
  makeWorld,
  repoRoot,
} from "../helpers/mca-fixture.mjs";
import { posixOnly } from "../helpers/platform.mjs";
import {
  ORG,
  makePluginWorld,
  manifestOf,
} from "../helpers/plugin-fixture.mjs";
import { setting } from "../helpers/requirement-world.mjs";

const REPO = `${ORG}/mca-plugin-alpha`;
const FOLDER = ".agents/plugins/alpha";
const SERVER = "alpha-http";
const INIT = ["init", "--yes", "--no-third-party", "--no-plugins"];
const UPDATE = ["update", "--yes"];
const SKIPPED =
  /Plugin update check skipped \(GitHub could not be reached\); later: mca plugin update/;

const { version: current } = JSON.parse(
  readFileSync(join(repoRoot, "package.json"), "utf8"),
);
const noNetwork = new URL("../helpers/no-network.mjs", import.meta.url).href;

let world;
let released;

function statuslineFreePackage(box) {
  const dir = clonePackage(box, { version: "0.2.3", lists: [] });
  const core = join(dir, "payload", "core");
  rmSync(join(core, "lib", "statusline", "cli.mjs"));
  const bin = join(core, "bin", "mca.mjs");
  const kept = readFileSync(bin, "utf8")
    .replace(/import \{[^}]*\} from "\.\.\/lib\/statusline\/cli\.mjs";\n/, "")
    .replace("\\n       ${statuslineUsage}", "")
    .replace("  statusline: runStatuslineCommand,\n", "");
  writeFileSync(bin, kept);
  return dir;
}

function publish(version, extra = {}) {
  ({ dir: released } = world.publish(REPO, {
    manifest: manifestOf("alpha", {
      version,
      recommend: { never: true },
      contributes: {
        connectors: [
          {
            name: SERVER,
            type: "http",
            url: "https://mcp.example.com/mcp",
          },
        ],
      },
      ...extra,
    }),
  }));
}

async function ok(argv, extra = {}) {
  const result = await world.cli(argv, { fetch: world.listing, ...extra });
  assert.equal(result.code, 0, `${result.err}\n${result.out}`);
  return result;
}

const installedVersion = () => world.plugins()[0]?.version;
const wired = () =>
  existsSync(join(world.ws, ".mcp.json")) &&
  world.read(".mcp.json").includes(SERVER);

describe("plugin lifecycle", posixOnly("tools"), () => {
  beforeEach(() => {
    world = makePluginWorld();
  });

  afterEach(() => world.dispose());

  test("a rollback below minKit leaves the plugin out; upgrade brings it back", async () => {
    await ok(INIT);
    const next = clonePackage(world.box, {
      version: "9.9.9",
      lists: [{ version: current, dir: repoRoot }],
    });
    const newer = (argv, preload = []) => {
      const bin = join(next, "bin", "mca.mjs");
      const result = spawnSync(
        process.execPath,
        ["--import", noNetwork, ...preload, bin, ...argv],
        {
          cwd: world.ws,
          encoding: "utf8",
          env: { ...world.env, HOME: world.home, PATH: process.env.PATH },
        },
      );
      assert.equal(result.status, 0, `${result.stderr}\n${result.stdout}`);
      return result.stdout;
    };
    publish("0.1.0", { minKit: "9.0.0" });
    newer(["upgrade"]);
    const ownTerminal =
      "data:text/javascript,process.stdin.isTTY=true;process.stdout.isTTY=true";
    newer(
      ["plugin", "add", released, "--yes", "--trust-plugin"],
      ["--import", ownTerminal],
    );
    assert.ok(wired());
    const back = newer(["upgrade", "--rollback", "--yes"]);
    const lines = back.split("\n").filter((line) => line.includes(FOLDER));
    assert.equal(lines.length, 1, back);
    assert.ok(
      lines[0].includes(`needs kit 9.0.0 or newer and this is ${current}`),
      lines[0],
    );
    assert.match(lines[0], /mca upgrade brings it back/);
    assert.ok(!wired());
    assert.equal(installedVersion(), "0.1.0");
    assert.ok(existsSync(join(world.ws, FOLDER, "mca-plugin.json")));
    newer(["upgrade"]);
    assert.ok(wired());
  });

  describe("update check in mca update", () => {
    beforeEach(async () => {
      await ok(INIT);
      publish("0.1.0");
      await ok(["plugin", "add", REPO, "--yes"]);
    });

    test("--yes applies an update that changes nothing to review", async () => {
      publish("0.2.0");
      const result = await ok(UPDATE);
      assert.match(result.out, /Updated 1 plugin\./);
      assert.equal(installedVersion(), "0.2.0");
    });

    const CHANGED = [
      ["license", { license: "Apache-2.0" }],
      ["contributions", { contributes: {} }],
    ];
    for (const [name, extra] of CHANGED) {
      test(`--yes keeps the plugin when its ${name} changed`, async () => {
        publish("0.2.0", extra);
        const result = await ok(UPDATE);
        assert.match(result.out, /Kept alpha as it is:/);
        assert.equal(installedVersion(), "0.1.0");
      });
    }

    const UNREACHED = [
      [
        "offline",
        () => ({
          fetcher: {
            ...world.fetcher,
            tags: async () => {
              throw new InstallerError("FETCH_FAILED", "no network");
            },
          },
        }),
      ],
      [
        "rate limited",
        () => ({
          fetch: async () =>
            new globalThis.Response("", {
              status: 403,
              headers: { "x-ratelimit-remaining": "0" },
            }),
        }),
      ],
    ];
    for (const [name, extra] of UNREACHED) {
      test(`${name} is one line and never a failure`, async () => {
        publish("0.2.0");
        const result = await ok(UPDATE, extra());
        assert.equal(result.out.match(new RegExp(SKIPPED, "g")).length, 1);
        assert.equal(result.err, "");
        assert.equal(installedVersion(), "0.1.0");
      });
    }

    const ELSEWHERE = Object.entries({
      darwin: "macos",
      linux: "linux",
      win32: "windows",
    })
      .filter(([platform]) => platform !== process.platform)
      .map(([, name]) => name);
    const KEPT = [
      ["a newer kit", { minKit: "99.0.0" }, /needs kit 99\.0\.0 or newer/],
      ["another OS", { systems: ELSEWHERE }, /is not for this OS/],
    ];
    for (const [name, extra, why] of KEPT) {
      test(`a release for ${name} keeps the installed one`, async () => {
        publish("0.2.0", extra);
        const result = await ok(UPDATE);
        const lines = result.out
          .split("\n")
          .filter((line) => line.includes("the installed one is kept"));
        assert.equal(lines.length, 1, result.out);
        assert.match(lines[0], why);
        assert.equal(result.err, "");
        assert.equal(installedVersion(), "0.1.0");
      });
    }

    for (const [name, argv, extra] of [
      ["--no-plugins", [...UPDATE, "--no-plugins"], {}],
      ["no terminal", ["update"], { interactive: false }],
    ]) {
      test(`${name} checks nothing`, async () => {
        publish("0.2.0");
        await ok(argv, extra);
        assert.equal(installedVersion(), "0.1.0");
      });
    }
  });

  test("uninstall removes the plugin, keeps its settings and says where", async () => {
    await ok(INIT);
    publish("0.1.0", { requires: [setting("topic", "slug")] });
    const flags = ["--plugin-config", "alpha.topic=alerts"];
    await ok(["plugin", "add", REPO, "--yes", ...flags]);
    const settings = pluginConfigPath("alpha", {
      env: world.env,
      homedir: world.home,
    });
    const result = await ok(["uninstall", "--yes"]);
    assert.ok(existsSync(settings));
    assert.ok(
      result.out.includes(`Your settings for alpha stay in ${settings}`),
      result.out,
    );
    assert.ok(!existsSync(join(world.ws, FOLDER)));
    assert.ok(!wired());
  });
});

describe("skills and Claude folder follow-ups", () => {
  beforeEach(() => {
    world = makeWorld();
  });

  afterEach(() => world.cleanup());

  test("a skill added by mca update reaches the roles in that run", async () => {
    await world.mca(["init", "--yes", "--no-third-party"]);
    world.box.write(
      "ws/.agents/overlay/roles/illustrator.md",
      "---\nname: illustrator\ndescription: Draws diagrams.\ntier: standard\neffort: medium\ntools: [read]\nskills: [diagram-design]\n---\n\nDraw.\n",
    );
    const fetcher = fakeFetcher({
      files: { ...diagramFiles(), ...catalogFiles() },
    });
    const result = await world.mca(["update", "--yes"], { fetcher });
    assert.equal(result.code, 0, `${result.err}\n${result.out}`);
    assert.match(
      world.read(".claude/agents/illustrator.md"),
      /skills:[\s\S]*diagram-design/,
    );
  });

  test("a rollback removes the usage figures from a custom Claude folder", async () => {
    const old = { version: "0.2.3", dir: statuslineFreePackage(world.box) };
    const next = clonePackage(world.box, { version: "9.9.9", lists: [old] });
    const custom = world.box.mkdir("custom-claude");
    const env = { MCA_ENGINE_HOME: world.engine, CLAUDE_CONFIG_DIR: custom };
    const run = async (argv, packageRoot) => {
      const result = await world.mca(argv, { env, packageRoot });
      assert.equal(result.code, 0, `${result.err}\n${result.out}`);
    };
    await run(["init", "--yes", "--no-third-party"], old.dir);
    await run(["upgrade"], next);
    await run(
      ["init", "--yes", "--no-third-party", "--statusline", "on"],
      next,
    );
    assert.equal(
      world.json(".claude/settings.json").statusLine.command,
      statusLineCommand(world.ws),
    );
    const limits = join(custom, "mca", "usage-limits.json");
    mkdirSync(dirname(limits), { recursive: true, mode: 0o700 });
    writeFileSync(limits, "{}\n");
    await run(["upgrade", "--rollback", "--yes"], next);
    assert.ok(!existsSync(limits));
  });
});
