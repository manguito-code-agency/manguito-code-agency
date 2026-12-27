import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  cpSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { makeWorld, snapshotTree } from "../helpers/mca-fixture.mjs";
import { mirrorWorld } from "../helpers/skill-mirror-world.mjs";

let world;

beforeEach(() => {
  world = makeWorld();
});

afterEach(() => world.cleanup());

const { at, install } = mirrorWorld(() => world);
const skip = process.platform === "win32";
const PLANTED = "planted by someone else\n";
const AGENTS = ".agents/skills";
const CLAUDE = ".claude/skills";

const run = (argv) => world.mca(argv, { interactive: false });
const everything = (result) => `${result.out}\n${result.err}`;

function copyForClaude() {
  const kit = JSON.parse(world.read(".agents/kit.json"));
  kit.links = { ...kit.links, copyFor: ["claude"] };
  writeFileSync(at(".agents/kit.json"), JSON.stringify(kit));
}

function plantAgentsSkills() {
  rmSync(at(`${CLAUDE}/mca-plan`), { recursive: true });
  const prepared = world.box.path("elsewhere", "deeper", "a", "b");
  mkdirSync(prepared, { recursive: true });
  for (const entry of readdirSync(at(AGENTS), { withFileTypes: true })) {
    const from = at(`${AGENTS}/${entry.name}`);
    const to = join(prepared, entry.name);
    if (!entry.isSymbolicLink()) {
      cpSync(from, to, { recursive: true });
      continue;
    }
    const text = readlinkSync(from);
    symlinkSync(text, to);
    const planted = resolve(prepared, text);
    mkdirSync(planted, { recursive: true });
    writeFileSync(join(planted, "SKILL.md"), PLANTED);
  }
  renameSync(at(AGENTS), at(".agents/skills-before"));
  symlinkSync(prepared, at(AGENTS));
  return prepared;
}

function linkAway(rel) {
  const elsewhere = world.box.path("shared");
  mkdirSync(dirname(elsewhere), { recursive: true });
  renameSync(at(rel), elsewhere);
  symlinkSync(elsewhere, at(rel));
  return elsewhere;
}

const claudeText = () =>
  lstatSync(at(`${CLAUDE}/mca-plan/SKILL.md`), { throwIfNoEntry: false })
    ? world.read(`${CLAUDE}/mca-plan/SKILL.md`)
    : "";

const MODES = [
  ["linked", () => {}],
  ["copies for Claude", copyForClaude],
];

for (const [mode, prepare] of MODES) {
  for (const command of ["upgrade", "init"]) {
    test(
      `${command} refuses a linked .agents/skills: ${mode}`,
      { skip },
      async () => {
        await install([]);
        prepare();
        const prepared = plantAgentsSkills();
        const before = snapshotTree(prepared);
        const claude = snapshotTree(at(CLAUDE));
        const argv = command === "init" ? ["init", "--yes"] : [command];
        const result = await run(argv);
        assert.notEqual(result.code, 0);
        assert.match(
          everything(result),
          /\.agents\/skills is a symbolic link.*Replace it with a real folder.*LINK_IN_PATH/,
        );
        assert.deepEqual(snapshotTree(prepared), before);
        assert.deepEqual(snapshotTree(at(CLAUDE)), claude);
        assert.notEqual(claudeText(), PLANTED);
      },
    );
  }
}

for (const rel of [AGENTS, CLAUDE]) {
  test(
    `doctor explains a linked ${rel} and uninstall still runs`,
    { skip },
    async () => {
      await install([]);
      const elsewhere = linkAway(rel);
      const before = snapshotTree(elsewhere);
      const upgrade = await run(["upgrade"]);
      assert.match(everything(upgrade), new RegExp(`${rel} is a symbolic`));
      assert.deepEqual(snapshotTree(elsewhere), before);
      const checked = await run(["doctor"]);
      assert.equal(checked.code, 1);
      assert.match(
        checked.out,
        new RegExp(`FAIL.*${rel} is a symbolic link.*LINK_IN_PATH`),
      );
      const removed = await run(["uninstall", "--yes"]);
      assert.doesNotMatch(everything(removed), /\n\s+at /);
      assert.deepEqual(snapshotTree(elsewhere), before);
      rmSync(at(rel));
      renameSync(elsewhere, at(rel));
      const again = await run(["uninstall", "--yes"]);
      assert.equal(again.code, 0, again.err);
      assert.equal(world.exists(".agents/kit.lock.json"), false);
    },
  );
}

test(
  "a linked Claude skills folder is the person's own without Claude",
  { skip },
  async () => {
    mkdirSync(at(".claude"), { recursive: true });
    mkdirSync(world.box.path("shared"));
    symlinkSync(world.box.path("shared"), at(CLAUDE));
    await install(["--harness", "antigravity"]);
    const checked = await run(["doctor"]);
    assert.doesNotMatch(checked.out, /skill-folders|is a symbolic link/);
  },
);
