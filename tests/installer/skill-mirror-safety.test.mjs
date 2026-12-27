import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs, {
  appendFileSync,
  cpSync,
  mkdirSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { dirname, join } from "node:path";
import {
  catalogFiles,
  fakeFetcher,
  makeWorld,
  recordAnswer,
  writeExpoApp,
} from "../helpers/mca-fixture.mjs";
import { forgeLock } from "../helpers/lock-forge.mjs";
import {
  SKILL_DIR,
  impeccableFetcher,
} from "../helpers/impeccable-program.mjs";
import {
  GATED,
  failCopyWrites,
  mirrorWorld,
} from "../helpers/skill-mirror-world.mjs";

let world;

beforeEach(() => {
  world = makeWorld();
});

afterEach(() => world.cleanup());

const view = mirrorWorld(() => world);
const {
  at,
  tree,
  skills,
  skill,
  recorded,
  scriptsIn,
  isFolder,
  isLink,
  stripClaudeSide,
  install,
  installGated,
  refresh,
  removedFiles,
  assertMirrored,
} = view;

const NAME = "gestures";
const CLAUDE = `.claude/skills/${NAME}`;
const IMPECCABLE = "impeccable";
const COPY = `.claude/skills/${IMPECCABLE}`;
const STAGING = ".claude/.mca-copying";
const posix = process.platform !== "win32";

const put = (rel, content) => {
  mkdirSync(dirname(at(rel)), { recursive: true });
  writeFileSync(at(rel), content);
};
const doctor = async () => (await world.mca(["doctor"])).out;
const lines = (out, pattern) =>
  out.split("\n").filter((line) => pattern.test(line));

async function failedRepair(t, name) {
  const files = [...tree(`.agents/skills/${name}`).values()].filter((kind) =>
    kind.startsWith("file:"),
  );
  stripClaudeSide();
  const restore = failCopyWrites(t, name, { after: files.length - 1 });
  const result = await world.mca(["upgrade"]);
  restore();
  assert.equal(result.code, 1);
}

for (const gated of GATED) {
  test(`a copy that failed midway is completed by the next run: ${gated.skill}`, async (t) => {
    await installGated("allowed", gated);
    await failedRepair(t, gated.skill);
    assert.equal(world.exists(STAGING), false);
    const result = await world.mca(["upgrade"]);
    assert.equal(result.code, 0, result.err);
    assertMirrored(gated.skill);
  });

  test(`a copy that failed midway leaves no program after a refusal: ${gated.skill}`, async (t) => {
    await installGated("allowed", gated);
    await failedRepair(t, gated.skill);
    recordAnswer(world, "refused", gated.skill);
    await refresh();
    assert.deepEqual(scriptsIn(`.claude/skills/${gated.skill}`), []);
    assertMirrored(gated.skill);
  });
}

const LEFTOVERS = [
  ["upgrade", ["upgrade"]],
  ["uninstall", ["uninstall", "--yes"]],
];

for (const [command, argv] of LEFTOVERS) {
  test(`${command} clears what a killed copy left behind`, async () => {
    await install();
    put(`${STAGING}/${NAME}/SKILL.md`, "half\n");
    const result = await world.mca(argv);
    assert.equal(result.code, 0, result.err);
    assert.equal(world.exists(STAGING), false);
  });
}

function forgetCopy(name) {
  forgeLock(world, (lock) => {
    const item = lock.thirdParty.find((owned) => owned.name === name);
    item.files = item.files.filter((file) => file !== `.claude/skills/${name}`);
  });
}

test("an unrecorded kit folder with scripts is moved aside when not allowed", async () => {
  await installGated(null);
  forgetCopy(IMPECCABLE);
  put(`${COPY}/scripts/launch`, "echo left\n");
  const result = await refresh();
  assert.match(result.out, /held scripts\/ while its program is not allowed/);
  assert.deepEqual(scriptsIn(COPY), []);
  assert.equal(
    removedFiles().includes("claude-skills/impeccable/scripts/launch"),
    true,
  );
  assertMirrored(IMPECCABLE);
});

test("a folder of the person's own with scripts is left and named loudly", async () => {
  await installGated(null);
  forgetCopy(IMPECCABLE);
  rmSync(at(COPY), { recursive: true });
  put(`${COPY}/scripts/mine`, "echo mine\n");
  const result = await refresh();
  assert.match(
    result.out,
    /WARNING: holds scripts\/.*\.claude\/skills\/impeccable yourself/,
  );
  assert.equal(world.read(`${COPY}/scripts/mine`), "echo mine\n");
  assert.equal(recorded(IMPECCABLE).includes(COPY), false);
});

function plantAgentsScript() {
  put(`${SKILL_DIR}/scripts/launch`, "echo already here\n");
}

test("a refusal after a partly installed program leaves no scripts", async () => {
  await installGated(null);
  plantAgentsScript();
  recordAnswer(world, "allowed");
  await refresh();
  assert.equal(skill(IMPECCABLE).program, "withheld");
  recordAnswer(world, "refused");
  await refresh();
  assert.deepEqual(scriptsIn(COPY), []);
  assert.deepEqual(
    recorded(IMPECCABLE).filter((file) => file.includes("/scripts/")),
    [],
  );
});

test("a repair never copies a recorded program that is not allowed", async () => {
  await installGated("allowed");
  forgeLock(world, (lock) => {
    lock.thirdParty.find((owned) => owned.name === IMPECCABLE).program =
      "withheld";
  });
  recordAnswer(world, "refused");
  stripClaudeSide();
  await world.mca(["upgrade"]);
  assert.equal(world.exists(`${COPY}/SKILL.md`), true);
  assert.deepEqual(scriptsIn(COPY), []);
});

test("a repair never copies a SKILL.md that registers a refused hook", async () => {
  const [, taste] = GATED;
  await installGated("allowed", taste);
  forgeLock(world, (lock) => {
    lock.thirdParty.find((owned) => owned.name === taste.skill).program =
      "withheld";
  });
  recordAnswer(world, "refused", taste.skill);
  stripClaudeSide();
  const result = await world.mca(["upgrade"]);
  assert.match(result.out, /registers a hook that is not allowed/);
  assert.equal(world.exists(`.claude/skills/${taste.skill}`), false);
});

const DAMAGE = [
  [
    "partial",
    () => rmSync(at(`${CLAUDE}/SKILL.md`)),
    /Claude Code does not see it.*run mca upgrade/,
    ["upgrade"],
  ],
  [
    "missing a file",
    () => rmSync(at(`${CLAUDE}/notes/extra.md`), { recursive: true }),
    /differs from the install record \(missing: notes\/extra\.md\); run mca upgrade$/,
    ["upgrade"],
  ],
  [
    "edited",
    () => appendFileSync(at(`${CLAUDE}/SKILL.md`), "mine\n"),
    /differs .*changed or added: SKILL\.md\); run mca upgrade --force/,
    ["upgrade", "--force"],
  ],
  [
    "partial and edited",
    () => {
      rmSync(at(`${CLAUDE}/SKILL.md`));
      appendFileSync(at(`${CLAUDE}/notes/extra.md`), "mine\n");
    },
    /Claude Code does not see it.*run mca upgrade --force/,
    ["upgrade", "--force"],
  ],
  [
    "replaced by a file",
    () => {
      rmSync(at(CLAUDE), { recursive: true });
      put(CLAUDE, "mine\n");
    },
    /Claude Code does not see it.*run mca upgrade --force/,
    ["upgrade", "--force"],
  ],
];

for (const [label, damage, warning, argv] of DAMAGE) {
  test(`doctor reports a ${label} copy and its advice clears it`, async () => {
    await install();
    damage();
    assert.match(lines(await doctor(), /gestures:/).join("\n"), warning);
    await world.mca(argv);
    assert.deepEqual(lines(await doctor(), /gestures:/), []);
  });
}

const DRIFT = [
  [
    "edited",
    () => appendFileSync(at(`.agents/skills/${NAME}/SKILL.md`), "x\n"),
  ],
  ["missing", () => rmSync(at(`.agents/skills/${NAME}/SKILL.md`))],
];

for (const [label, damage] of DRIFT) {
  test(`doctor names the ${label} .agents file and a command that clears it`, async () => {
    await install();
    stripClaudeSide();
    damage();
    const warned = lines(await doctor(), /gestures.*differs|gestures.*missing/);
    assert.match(
      warned.join("\n"),
      /run mca skills add gestures --force \(needs network; your version moves/,
    );
    const result = await world.mca(["skills", "add", NAME, "--force"], {
      fetcher: fakeFetcher({ files: catalogFiles() }),
    });
    assert.equal(result.code, 0, result.err);
    assert.deepEqual(lines(await doctor(), /gestures/), []);
    assertMirrored(NAME);
  });
}

const EXPOSED = [
  ["recorded", () => {}, /run mca update$/],
  [
    "unrecorded",
    () => forgetCopy(IMPECCABLE),
    /run mca update, and if this stays, delete or move/,
  ],
  [
    "not installed by the kit",
    () =>
      forgeLock(world, (lock) => {
        lock.thirdParty = [];
      }),
    /run mca update, and if this stays/,
  ],
];

for (const [label, prepare, fix] of EXPOSED) {
  test(`doctor reports scripts that are still on Claude's side: ${label}`, async () => {
    await installGated("allowed");
    prepare();
    recordAnswer(world, "refused");
    const out = await doctor();
    const found = lines(out, /\.claude\/skills\/impeccable holds scripts\//);
    assert.match(found.join("\n"), fix);
    assert.deepEqual(lines(out, /impeccable.*withheld/), []);
  });
}

for (const gated of GATED) {
  test(`a file where a gated skill folder goes is left and reported: ${gated.skill}`, async () => {
    const rel = `.claude/skills/${gated.skill}`;
    gated.app(world.box);
    put(rel, "mine\n");
    const init = await world.mca(["init", "--yes"], {
      interactive: false,
      fetcher: impeccableFetcher(),
    });
    assert.doesNotMatch(`${init.out}\n${init.err}`, /ENOTDIR/);
    assert.match(init.out, new RegExp(`${rel}: exists and is not a kit link`));
    assert.equal(world.exists(".agents/kit.lock.json"), true);
    const checked = await world.mca(["doctor"]);
    assert.doesNotMatch(`${checked.out}\n${checked.err}`, /ENOTDIR/);
    assert.match(checked.out, new RegExp(`move ${rel} aside`));
    const upgrade = await world.mca(["upgrade"]);
    assert.equal(upgrade.code, 0, `${upgrade.out}\n${upgrade.err}`);
    assert.doesNotMatch(`${upgrade.out}\n${upgrade.err}`, /ENOTDIR/);
    assert.equal(world.read(rel), "mine\n");
  });
}

function linkSkillsElsewhere() {
  const elsewhere = at("shared-skills");
  renameSync(at(".claude/skills"), elsewhere);
  symlinkSync(elsewhere, at(".claude/skills"));
}

test(
  "doctor and update say the scripts remain behind a linked skills folder",
  { skip: !posix },
  async () => {
    await installGated("allowed");
    linkSkillsElsewhere();
    recordAnswer(world, "refused");
    const out = await doctor();
    assert.match(
      out,
      /holds scripts\/.*\.claude\/skills is a link the kit will not write through/,
    );
    for (const run of ["first", "second"]) {
      const update = await refresh();
      assert.match(
        `${update.out}\n${update.err}`,
        /LINK_IN_PATH.*the scripts remain: \.claude\/skills\/impeccable still holds scripts\//,
        run,
      );
    }
  },
);

test(
  "a link with Windows separators is still the kit's own",
  { skip: !posix },
  async () => {
    await install([]);
    rmSync(at(CLAUDE));
    symlinkSync(`..\\..\\.agents\\skills\\${NAME}`, at(CLAUDE));
    const result = await world.mca(["upgrade"]);
    assert.doesNotMatch(result.out, /not a kit link/);
    assert.equal(recorded(NAME).includes(CLAUDE), true);
  },
);

test("removing a copy retries while a file is held open", async (t) => {
  await install();
  const real = fs.rmSync;
  const seen = [];
  const mocked = t.mock.method(fs, "rmSync", (path, options) => {
    if (String(path).endsWith(join("skills", NAME))) seen.push(options);
    return real(path, options);
  });
  syncBuiltinESMExports();
  await world.mca(["skills", "remove", NAME]);
  mocked.mock.restore();
  syncBuiltinESMExports();
  assert.ok(seen.length > 0);
  for (const options of seen) assert.ok(options.maxRetries > 0);
});

const KIT_JSON_LINKS = [
  ["links.mode copy", { mode: "copy" }],
  ["links.copyFor claude", { copyFor: ["claude"] }],
];

for (const [label, links] of KIT_JSON_LINKS) {
  test(`kit.json ${label} gives Claude copies end to end`, async () => {
    await install([]);
    assert.equal(isLink(CLAUDE), posix);
    const kit = world.json(".agents/kit.json");
    put(".agents/kit.json", `${JSON.stringify({ ...kit, links }, null, 2)}\n`);
    const result = await world.mca(["init", "--yes", "--trust-kit-json"]);
    assert.equal(result.code, 0, result.err);
    for (const { name } of skills()) assertMirrored(name);
  });
}

test(
  "a link the person made at a skill's Claude path is left alone",
  { skip: !posix },
  async () => {
    await install();
    stripClaudeSide();
    cpSync(at(`.agents/skills/${NAME}`), at("mine"), { recursive: true });
    symlinkSync("../../mine", at(CLAUDE));
    const result = await world.mca(["upgrade"]);
    assert.match(result.out, /not a kit link; left alone/);
    await world.mca(["skills", "remove", NAME]);
    assert.equal(readlinkSync(at(CLAUDE)), "../../mine");
  },
);

function disableClaude() {
  const kit = world.json(".agents/kit.json");
  kit.harnesses = { ...kit.harnesses, claude: { enabled: false } };
  put(".agents/kit.json", `${JSON.stringify(kit, null, 2)}\n`);
}

test("a recorded copy still loses a refused program with Claude off", async () => {
  await installGated("allowed");
  disableClaude();
  await world.mca(["init", "--yes", "--trust-kit-json"]);
  recordAnswer(world, "refused");
  await refresh();
  assert.equal(isFolder(COPY), true);
  assert.deepEqual(scriptsIn(COPY), []);
});

test("a retired skill takes its copy with it", async () => {
  const retired = "design-taste-frontend-v1";
  const [, taste] = GATED;
  await installGated(null, taste);
  const { program, ...item } = skill(taste.skill);
  assert.ok(program);
  const renamed = (path) => path.replace(taste.skill, retired);
  for (const root of [".agents", ".claude"]) {
    cpSync(
      at(`${root}/skills/${taste.skill}`),
      at(`${root}/skills/${retired}`),
      { recursive: true },
    );
  }
  forgeLock(world, (lock) => {
    lock.thirdParty.push({
      ...item,
      name: retired,
      files: item.files.map(renamed),
      hashes: Object.fromEntries(
        Object.entries(item.hashes).map(([path, digest]) => [
          renamed(path),
          digest,
        ]),
      ),
    });
  });
  await refresh();
  assert.equal(skill(retired), undefined);
  assert.equal(world.exists(`.claude/skills/${retired}`), false);
  assert.equal(world.exists(`.agents/skills/${retired}`), false);
});

function asOldRelease(rel, list) {
  const settings = world.json(rel);
  const rules = settings.permissions[list];
  const index = rules.findIndex((rule) => rule.includes("bin/mca.mjs"));
  assert.ok(index >= 0);
  const old = rules[index].replace("bin/mca.mjs", "bin/agency.mjs");
  const current = rules[index];
  rules[index] = old;
  put(rel, `${JSON.stringify(settings, null, 2)}\n`);
  forgeLock(world, (lock) => {
    const entry = lock.entries.find((item) => item.path === rel);
    const items = entry.items[`permissions.${list}`];
    items[items.indexOf(current)] = old;
  });
}

test("the advice for a kit rule with the old command clears the warning", async () => {
  writeExpoApp(world.box);
  await world.mca(["init", "--yes", "--permissions", "on", "--no-third-party"]);
  asOldRelease(".claude/settings.json", "allow");
  assert.match(await doctor(), /kit permission rule .*run mca update/);
  await world.mca(["update", "--yes"], { fetcher: impeccableFetcher() });
  assert.doesNotMatch(await doctor(), /kit permission rule/);
});
