import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { posixOnly } from "../helpers/platform.mjs";
import {
  ORG,
  makePluginWorld,
  manifestOf,
} from "../helpers/plugin-fixture.mjs";
import { mcp } from "../helpers/requirement-world.mjs";
import { scriptedPrompt } from "../helpers/scripted-prompt.mjs";

const REPO = `${ORG}/mca-plugin-example`;
const SCRIPT = `
process.stdout.write(JSON.stringify(process.argv.slice(2)));
process.exitCode = Number(process.argv[2] ?? 0) || 0;
`;

describe("plugin commands through the engine path", posixOnly("tools"), () => {
  let world;

  before(async () => {
    world = makePluginWorld();
    await world.init();
    world.publish(REPO, {
      manifest: manifestOf("example", {
        requires: [mcp()],
        contributes: {
          connectors: [
            {
              name: "example-http",
              type: "http",
              url: "https://mcp.example.com/mcp",
            },
          ],
          commands: { setup: "bin/setup.mjs", test: "bin/check.mjs" },
        },
      }),
      files: { "bin/setup.mjs": SCRIPT, "bin/check.mjs": SCRIPT },
    });
    const { extra } = scriptedPrompt(["y"]);
    const done = await world.cli(["plugin", "add", REPO], extra);
    assert.equal(done.code, 0, done.err);
  });

  after(() => world.dispose());

  async function forwarded(argv) {
    const runs = [];
    const done = await world.cli(argv, {
      spawnSync: (file, args, options) => {
        const env = { ...process.env, ...world.env, HOME: world.home };
        const run = spawnSync(file, args, {
          ...options,
          env,
          stdio: ["ignore", "pipe", "pipe"],
          encoding: "utf8",
        });
        runs.push({ ...run, stdio: options.stdio });
        return { status: run.status };
      },
    });
    return { done, runs };
  }

  const commands = [
    ["setup", ["setup"], 0, false],
    ["a failing setup", ["setup", "3"], 3, false],
    ["test with its own flag", ["test", "--send"], 0, true],
  ];
  for (const [name, args, code, reminded] of commands) {
    test(`${name} runs attached with the arguments as written`, async () => {
      const { done, runs } = await forwarded(["plugin", "example", ...args]);
      assert.equal(done.code, code, done.err);
      const [run] = runs;
      assert.equal(run.stdio, "inherit");
      assert.ok(run.stdout.startsWith(JSON.stringify(args.slice(1))));
      assert.equal(
        run.stdout.includes("sign in to example-http"),
        reminded,
        `${run.stdout}\n${run.stderr}`,
      );
    });
  }

  test("an installer verb is not forwarded", async () => {
    const { done, runs } = await forwarded(["plugin", "list"]);
    assert.equal(done.code, 0, done.err);
    assert.deepEqual(runs, []);
  });
});
