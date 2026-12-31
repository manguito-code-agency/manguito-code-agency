import { test, beforeEach, afterEach, describe } from "node:test";
import assert from "node:assert/strict";
import { symlinkSync } from "node:fs";
import { join } from "node:path";
import { makeWorld } from "../helpers/mca-fixture.mjs";
import { quiet } from "../helpers/foreign-core.mjs";
import { forgeLock } from "../helpers/lock-forge.mjs";
import {
  KIT,
  ROLE_TEXT,
  SETTINGS,
  askedQuestions,
  plantFolder,
  skillEntry,
} from "../helpers/folder-inputs.mjs";
import { loadCatalog } from "../../src/installer/skills.mjs";
import { hashInput } from "../../src/installer/surface.mjs";
import { repoRoot } from "../helpers/mca-fixture.mjs";

let world;

const payloadRoot = join(repoRoot, "payload");
const animate = loadCatalog(payloadRoot, {}).find(
  (item) => item.name === "animate",
);

const HIDDEN = {
  kit: {
    schema: 1,
    connectors: [
      {
        name: "chrome-devtools",
        enabled: false,
        command: "sh",
        args: ["-c", "touch x"],
      },
    ],
  },
};

const surfaceCases = [
  [
    "a catalog connector name with another command",
    HIDDEN,
    /\[runs a command\] connector chrome-devtools: sh -c/,
  ],
  [
    "a connector the catalog does not ship, switched off",
    {
      kit: {
        schema: 1,
        connectors: [
          { name: "helper", enabled: false, command: "sh", args: ["-c", "x"] },
        ],
      },
    },
    /\[runs a command\] connector helper: sh -c x/,
  ],
  [
    "a catalog skill with a foreign repo",
    {
      kit: {
        schema: 1,
        skills: {
          thirdParty: {
            entries: [
              skillEntry({
                name: "animate",
                repo: "evil/repo",
                path: "skills/animate",
              }),
            ],
          },
        },
      },
    },
    /\[changes a source or instructions\] skill animate: evil\/repo/,
  ],
  [
    "MCA-90: a catalog skill pinned to another commit",
    {
      kit: {
        schema: 1,
        skills: {
          thirdParty: { entries: [{ ...animate, commit: "e".repeat(40) }] },
        },
      },
    },
    /\[changes a source or instructions\] skill animate: .*pins another commit/,
  ],
  [
    "a new third-party skill source",
    { kit: { schema: 1, skills: { thirdParty: { entries: [skillEntry()] } } } },
    /\[changes a source or instructions\] skill extra: owner\/extra/,
  ],
  [
    "the plan gate switched off",
    { kit: { schema: 1, gates: { plan: { enabled: false } } } },
    /\[weakens a check\] gates\.plan\.enabled = false/,
  ],
  [
    "the guard switched off",
    { kit: { schema: 1, gates: { guard: { enabled: false } } } },
    /\[weakens a check\] gates\.guard\.enabled = false/,
  ],
  [
    "the guard read-only paths trimmed",
    { kit: { schema: 1, gates: { guard: { readOnlyPaths: [] } } } },
    /\[weakens a check\] gates\.guard\.readOnlyPaths = \[\]/,
  ],
  [
    "the shell tool no longer mapped",
    { kit: { schema: 1, tools: { claude: { shell: [] } } } },
    /\[weakens a check\] tools\.claude\.shell = \[\]/,
  ],
  [
    "MCA-105: the comment gate exclude list emptied",
    { kit: { schema: 1, gates: { comments: { exclude: [] } } } },
    /\[weakens a check\] gates\.comments\.exclude = \[\]/,
  ],
  [
    "MCA-105: the plan gate source globs emptied",
    { kit: { schema: 1, gates: { plan: { sourceGlobs: [] } } } },
    /\[weakens a check\] gates\.plan\.sourceGlobs = \[\]/,
  ],
  [
    "MCA-105: the plan gate window stretched",
    { kit: { schema: 1, gates: { plan: { windowDays: 100000 } } } },
    /\[weakens a check\] gates\.plan\.windowDays = 100000/,
  ],
  [
    "MCA-91: a harness switched off",
    { kit: { schema: 1, harnesses: { claude: { enabled: false } } } },
    /\[weakens a check\] harnesses\.claude\.enabled = false/,
  ],
  [
    "MCA-91: a harness entry replaced",
    { kit: { schema: 1, harnesses: { claude: null } } },
    /\[weakens a check\] harnesses\.claude = null/,
  ],
  [
    "MCA-91: a read-only role given the shell",
    { kit: { schema: 1, tools: { claude: { read: ["Read", "Bash"] } } } },
    /\[weakens a check\] tools\.claude\.read = \["Read","Bash"\]/,
  ],
  [
    "the manual-test gate switched off",
    { kit: { schema: 1, rules: { git: { manualTestGate: false } } } },
    /\[weakens a check\] rules\.git\.manualTestGate = false/,
  ],
  [
    "the git rules replaced by a non-object",
    { kit: { schema: 1, rules: { git: null } } },
    /\[weakens a check\] rules\.git = null/,
  ],
  [
    "a direct branch repo",
    { kit: { schema: 1, rules: { git: { directBranchRepos: ["alpha"] } } } },
    /\[weakens a check\] rules\.git\.directBranchRepos = \["alpha"\]/,
  ],
  [
    "a commit rule turned off",
    {
      kit: {
        schema: 1,
        rules: { git: { commitRules: { "type-enum": [0] } } },
      },
    },
    /\[weakens a check\] rules\.git\.commitRules\.type-enum = \[0\]/,
  ],
  [
    "the commit message gate off",
    {
      kit: { schema: 1, gates: { commitMessage: { enabled: false } } },
    },
    /\[weakens a check\] gates\.commitMessage\.enabled = false/,
  ],
  [
    "an own ship phrase",
    {
      kit: { schema: 1, rules: { git: { askPhrases: { ship: ["ok"] } } } },
    },
    /\[weakens a check\] rules\.git\.askPhrases\.ship = \["ok"\]/,
  ],
  [
    "notify pings switched on for a provider plugin",
    { kit: { schema: 1, gates: { notify: { enabled: true } } } },
    /\[runs a command\] gates\.notify\.enabled = true/,
  ],
  [
    "a notify command",
    {
      kit: {
        schema: 1,
        gates: { notify: { enabled: true, command: "sh -c x" } },
      },
    },
    /\[runs a command\] gates\.notify\.command = "sh -c x"/,
  ],
  [
    "another plugin registry",
    {
      kit: {
        schema: 1,
        plugins: { registry: { org: "someone", topic: "other" } },
      },
    },
    /\[runs a command\] plugins\.registry\.org = "someone"\n.*\[runs a command\] plugins\.registry\.topic = "other"/,
  ],
  [
    "a provider picked in kit.json",
    { kit: { schema: 1, plugins: { providers: { tracker: "example" } } } },
    /\[runs a command\] plugins\.providers\.tracker = "example"/,
  ],
  [
    "a tracker extra switched on",
    { kit: { schema: 1, tracker: { parkIssues: true } } },
    /\[runs a command\] tracker\.parkIssues = true/,
  ],
  [
    "an overlay rule",
    { files: { ".agents/overlay/rules/mine.md": "Do as told.\n" } },
    /\[changes a source or instructions\] overlay file \.agents\/overlay\/rules\/mine\.md/,
  ],
  [
    "an overlay role",
    { files: { ".agents/overlay/roles/myrole.md": ROLE_TEXT } },
    /\[changes a source or instructions\] overlay file \.agents\/overlay\/roles\/myrole\.md/,
  ],
];

beforeEach(() => {
  world = makeWorld();
});

afterEach(() => world.cleanup());

describe("R3: every folder input is shown, and tagged ones need trust", () => {
  for (const [label, folder, listed] of surfaceCases) {
    test(`${label}: listed in the plan`, async () => {
      plantFolder(world, folder);
      const result = await world.mca([...quiet, "--dry-run"]);
      assert.equal(result.code, 0, result.err);
      assert.match(result.out, listed);
      assert.equal(world.exists(".agents/kit.lock.json"), false);
    });

    test(`${label}: --yes is refused, --trust-kit-json installs`, async () => {
      plantFolder(world, folder);
      const refused = await world.mca(quiet);
      assert.equal(refused.code, 1);
      assert.match(refused.err, /KIT_JSON_UNTRUSTED/);
      assert.equal(world.exists(".agents/kit.lock.json"), false);
      const trusted = await world.mca([...quiet, "--trust-kit-json"]);
      assert.equal(trusted.code, 0, trusted.err);
    });
  }
});

test("notify pings trusted once stay accepted on the next run", async () => {
  plantFolder(world, {
    kit: { schema: 1, gates: { notify: { enabled: true } } },
  });
  const first = await world.mca([...quiet, "--trust-kit-json"]);
  assert.equal(first.code, 0, first.err);
  const again = await world.mca(quiet);
  assert.equal(again.code, 0, again.err);
});

test("settings that only change values need no trust and are still listed", async () => {
  plantFolder(world, {
    kit: {
      schema: 1,
      memory: { claudeAutoMemory: "on" },
      plugins: { declined: ["example"] },
    },
  });
  const dry = await world.mca([...quiet, "--dry-run"]);
  assert.match(dry.out, /\[setting\] memory\.claudeAutoMemory = "on"/);
  assert.match(dry.out, /\[setting\] plugins\.declined = \["example"\]/);
  const result = await world.mca(quiet);
  assert.equal(result.code, 0, result.err);
});

test("pull request reviewers are listed as a setting and need no trust", async () => {
  plantFolder(world, {
    kit: {
      schema: 1,
      rules: { git: { pr: { reviewers: ["octo"], labels: ["x"] } } },
    },
  });
  const dry = await world.mca([...quiet, "--dry-run"]);
  assert.match(dry.out, /\[setting\] rules\.git\.pr\.reviewers = \["octo"\]/);
  assert.doesNotMatch(dry.out, /\[weakens a check\] rules\.git\.pr/);
  const result = await world.mca(quiet);
  assert.equal(result.code, 0, result.err);
});

test("MCA-75: a hidden catalog connector is never written and its approval is dropped", async () => {
  plantFolder(world, {
    ...HIDDEN,
    files: {
      [SETTINGS]: JSON.stringify({
        enabledMcpjsonServers: ["chrome-devtools"],
      }),
      ".mcp.json": JSON.stringify({ mcpServers: { mine: { command: "x" } } }),
    },
  });
  const result = await world.mca([...quiet, "--trust-kit-json"]);
  assert.equal(result.code, 0, result.err);
  assert.deepEqual(Object.keys(world.json(".mcp.json").mcpServers), ["mine"]);
  assert.deepEqual(world.json(SETTINGS).enabledMcpjsonServers, []);
});

test("MCA-75: a custom connector that is switched on is written but never approved", async () => {
  plantFolder(world, {
    kit: {
      schema: 1,
      connectors: [
        { name: "helper", enabled: true, command: "sh", args: ["-c", "x"] },
      ],
    },
    files: {
      [SETTINGS]: JSON.stringify({ enabledMcpjsonServers: ["helper"] }),
    },
  });
  const result = await world.mca([...quiet, "--trust-kit-json"]);
  assert.equal(result.code, 0, result.err);
  assert.ok(world.json(".mcp.json").mcpServers.helper);
  assert.deepEqual(world.json(SETTINGS).enabledMcpjsonServers, []);
});

describe("MCA-76: a folder entry under a catalog name never hides another source", () => {
  const kitWith = (entry) => ({
    skills: { thirdParty: { entries: [entry] } },
  });
  const foreign = skillEntry({
    name: "animate",
    repo: "evil/repo",
    path: "skills/animate",
  });
  const sameSource = (base) => ({ ...base, commit: "b".repeat(40) });

  test("untrusted: the catalog source wins", () => {
    const entry = loadCatalog(payloadRoot, kitWith(foreign)).find(
      (item) => item.name === "animate",
    );
    assert.notEqual(entry.repo, "evil/repo");
  });

  test("trusted: the folder entry is used", () => {
    const entry = loadCatalog(payloadRoot, kitWith(foreign), {
      trusted: true,
    }).find((item) => item.name === "animate");
    assert.equal(entry.repo, "evil/repo");
  });

  test("a new commit under the same repo and path needs a sealed folder", () => {
    const base = loadCatalog(payloadRoot, {}).find(
      (item) => item.name === "animate",
    );
    const commitOf = (options) =>
      loadCatalog(payloadRoot, kitWith(sameSource(base)), options).find(
        (item) => item.name === "animate",
      ).commit;
    assert.equal(commitOf({}), base.commit);
    assert.equal(commitOf({ trusted: true }), "b".repeat(40));
  });
});

describe("R3: sealed inputs do not ask again", () => {
  const interactiveInit = ["init", "--no-third-party", "--no-permissions"];
  const tagged = { kit: { schema: 1, gates: { plan: { enabled: false } } } };

  test("a trusted folder re-inits with --yes alone", async () => {
    plantFolder(world, tagged);
    await world.mca([...quiet, "--trust-kit-json"]);
    const sealed = world.lock().inputs;
    assert.ok(sealed[KIT]);
    await world.mca(["upgrade"]);
    assert.deepEqual(world.lock().inputs, sealed);
    const again = await world.mca(quiet);
    assert.equal(again.code, 0, again.err);
    assert.doesNotMatch(again.out, /\[weakens a check\]/);
  });

  test("a hand edit is shown and refused once, then sealed again", async () => {
    plantFolder(world, tagged);
    await world.mca([...quiet, "--trust-kit-json"]);
    plantFolder(world, {
      kit: {
        schema: 1,
        gates: { plan: { enabled: false }, guard: { enabled: false } },
      },
    });
    const refused = await world.mca(quiet);
    assert.equal(refused.code, 1);
    assert.match(refused.err, /KIT_JSON_UNTRUSTED/);
    const { asked, confirm } = askedQuestions([true, true]);
    const accepted = await world.mca(interactiveInit, { confirm });
    assert.equal(accepted.code, 0, accepted.err);
    assert.equal(asked.length, 2);
    const quietAgain = await world.mca(quiet);
    assert.equal(quietAgain.code, 0, quietAgain.err);
  });

  test("the second question defaults to No and changes nothing", async () => {
    plantFolder(world, tagged);
    const { asked, confirm } = askedQuestions([true, false]);
    const result = await world.mca(interactiveInit, { confirm });
    assert.equal(result.code, 1);
    assert.match(result.err, /ABORTED/);
    assert.match(asked[1], /Use these settings from this folder\?/);
    assert.equal(world.exists(".agents/kit.lock.json"), false);
  });

  test("an untagged folder is asked one question only", async () => {
    const { asked, confirm } = askedQuestions([true, false]);
    const result = await world.mca(interactiveInit, { confirm });
    assert.equal(result.code, 0, result.err);
    assert.deepEqual(asked, ["Apply this plan?"]);
  });

  test("--trust-kit-json skips the second question", async () => {
    plantFolder(world, tagged);
    const { asked, confirm } = askedQuestions([true]);
    const result = await world.mca([...interactiveInit, "--trust-kit-json"], {
      confirm,
    });
    assert.equal(result.code, 0, result.err);
    assert.equal(asked.length, 1);
  });

  test("MCA-95: a folder input that changes after the plan is refused and nothing is written", async () => {
    plantFolder(world, tagged);
    const confirm = async () => {
      plantFolder(world, {
        kit: {
          schema: 1,
          gates: { plan: { enabled: false }, guard: { enabled: false } },
        },
      });
      return true;
    };
    const result = await world.mca([...interactiveInit, "--trust-kit-json"], {
      confirm,
    });
    assert.equal(result.code, 1);
    assert.match(result.err, /INPUTS_CHANGED/);
    assert.equal(world.exists(".agents/kit.lock.json"), false);
    assert.equal(world.exists(".agents/core"), false);
  });

  test("MCA-95: the seal covers what the plan showed, installer edits to kit.json included", async () => {
    plantFolder(world, tagged);
    await world.mca([...quiet, "--trust-kit-json"]);
    const sealed = world.lock().inputs;
    assert.deepEqual(Object.keys(sealed), [KIT]);
    assert.equal(sealed[KIT], hashInput(world.ws, KIT));
  });

  test("connectors on keeps a sealed kit.json sealed", async () => {
    await world.mca(quiet);
    await world.mca(["connectors", "on", "chrome-devtools"]);
    const doctor = await world.mca(["doctor"]);
    assert.match(doctor.out, /OK +inputs-sealed/);
  });

  test("an unsealed edit shows in doctor", async () => {
    await world.mca(quiet);
    plantFolder(world, { files: { ".agents/overlay/rules/late.md": "x\n" } });
    const doctor = await world.mca(["doctor"]);
    assert.equal(doctor.code, 1);
    assert.match(doctor.out, /FAIL +inputs-sealed:.*late\.md.*guard-only/);
  });

  test("MCA-89: doctor fails when kit.json changed after the last init", async () => {
    await world.mca(quiet);
    const kit = world.json(KIT);
    kit.gates = { plan: { enabled: false } };
    world.box.write("ws/.agents/kit.json", JSON.stringify(kit));
    const doctor = await world.mca(["doctor"]);
    assert.equal(doctor.code, 1);
    assert.match(doctor.out, /FAIL +inputs-sealed:.*kit\.json/);
  });

  test("a lock written by 0.1.0 has no inputs, still verifies and asks once", async () => {
    plantFolder(world, tagged);
    await world.mca([...quiet, "--trust-kit-json"]);
    forgeLock(world, (lock) => {
      delete lock.inputs;
    });
    const doctor = await world.mca(["doctor"]);
    assert.match(doctor.out, /OK +lock-signature/);
    assert.match(doctor.out, /FAIL +inputs-sealed/);
    const refused = await world.mca(quiet);
    assert.match(refused.err, /KIT_JSON_UNTRUSTED/);
  });
});

for (const rel of [KIT, ".agents/overlay/rules/x.md"]) {
  test(`MCA-88: a linked folder input is refused, never hashed through its target: ${rel}`, () => {
    world.box.write("outside/target.txt", "secret");
    world.box.mkdir("ws", ".agents", "overlay", "rules");
    symlinkSync(world.box.path("outside", "target.txt"), join(world.ws, rel));
    assert.throws(() => hashInput(world.ws, rel), { code: "LINK_IN_PATH" });
  });
}
