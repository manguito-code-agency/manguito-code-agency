import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { copyModes } from "../../src/installer/links.mjs";
import {
  SHA_B,
  catalogFiles,
  clonePackage,
  fakeFetcher,
  makeWorld,
  recordAnswer,
  writeWebRepo,
} from "../helpers/mca-fixture.mjs";
import { forgeLock } from "../helpers/lock-forge.mjs";
import { onWindows } from "../helpers/platform.mjs";
import {
  SKILL_DIR,
  installImpeccable,
  impeccableFetcher,
  impeccableLock,
} from "../helpers/impeccable-program.mjs";
import { mirrorWorld } from "../helpers/skill-mirror-world.mjs";

let world;

beforeEach(() => {
  world = makeWorld();
});

afterEach(() => world.cleanup());

const NAME = "gestures";
const AGENTS = `.agents/skills/${NAME}`;
const CLAUDE = `.claude/skills/${NAME}`;
const CLAUDE_IMPECCABLE = ".claude/skills/impeccable";

const view = mirrorWorld(() => world);
const {
  tree,
  skills,
  scriptsIn,
  isFolder,
  isLink,
  stripClaudeSide,
  install,
  installGated,
  refresh,
  removedFiles,
} = view;
const recorded = (name = NAME) => view.recorded(name);
const assertMirrored = (name = NAME) => view.assertMirrored(name);
const outsideAgents = (name) =>
  recorded(name).filter((file) => !file.startsWith(`.agents/skills/${name}/`));

const MODE_CASES = [
  ["no flag", {}, false, false],
  ["--copy", { copy: true }, true, true],
  ["links.mode copy", { kit: { links: { mode: "copy" } } }, true, true],
  ["win32", { platform: "win32" }, true, true],
  ["copyFor claude", { kit: { links: { copyFor: ["claude"] } } }, false, true],
  [
    "copyFor antigravity",
    { kit: { links: { copyFor: ["antigravity"] } } },
    true,
    false,
  ],
];

for (const [label, options, agents, claude] of MODE_CASES) {
  test(`copy selection: ${label}`, () => {
    const found = copyModes({ kit: {}, platform: "linux", ...options });
    assert.deepEqual(found, { agents, claude });
  });
}

const FRESH_CASES = [
  ["--copy", ["--copy"], {}],
  ["win32", [], { platform: "win32" }],
];

for (const [label, flags, extra] of FRESH_CASES) {
  test(`a fresh install gives Claude a copy of every skill (${label})`, async () => {
    await install(flags, extra);
    assert.ok(skills().length > 1);
    for (const { name } of skills()) {
      assertMirrored(name);
      assert.deepEqual(outsideAgents(name), [`.claude/skills/${name}`]);
    }
  });
}

const REPAIRS = [
  ["init", ["init", "--yes"]],
  ["upgrade", ["upgrade"]],
  ["update", ["update", "--yes"]],
];

const MODES = [
  ["copy", ["--copy"], isFolder],
  ["default", [], onWindows ? isFolder : isLink],
];

for (const [command, argv] of REPAIRS) {
  for (const [mode, flags, shape] of MODES) {
    test(`${command} remakes a missing Claude side without fetching (${mode} mode), once`, async () => {
      await install(flags);
      stripClaudeSide();
      const offline = fakeFetcher({ offline: true });
      const fetcher = command === "update" ? offline : undefined;
      const first = await world.mca(argv, fetcher ? { fetcher } : {});
      assert.equal(first.code, 0, first.err);
      assert.deepEqual(offline.calls.fetch, []);
      for (const { name } of skills()) {
        assert.equal(shape(`.claude/skills/${name}`), true, name);
        assert.deepEqual(outsideAgents(name), [`.claude/skills/${name}`]);
      }
      const after = tree(".claude");
      const lock = world.read(".agents/kit.lock.json");
      const second = await world.mca(argv, fetcher ? { fetcher } : {});
      assert.equal(second.code, 0, second.err);
      assert.deepEqual(tree(".claude"), after);
      assert.equal(world.read(".agents/kit.lock.json"), lock);
    });
  }
}

test("a link from an earlier run becomes a copy with --copy and stays one", async () => {
  await install([]);
  assert.equal(isLink(CLAUDE), !onWindows);
  await world.mca(["init", "--yes", "--copy"]);
  assertMirrored();
  await world.mca(["init", "--yes"]);
  assertMirrored();
});

test("an unrecorded folder with the same bytes is adopted", async () => {
  await install();
  forgeLock(world, (lock) => {
    const item = lock.thirdParty.find((skill) => skill.name === NAME);
    item.files = item.files.filter((file) => file !== CLAUDE);
  });
  await world.mca(["upgrade"]);
  assertMirrored();
});

test("a folder the kit did not make is left alone and doctor says so", async () => {
  await install();
  stripClaudeSide();
  world.box.write(`ws/${CLAUDE}/notes.md`, "mine\n");
  const result = await world.mca(["upgrade"]);
  assert.match(result.out, /exists and is not a kit link; left alone/);
  assert.equal(world.read(`${CLAUDE}/notes.md`), "mine\n");
  assert.equal(recorded().includes(CLAUDE), false);
  const doctor = await world.mca(["doctor"]);
  assert.match(
    doctor.out,
    /gestures: Claude Code does not see it.*move .*aside/,
  );
});

test("doctor warns about a missing Claude side and mca upgrade clears it", async () => {
  await install();
  stripClaudeSide();
  const before = await world.mca(["doctor"]);
  assert.match(
    before.out,
    /gestures: Claude Code does not see it.*run mca upgrade/,
  );
  await world.mca(["upgrade"]);
  const after = await world.mca(["doctor"]);
  assert.doesNotMatch(after.out, /Claude Code does not see it/);
});

const EDITS = [
  ["a changed file", `${CLAUDE}/SKILL.md`],
  ["an added file", `${CLAUDE}/mine.md`],
];

const updated = () =>
  fakeFetcher({
    files: catalogFiles("v2"),
    heads: { "emilkowalski/skills": SHA_B },
  });

const KEEPERS = [
  ["skills update", ["skills", "update", NAME, "--yes"]],
  ["skills remove", ["skills", "remove", NAME]],
  ["uninstall", ["uninstall", "--yes"]],
];

for (const [edit, rel] of EDITS) {
  for (const [command, argv] of KEEPERS) {
    test(`${command} keeps ${edit} in the copy until --force`, async () => {
      await install();
      writeFileSync(join(world.ws, rel), "mine\n");
      const fetcher = updated();
      const kept = await world.mca(argv, { fetcher });
      assert.match(kept.out, /edited locally .*use --force/);
      assert.equal(world.read(rel), "mine\n");
      assert.equal(world.exists(`${AGENTS}/SKILL.md`), true);
      await world.mca([...argv, "--force"], { fetcher });
      assert.equal(removedFiles().includes(aside(rel)), true);
    });
  }

  test(`a repair keeps ${edit} and --force moves it aside`, async () => {
    await install();
    writeFileSync(join(world.ws, rel), "mine\n");
    const kept = await world.mca(["upgrade"]);
    assert.match(kept.out, /edited locally; kept/);
    assert.equal(world.read(rel), "mine\n");
    await world.mca(["upgrade", "--force"]);
    assertMirrored();
    assert.equal(removedFiles().includes(aside(rel)), true);
  });
}

function aside(rel) {
  return rel.replace(".claude/skills/", "claude-skills/");
}

test("a copy with a file missing is filled again", async () => {
  await install();
  rmSync(join(world.ws, `${CLAUDE}/SKILL.md`));
  await world.mca(["upgrade"]);
  assertMirrored();
});

test("an edited .agents side is never copied to Claude", async () => {
  await install();
  stripClaudeSide();
  writeFileSync(join(world.ws, `${AGENTS}/SKILL.md`), "mine\n");
  const result = await world.mca(["upgrade"]);
  assert.match(result.out, /does not match the install record/);
  assert.equal(world.exists(CLAUDE), false);
});

test("skills update refreshes both sides", async () => {
  await install();
  const result = await world.mca(["skills", "update", NAME, "--yes"], {
    fetcher: updated(),
  });
  assert.equal(result.code, 0, result.err);
  assert.match(world.read(`${CLAUDE}/SKILL.md`), /v2/);
  assertMirrored();
});

const REMOVALS = [
  ["skills remove", ["skills", "remove", NAME], () => [NAME]],
  ["uninstall", ["uninstall", "--yes"], () => skills().map(({ name }) => name)],
];

for (const [command, argv, names] of REMOVALS) {
  test(`${command} leaves no copy behind`, async () => {
    await install();
    const gone = names();
    const result = await world.mca(argv);
    assert.equal(result.code, 0, result.err);
    for (const name of gone) {
      assert.equal(world.exists(`.claude/skills/${name}`), false, name);
      assert.equal(world.exists(`.agents/skills/${name}`), false, name);
    }
  });
}

const ROLLBACKS = [
  ["0.3.2", false],
  ["0.3.3", true],
  ["0.4.0", true],
];

for (const [version, keeps] of ROLLBACKS) {
  test(`a rollback to ${version} ${keeps ? "keeps" : "drops"} the copies and upgrading has them again`, async () => {
    const old = clonePackage(world.box, { version });
    await install(["--copy"], { packageRoot: old });
    const newer = clonePackage(world.box, {
      lists: [{ version, dir: old }],
      version: "9.9.9",
    });
    await world.mca(["upgrade"], { packageRoot: newer });
    const back = await world.mca(["upgrade", "--rollback", "--yes"], {
      packageRoot: newer,
    });
    assert.equal(back.code, 0, back.err);
    assert.equal(world.exists(CLAUDE), keeps);
    assert.equal(recorded().includes(CLAUDE), keeps);
    await world.mca(["upgrade"], { packageRoot: newer });
    assertMirrored();
  });
}

test("an allowed program lands on both sides", async () => {
  await installGated("allowed");
  assert.ok(scriptsIn(CLAUDE_IMPECCABLE).length > 0);
  assertMirrored("impeccable");
});

const REFUSALS = [
  ["a clean copy", () => {}],
  [
    "an edited copy",
    () => writeFileSync(join(world.ws, `${CLAUDE_IMPECCABLE}/SKILL.md`), "x\n"),
  ],
  [
    "an edited .agents side",
    () =>
      writeFileSync(join(world.ws, `${SKILL_DIR}/notes/extra.md`), "mine\n"),
  ],
];

for (const [label, prepare] of REFUSALS) {
  test(`a refused program leaves the copy without scripts (${label})`, async () => {
    await installGated("allowed");
    prepare();
    recordAnswer(world, "refused");
    await refresh();
    assert.equal(impeccableLock(world).program, "withheld");
    const left = world.exists(CLAUDE_IMPECCABLE)
      ? scriptsIn(CLAUDE_IMPECCABLE)
      : [];
    assert.deepEqual(left, []);
  });
}

test("a withheld skill is copied without its program, and allowing it fills both sides", async () => {
  await installGated(null);
  assert.deepEqual(scriptsIn(CLAUDE_IMPECCABLE), []);
  assertMirrored("impeccable");
  recordAnswer(world, "allowed");
  await refresh();
  assert.ok(scriptsIn(CLAUDE_IMPECCABLE).length > 0);
  assertMirrored("impeccable");
});

test("a repair does not copy a program that is no longer allowed", async () => {
  await installImpeccable(world, "allowed");
  stripClaudeSide();
  recordAnswer(world, "refused");
  const result = await world.mca(["upgrade"]);
  assert.match(result.out, /installed but not allowed/);
  assert.equal(world.exists(CLAUDE_IMPECCABLE), false);
});

test("scripts planted into the copy of a withheld skill are moved aside on update", async () => {
  await installGated(null);
  world.box.write(`ws/${CLAUDE_IMPECCABLE}/scripts/launch`, "echo mine\n");
  await refresh();
  assert.deepEqual(scriptsIn(CLAUDE_IMPECCABLE), []);
  assertMirrored("impeccable");
});

test("a refused hook leaves neither the hook nor the scripts in the copy", async () => {
  const taste = "design-taste-frontend";
  const skillFile = `.claude/skills/${taste}/SKILL.md`;
  writeWebRepo(world.box);
  await world.mca(["init", "--yes", "--copy", "--no-third-party"], {
    interactive: false,
  });
  recordAnswer(world, "allowed", taste);
  await world.mca(["update", "--yes"], {
    interactive: false,
    fetcher: impeccableFetcher(),
  });
  assert.match(world.read(skillFile), /hooks:/);
  writeFileSync(join(world.ws, skillFile), `${world.read(skillFile)}edited\n`);
  recordAnswer(world, "refused", taste);
  await refresh();
  assert.doesNotMatch(world.read(skillFile), /hooks:/);
  assert.deepEqual(scriptsIn(`.claude/skills/${taste}`), []);
  assertMirrored(taste);
});
