import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { posixOnly } from "../helpers/platform.mjs";
import {
  ORG,
  makePluginWorld,
  manifestOf,
} from "../helpers/plugin-fixture.mjs";

const RULE = ".claude/rules/mca-guarded-scenes.md";
const SETTINGS = ".claude/settings.json";
const TOOL = "mcp__guarded-web__drop_all";

let world;

const file = (rel) => join(world.ws, rel);

async function lines(id) {
  const { out } = await world.cli(["doctor"]);
  return out.split("\n").filter((line) => line.slice(5).startsWith(`${id}:`));
}

async function changed(rel, text, id) {
  const before = readFileSync(file(rel), "utf8");
  if (text === null) rmSync(file(rel));
  else writeFileSync(file(rel), text);
  const found = await lines(id);
  writeFileSync(file(rel), before);
  return found.join("\n");
}

describe("doctor with a plugin installed", posixOnly("tools"), () => {
  before(async () => {
    world = makePluginWorld();
    await world.init();
    world.publish(`${ORG}/mca-plugin-guarded`, {
      manifest: manifestOf("guarded", {
        contributes: {
          pathRules: ["path-rules/*.md"],
          connectors: [
            {
              name: "guarded-web",
              type: "http",
              url: "https://mcp.example.com/mcp",
              deny: ["drop_all"],
            },
          ],
          roleUses: {
            explorer: { connectors: { "guarded-web": ["look"] } },
          },
        },
      }),
      files: {
        "path-rules/scenes.md":
          '---\npaths: "**/*.blend"\n---\n\nNever overwrite a scene.\n',
      },
    });
    const done = await world.cli([
      "plugin",
      "add",
      `${ORG}/mca-plugin-guarded`,
      "--yes",
    ]);
    assert.equal(done.code, 0, `${done.err}\n${done.out}`);
  });

  after(() => world.dispose());

  test("a helper keeps the connector tool a plugin grants it", async () => {
    assert.equal((await world.cli(["sync"])).code, 0);
    assert.match(
      readFileSync(file(".claude/agents/explorer.md"), "utf8"),
      /^tools: .*mcp__guarded-web__look/m,
    );
  });

  test("finding 8: the plugin's path rule is counted and watched", async () => {
    const [clean] = await lines("path-rules");
    assert.match(clean, /^OK .*1 path rules in place/);
    const rule = readFileSync(file(RULE), "utf8");
    const edited = await changed(RULE, `${rule}extra\n`, "path-rules");
    assert.match(edited, /^WARN .*mca-guarded-scenes\.md/);
    const removed = await changed(RULE, null, "path-rules");
    assert.match(removed, /^WARN .*mca-guarded-scenes\.md \(missing\)/);
  });

  test("finding 17: plugin servers are counted", async () => {
    const [line] = await lines("connectors");
    assert.match(line, /1 from plugins: guarded-web/);
  });

  const broken = [
    ["is not plain JSON", (text) => `// note\n${text}`],
    ["does not list their denies", () => "{}\n"],
  ];

  for (const [cause, rewrite] of broken) {
    test(`a settings file that ${cause} is named with the open tools`, async () => {
      assert.match((await lines("plugins"))[0], /^OK /);
      const text = readFileSync(file(SETTINGS), "utf8");
      const found = await changed(SETTINGS, rewrite(text), "plugins");
      assert.match(found, new RegExp(`^WARN .*guarded: .*${cause}`));
      assert.ok(found.includes(TOOL), found);
    });
  }
});
