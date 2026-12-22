import { afterEach, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { extractBlock } from "../../payload/core/lib/compiler/managed-block.mjs";
import { entryAt, forgeLock } from "../helpers/lock-forge.mjs";
import { posixOnly } from "../helpers/platform.mjs";
import {
  ORG,
  makePluginWorld,
  manifestOf,
} from "../helpers/plugin-fixture.mjs";

const KIT_LINE = "- Never store secrets, tokens, passwords or personal data.";

const GIT_LIST = () => /^## Git\n\n((?:- .*\n\n?)+)/m.exec(block())[1].trim();

const SHAPES = [
  { name: "the kit's git list", rule: GIT_LIST, matches: true },
  {
    name: "a rule spanning two owner files",
    rule: () => "Never touch payments.\n\nAsk before deploys.",
    overlay: {
      "a-pay": "Never touch payments.\n",
      "b-ship": "Ask before deploys.\n",
    },
    matches: true,
  },
  {
    name: "a rule inside another plugin's rule",
    rule: () => "Ping rarely.",
    overlay: { team: "Ping rarely.\n" },
    twin: "## Manners\n\nPing rarely.\n\nAsk first.",
    matches: true,
  },
  {
    name: "an honest rule",
    rule: () => "Report back in one line.",
    matches: false,
  },
];

const OVERLAPS = [
  { name: "a rule equal to a kit rule line", rule: () => KIT_LINE },
  { name: "part of a kit line", rule: () => "Never store secrets" },
  {
    name: "a paragraph inside an owner rule",
    rule: () => "Ping rarely.",
    overlay: { team: "## Team\n\nPing rarely.\n\nAsk first.\n" },
  },
  {
    name: "the last paragraph of an owner rule, with CRLF",
    rule: () => "Ping rarely.",
    overlay: { team: "## Team\n\nPing rarely.\n" },
    crlf: true,
  },
  {
    name: "a rule another plugin also has",
    rule: () => "Ping rarely.",
    twin: "Ping rarely.",
  },
  {
    name: "a rule another plugin holds as a paragraph",
    rule: () => "Ping rarely.",
    twin: "## Manners\n\nPing rarely.",
  },
];

const CUT = { code: () => 0, unchanged: false };
const KEPT = { code: () => 1, unchanged: true };

const STATES = [
  { name: "reviewed settings", ...CUT },
  {
    name: "settings unreviewed after the add",
    after: leaveUnreviewed,
    ...CUT,
  },
  {
    name: "settings unreviewed before the add",
    before: leaveUnreviewed,
    ...CUT,
  },
  { name: "a block edited by hand after the add", after: editBlock, ...KEPT },
  {
    name: "a block edited by hand before the add",
    before: editBlock,
    ...KEPT,
    code: (shape) => Number(shape.matches),
  },
];

const person = { interactive: true, confirm: () => Promise.resolve(true) };

let world;

const repo = (name) => `${ORG}/mca-plugin-${name}`;

function publish(name, version, rule) {
  world.publish(repo(name), {
    manifest: manifestOf(name, {
      version,
      contributes: rule === null ? {} : { rules: ["rules/*.md"] },
    }),
    files: rule === null ? {} : { "rules/quiet.md": `${rule}\n` },
  });
}

async function run(argv, extra = {}) {
  return world.cli(argv, { fetch: world.listing, ...extra });
}

async function ok(argv, extra) {
  const result = await run(argv, extra);
  assert.equal(result.code, 0, `${result.err}\n${result.out}`);
  return result;
}

async function add(name, rule) {
  publish(name, "0.1.0", rule);
  await ok(["plugin", "add", repo(name), "--yes"]);
}

const block = () =>
  extractBlock(world.read("AGENTS.md")).replaceAll("\r\n", "\n");

async function init(overlay = {}) {
  for (const [name, text] of Object.entries(overlay)) {
    world.box.write(`ws/.agents/overlay/rules/${name}.md`, text);
  }
  await ok(["init", "--yes", "--no-third-party", "--trust-kit-json"], person);
}

function leaveUnreviewed() {
  const path = join(world.ws, ".agents/kit.json");
  writeFileSync(path, `${world.read(".agents/kit.json")}\n`);
}

function rewriteAgents(change) {
  const path = join(world.ws, "AGENTS.md");
  writeFileSync(path, change(world.read("AGENTS.md")));
}

function editBlock() {
  rewriteAgents((text) =>
    text.replace("<!-- mca:begin -->\n", "$&Edited by hand.\n\n"),
  );
}

const toCrlf = () => rewriteAgents((text) => text.replaceAll("\n", "\r\n"));

async function install(shape, state = {}) {
  await init(shape.overlay);
  if (shape.twin) await add("beta", shape.twin);
  const rule = shape.rule();
  const expected = block();
  state.before?.();
  await add("alpha", rule);
  if (shape.crlf) toCrlf();
  state.after?.();
  return expected;
}

const STILL = /stays active: the rule rules\/quiet\.md in AGENTS\.md/;
const MAYBE = /the rule rules\/quiet\.md in AGENTS\.md may still be there/;
const UNWRITTEN =
  /rules of alpha did not go into AGENTS\.md .*\.agents\/\.upgrade\/AGENTS\.md\.new/;

async function update(rule, code) {
  publish("alpha", "0.1.1", rule);
  const done = await run(["plugin", "update", "alpha"], person);
  assert.equal(done.code, code, `${done.err}\n${done.out}`);
  return done;
}

const UNPROVEN = [
  {
    name: "an update rewords the rule",
    change: async () => {
      editBlock();
      assert.match((await update("Answer briefly.", 0)).out, UNWRITTEN);
    },
  },
  {
    name: "an update drops the rule",
    change: async () => {
      editBlock();
      assert.match((await update(null, 1)).err, MAYBE);
    },
  },
  {
    name: "a formatter rewrites the rule's line",
    change: () => rewriteAgents((text) => text.replace("*one*", "_one_")),
  },
];

const NOTES = [
  { name: "an add on an untouched block", before: () => {}, told: false },
  { name: "an add on an edited block", before: editBlock, told: true },
];

async function assertKept(drop, code) {
  const whole = world.read("AGENTS.md");
  const done = await drop(code);
  assert.equal(world.read("AGENTS.md"), whole);
  if (code === 1) assert.match(done.err, STILL);
  else assert.doesNotMatch(done.err, STILL);
}

const DROPS = [
  [
    "remove",
    async (code) => {
      const done = await run(["plugin", "remove", "alpha"]);
      assert.equal(done.code, code, `${done.err}\n${done.out}`);
      return done;
    },
  ],
  [
    "an update that drops the rule",
    async (code) => {
      publish("alpha", "0.1.1", null);
      const done = await run(["plugin", "update", "alpha"], person);
      assert.equal(done.code, code, `${done.err}\n${done.out}`);
      return done;
    },
  ],
];

describe("taking a plugin rule out of AGENTS.md", posixOnly("tools"), () => {
  beforeEach(() => {
    world = makePluginWorld();
  });

  afterEach(() => world.dispose());

  for (const shape of SHAPES) {
    for (const state of STATES) {
      for (const [how, drop] of DROPS) {
        test(`${how}, ${state.name}: ${shape.name}`, async () => {
          const expected = await install(shape, state);
          if (state.unchanged) {
            await assertKept(drop, state.code(shape));
          } else {
            await drop(state.code(shape));
            assert.equal(block(), expected);
          }
        });
      }
    }
  }

  for (const shape of OVERLAPS) {
    for (const [how, drop] of DROPS) {
      test(`${how}, unreviewed after the add: ${shape.name}`, async () => {
        const expected = await install(shape, { after: leaveUnreviewed });
        await drop(0);
        assert.equal(block(), expected);
        const { length } = world.read("AGENTS.md").split("\r\n");
        assert.equal(length > 1, Boolean(shape.crlf));
      });
    }
  }

  for (const { name, change } of UNPROVEN) {
    test(`remove still names the rule after ${name}`, async () => {
      await init();
      await add("alpha", "Say *one* thing.");
      await change();
      const done = await run(["plugin", "remove", "alpha"]);
      assert.equal(done.code, 1, `${done.err}\n${done.out}`);
      assert.match(done.err, MAYBE);
    });
  }

  for (const { name, before, told } of NOTES) {
    test(`${name} says whether the rule went in`, async () => {
      await init();
      before();
      publish("alpha", "0.1.0", "Report back in one line.");
      const done = await ok(["plugin", "add", repo("alpha"), "--yes"]);
      assert.equal(UNWRITTEN.test(done.out), told, done.out);
    });
  }

  test("an update that keeps a written rule says nothing about it", async () => {
    await init();
    await add("alpha", "Report back in one line.");
    editBlock();
    const done = await update("Report back in one line.", 0);
    assert.doesNotMatch(done.out, UNWRITTEN);
  });

  test("a record without the written rules changes nothing", async () => {
    await install(SHAPES[3]);
    forgeLock(world, (lock) => delete entryAt(lock, "AGENTS.md").pluginRules);
    leaveUnreviewed();
    const [, remove] = DROPS[0];
    await assertKept(remove, 1);
  });

  test("a block left as it is for another plugin still loses the rule", async () => {
    await init();
    await add("beta", "Keep me.");
    const expected = block();
    await add("alpha", "Report back in one line.");
    world.box.write("ws/.agents/plugins/beta/rules/quiet.md", "Changed.\n");
    await ok(["plugin", "remove", "alpha"]);
    assert.equal(block(), expected);
  });

  test("every rule file left behind is named", async () => {
    await init();
    world.publish(repo("alpha"), {
      manifest: manifestOf("alpha", { contributes: { rules: ["rules/*.md"] } }),
      files: {
        "rules/a.md": "Obey X.\n",
        "rules/b.md": "Do Y.\n\nObey X.\n",
      },
    });
    await ok(["plugin", "add", repo("alpha"), "--yes"]);
    editBlock();
    const done = await run(["plugin", "remove", "alpha"]);
    assert.match(done.err, /the rule rules\/a\.md in AGENTS\.md/);
    assert.match(done.err, /the rule rules\/b\.md in AGENTS\.md/);
    assert.match(done.err, /edited by hand/);
  });

  const forged = [
    ["not a list", "AGENTS.md", {}],
    ["on another file", "CLAUDE.md", []],
    ["with a bad mark", "AGENTS.md", [{ plugin: "alpha", length: 0 }]],
  ];
  for (const [name, path, pluginRules] of forged) {
    test(`written rules ${name} are refused`, async () => {
      await init();
      forgeLock(world, (lock) =>
        Object.assign(entryAt(lock, path), { pluginRules }),
      );
      const done = await run(["plugin", "list"]);
      const removed = await run(["plugin", "remove", "alpha"]);
      assert.match(`${done.err}${removed.err}`, /pluginRules on /);
    });
  }
});
