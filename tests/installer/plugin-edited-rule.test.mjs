import { afterEach, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  appendFileSync,
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { extractBlock } from "../../payload/core/lib/compiler/managed-block.mjs";
import { sha256 } from "../../payload/core/lib/digest.mjs";
import { entryAt, forgeLock } from "../helpers/lock-forge.mjs";
import {
  ORG,
  makePluginWorld,
  manifestOf,
} from "../helpers/plugin-fixture.mjs";

const RULE = ".claude/rules/mca-alpha-web.md";
const OVERLAY_SOURCE = ".agents/overlay/path-rules/team.md";
const OVERLAY_RULE = ".claude/rules/mca-overlay-team.md";
const REPO = `${ORG}/mca-plugin-alpha`;
const INIT = ["init", "--yes", "--no-third-party", "--trust-kit-json"];
const UPDATE = ["plugin", "update", "alpha"];
const REMOVE = ["plugin", "remove", "alpha"];
const MINE = "\nMy own line.\n";
const WEB_RULE = "---\npaths: ['web/**']\n---\n\nWeb only.\n";

const person = { interactive: true, confirm: () => Promise.resolve(true) };

let world;

beforeEach(async () => {
  world = makePluginWorld();
  await world.init();
});
afterEach(() => world.dispose());

async function run(argv) {
  return world.cli(argv, { fetch: world.listing, ...person });
}

async function ok(argv) {
  const done = await run(argv);
  assert.equal(done.code, 0, `${argv.join(" ")}: ${done.err}\n${done.out}`);
  return done;
}

function publish(version, { pathRules = true } = {}) {
  world.publish(REPO, {
    manifest: manifestOf("alpha", {
      version,
      contributes: {
        rules: ["rules/*.md"],
        ...(pathRules ? { pathRules: ["path-rules/*.md"] } : {}),
      },
    }),
    files: {
      "rules/quiet.md": "Ping rarely.\n",
      "path-rules/web.md": WEB_RULE,
    },
  });
}

async function install() {
  publish("0.1.0");
  await ok(["plugin", "add", REPO, "--yes"]);
}

const read = (rel) => readFileSync(join(world.ws, rel), "utf8");
const edit = (rel) => appendFileSync(join(world.ws, rel), MINE);
const recorded = (rel) =>
  world.lock().entries.find((entry) => entry.path === rel);

function movedAside(rel) {
  const root = join(world.ws, ".agents", ".removed");
  if (!existsSync(root)) return [];
  return readdirSync(root)
    .map((stamp) => join(root, stamp, rel))
    .filter((path) => existsSync(path))
    .map((path) => readFileSync(path, "utf8"));
}

function whereIs(rel, text) {
  if (existsSync(join(world.ws, rel)) && read(rel) === text) return "in place";
  return movedAside(rel).includes(text) ? "moved aside" : "lost";
}

const RECORDS = [
  { name: "as the kit leaves it", spoil: async () => {} },
  {
    name: "that already holds the edited hash",
    spoil: async () =>
      forgeLock(world, (lock) => {
        entryAt(lock, RULE).sha256 = sha256(read(RULE));
      }),
  },
];

const REMOVALS = [
  { name: "plugin remove", steps: [REMOVE], ends: "moved aside" },
  {
    name: "plugin remove after a plugin update",
    steps: [["publish", "0.1.1"], UPDATE, REMOVE],
    ends: "moved aside",
  },
  {
    name: "plugin remove after mca sync, update and upgrade",
    steps: [["sync"], ["update"], ["upgrade", "--yes"], INIT, REMOVE],
    ends: "moved aside",
  },
  {
    name: "a plugin update that drops the rule",
    steps: [["publish", "0.1.1", { pathRules: false }], UPDATE],
    ends: "in place",
  },
  {
    name: "plugin remove after an update dropped the rule",
    steps: [["publish", "0.1.1", { pathRules: false }], UPDATE, REMOVE],
    ends: "moved aside",
  },
  { name: "uninstall", steps: [["uninstall", "--yes"]], ends: "in place" },
  {
    name: "uninstall --force",
    steps: [["uninstall", "--yes", "--force"]],
    ends: "moved aside",
  },
];

async function follow(steps) {
  for (const [command, ...args] of steps) {
    if (command === "publish") publish(...args);
    else {
      const done = await run([command, ...args]);
      assert.ok(done.code <= 1, `${command}: ${done.err}\n${done.out}`);
    }
  }
}

describe("a plugin path rule a person edited", () => {
  for (const record of RECORDS) {
    for (const { name, steps, ends } of REMOVALS) {
      test(`${name}, with a record ${record.name}, never loses it`, async () => {
        await install();
        edit(RULE);
        const mine = read(RULE);
        await record.spoil();
        await follow(steps);
        assert.equal(whereIs(RULE, mine), ends);
      });
    }
  }

  test("plugin remove says where the edited rule went", async () => {
    await install();
    edit(RULE);
    publish("0.1.1");
    await ok(UPDATE);
    const done = await ok(REMOVE);
    assert.match(done.out, /\.removed\/.*mca-alpha-web\.md/);
  });

  for (const argv of [["sync"], ["update"], ["upgrade", "--yes"], INIT]) {
    test(`${argv[0]} never records the edit as the kit's`, async () => {
      await install();
      const before = recorded(RULE);
      edit(RULE);
      await run(argv);
      assert.deepEqual(recorded(RULE), before);
    });
  }

  test("an update that drops the rule keeps its owner in the record", async () => {
    await install();
    const before = recorded(RULE);
    edit(RULE);
    publish("0.1.1", { pathRules: false });
    await ok(UPDATE);
    assert.deepEqual(recorded(RULE), before);
  });

  test("an untouched rule is still removed with the plugin", async () => {
    await install();
    await ok(REMOVE);
    assert.equal(existsSync(join(world.ws, RULE)), false);
    assert.deepEqual(movedAside(RULE), []);
  });
});

test("an edited path rule of the overlay survives every command", async () => {
  world.box.write(`ws/${OVERLAY_SOURCE}`, WEB_RULE);
  await ok(INIT);
  edit(OVERLAY_RULE);
  const mine = read(OVERLAY_RULE);
  for (const argv of [["sync"], ["update"], ["upgrade", "--yes"], INIT]) {
    await run(argv);
    assert.equal(whereIs(OVERLAY_RULE, mine), "in place", argv[0]);
  }
  rmSync(join(world.ws, OVERLAY_SOURCE));
  await ok(INIT);
  await run(["uninstall", "--yes"]);
  assert.equal(whereIs(OVERLAY_RULE, mine), "in place");
});

test("an edit to a block held for a plugin is still known as an edit later", async () => {
  await install();
  const rule = ".agents/plugins/alpha/rules/quiet.md";
  const block = () => extractBlock(read("AGENTS.md"));
  const source = read(rule);
  const edited = read("AGENTS.md").replace(
    "<!-- mca:begin -->\n",
    "$&Edited by hand.\n\n",
  );
  world.box.write("ws/AGENTS.md", edited);
  world.box.write(`ws/${rule}`, "Changed.\n");
  const before = recorded("AGENTS.md").sha256;
  await run(INIT);
  assert.equal(recorded("AGENTS.md").sha256, before);
  world.box.write(`ws/${rule}`, source);
  await run(INIT);
  assert.match(block(), /Edited by hand\./);
});
