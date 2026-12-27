import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  appendFileSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, sep } from "node:path";
import {
  clonePackage,
  makeWorld,
  repoRelease,
  snapshotTree,
} from "../helpers/mca-fixture.mjs";
import {
  hookScriptPaths,
  plantEditedOldCore,
  plantLegacyNames,
  spawnHookCli,
} from "../helpers/legacy-workspace.mjs";
import { posixOnly } from "../helpers/platform.mjs";
import { LEGACY_CLI_FORWARD } from "../../payload/core/lib/legacy-names.mjs";

let world;

beforeEach(() => {
  world = makeWorld();
});

afterEach(() => world.cleanup());

const MODES = [
  ["link mode", []],
  ["copy mode", ["--copy"]],
];

const GENERATED = [
  ".claude/settings.json",
  ".agents/hooks.json",
  "AGENTS.md",
  "CLAUDE.md",
];

const quiet = ["init", "--yes", "--no-third-party"];

const release = () =>
  clonePackage(world.box, { lists: [repoRelease], version: "9.9.9" });

function normalized(file, text) {
  if (!file.endsWith(".json")) return text;
  const value = JSON.parse(text);
  value.permissions?.allow?.sort();
  return value;
}

function skillFolders(root) {
  return readdirSync(join(world.ws, root)).sort();
}

function treeText(dir, found = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) treeText(abs, found);
    else if (entry.isFile()) found.push([abs, readFileSync(abs, "utf8")]);
  }
  return found;
}

async function legacyWorkspace(flags) {
  await world.mca([...quiet, ...flags]);
  const before = {
    agents: skillFolders(".agents/skills"),
    claude: skillFolders(".claude/skills"),
    files: Object.fromEntries(
      GENERATED.map((file) => [file, normalized(file, world.read(file))]),
    ),
  };
  plantLegacyNames(world);
  return before;
}

for (const [label, flags] of MODES) {
  test(`upgrade moves a 0.2.3-shaped workspace to the mca names (${label})`, async () => {
    const before = await legacyWorkspace(flags);
    assert.equal(
      skillFolders(".agents/skills").every((n) => n.startsWith("agency-")),
      true,
    );
    const packageRoot = release();
    const result = await world.mca(["upgrade"], { packageRoot });
    assert.equal(result.code, 0, result.err + result.out);
    assert.deepEqual(skillFolders(".agents/skills"), before.agents);
    assert.deepEqual(skillFolders(".claude/skills"), before.claude);
    assert.equal(world.read(".agents/core/bin/agency.mjs"), LEGACY_CLI_FORWARD);
    assert.equal(world.exists(".agents/core/bin/mca.mjs"), true);
    assertHooksResolve();
    assert.match(result.out, /restart open agent sessions/);
    assert.match(result.out, /forwards to mca\.mjs until 0\.4\.0/);
    const lockPaths = world.lock().entries.map((entry) => entry.path);
    assert.deepEqual(
      lockPaths.filter((path) => path.includes("agency")),
      [],
    );
    for (const file of GENERATED) {
      assert.deepEqual(
        normalized(file, world.read(file)),
        before.files[file],
        file,
      );
    }
    const doctor = await world.mca(["doctor"], { packageRoot });
    assert.match(doctor.out, /OK\s+renamed: no agency-\* names left/);
    assert.equal(doctor.code, 0, doctor.out);
  });

  test(`an open session calling the old agency.mjs gets the same guard verdict as mca.mjs (${label})`, async () => {
    await legacyWorkspace(flags);
    await world.mca(["upgrade"], { packageRoot: release() });
    const forwarded = spawnHookCli(world, ".agents/core/bin/agency.mjs");
    const direct = spawnHookCli(world, ".agents/core/bin/mca.mjs");
    assert.equal(forwarded.status, 0, forwarded.stderr);
    assert.equal(
      JSON.parse(forwarded.stdout).hookSpecificOutput.permissionDecision,
      "deny",
    );
    assert.equal(forwarded.stdout, direct.stdout);
    assert.equal(forwarded.status, direct.status);
  });
}

function assertHooksResolve() {
  const scripts = hookScriptPaths(world);
  assert.notEqual(scripts.length, 0);
  for (const script of scripts)
    assert.equal(world.exists(script), true, script);
}

test("an edited copied core that lacks the new CLI refuses the upgrade and changes nothing", async () => {
  await legacyWorkspace(["--copy"]);
  plantEditedOldCore(world);
  const before = snapshotTree(world.ws);
  const result = await world.mca(["upgrade"], { packageRoot: release() });
  assert.equal(result.code, 1, result.out);
  assert.match(
    result.out,
    /edited copy and lacks \.agents\/core\/bin\/mca\.mjs.*nothing was changed.*--force/,
  );
  assert.deepEqual(snapshotTree(world.ws), before);
  assert.deepEqual(hookScriptPaths(world), [".agents/core/bin/agency.mjs"]);
  assertHooksResolve();
});

test("upgrade --force moves the edited core aside and the hooks resolve", async () => {
  await legacyWorkspace(["--copy"]);
  plantEditedOldCore(world);
  const result = await world.mca(["upgrade", "--force"], {
    packageRoot: release(),
  });
  assert.equal(result.code, 0, result.err + result.out);
  const [stamp] = readdirSync(join(world.ws, ".agents/.removed"));
  assert.match(
    readFileSync(
      join(world.ws, ".agents/.removed", stamp, "core/WORKFLOW.md"),
      "utf8",
    ),
    /my edit/,
  );
  assert.deepEqual(hookScriptPaths(world), [".agents/core/bin/mca.mjs"]);
  assertHooksResolve();
  assert.equal(spawnHookCli(world, ".agents/core/bin/agency.mjs").status, 0);
});

test(
  "an edited core whose new CLI links outside the core is not taken for the hooks' script",
  posixOnly("links"),
  async () => {
    await legacyWorkspace(["--copy"]);
    plantEditedOldCore(world);
    world.box.write("elsewhere.mjs", "");
    symlinkSync(
      join(dirname(world.ws), "elsewhere.mjs"),
      join(world.ws, ".agents/core/bin/mca.mjs"),
    );
    const before = snapshotTree(world.ws);
    const result = await world.mca(["upgrade"], { packageRoot: release() });
    assert.equal(result.code, 1, result.out);
    assert.match(result.out, /edited copy and lacks \.agents\/core\/bin\/mca/);
    assert.deepEqual(snapshotTree(world.ws), before);
  },
);

test("the restart notice says so when the edited core forwards nothing", async () => {
  await legacyWorkspace(["--copy"]);
  appendFileSync(join(world.ws, ".agents/core/WORKFLOW.md"), "\nmy edit\n");
  const result = await world.mca(["upgrade"], { packageRoot: release() });
  assert.equal(result.code, 0, result.err + result.out);
  assert.match(
    result.out,
    /restart open agent sessions .* your edited \.agents\/core has no forward/,
  );
  assert.doesNotMatch(result.out, /forwards to mca\.mjs until/);
});

test("an edited copied core that still has the new CLI is kept as a conflict", async () => {
  await world.mca([...quiet, "--copy"]);
  world.box.write("ws/.agents/core/WORKFLOW.md", "my edit\n");
  const result = await world.mca(["upgrade"], { packageRoot: release() });
  assert.equal(result.code, 0, result.err + result.out);
  assert.equal(world.read(".agents/core/WORKFLOW.md"), "my edit\n");
  assert.match(result.out, /Conflict \.agents\/core: edited locally/);
});

test("hooks are not written when the workspace has no CLI for them to call", async () => {
  await world.mca(quiet);
  const before = world.read(".claude/settings.json");
  const kitBefore = world.read(".agents/kit.json");
  rmSync(join(world.ws, ".agents/core"), { recursive: true, force: true });
  const result = await world.mca(["connectors", "on", "chrome-devtools"]);
  assert.notEqual(result.code, 0);
  assert.match(result.err + result.out, /HOOK_TARGET_MISSING/);
  assert.equal(world.read(".claude/settings.json"), before);
  assert.equal(world.read(".agents/kit.json"), kitBefore);
});

test("a recorded agency-* link the user pointed elsewhere is left alone and reported", async () => {
  await legacyWorkspace([]);
  world.box.mkdir("ws/mine");
  const link = join(world.ws, ".agents/skills/agency-plan");
  rmSync(link, { recursive: true });
  symlinkSync(join(world.ws, "mine"), link);
  const result = await world.mca(["upgrade"], { packageRoot: release() });
  assert.match(
    result.out,
    /Skipped \.agents\/skills\/agency-plan: not a kit link or copy; left alone/,
  );
  assert.equal(world.exists(".agents/skills/agency-plan"), true);
  assert.equal(world.exists(".agents/skills/agency-review"), false);
});

for (const [label, flags] of MODES) {
  test(`no workspace file names agency after the upgrade (${label})`, async () => {
    await legacyWorkspace(flags);
    await world.mca(["upgrade"], { packageRoot: release() });
    const kitCode = join(world.ws, ".agents", "core", sep);
    const left = [".agents", ".claude"].flatMap((root) =>
      treeText(join(world.ws, root))
        .filter(([file]) => !file.startsWith(kitCode))
        .filter(([, text]) =>
          /agency/.test(text.replaceAll("manguito-code-agency", "")),
        )
        .map(([file]) => file),
    );
    assert.deepEqual(left, []);
  });
}

test("a user's own agency-named folder is left alone and doctor says so", async () => {
  await legacyWorkspace([]);
  world.box.write("ws/.agents/skills/agency-mine/SKILL.md", "mine\n");
  const packageRoot = release();
  await world.mca(["upgrade"], { packageRoot });
  assert.equal(world.read(".agents/skills/agency-mine/SKILL.md"), "mine\n");
  const doctor = await world.mca(["doctor"], { packageRoot });
  assert.match(
    doctor.out,
    /WARN renamed: .*\.agents\/skills\/agency-mine \(not recorded by the kit and left alone; delete it by hand\)/,
  );
});

test("an edited legacy copy is removed like any other", async () => {
  await legacyWorkspace(["--copy"]);
  world.box.write("ws/.agents/skills/agency-plan/SKILL.md", "my edit\n");
  await world.mca(["upgrade"], { packageRoot: release() });
  assert.equal(world.exists(".agents/skills/agency-plan"), false);
  assert.equal(world.exists(".claude/skills/agency-plan"), false);
});

test("hook groups the user added next to the kit's survive the swap", async () => {
  await legacyWorkspace([]);
  const settings = world.json(".claude/settings.json");
  const mine = { hooks: [{ type: "command", command: "echo mine" }] };
  settings.hooks.PreToolUse.push(mine);
  world.box.write(
    "ws/.claude/settings.json",
    JSON.stringify(settings, null, 2),
  );
  await world.mca(["upgrade"], { packageRoot: release() });
  const next = world.json(".claude/settings.json").hooks.PreToolUse;
  assert.equal(next.length, 2);
  assert.deepEqual(next[1], mine);
  assert.match(JSON.stringify(next[0]), /bin\/mca\.mjs/);
});

test("a workspace with mixed markers is refused for that file and reported", async () => {
  await legacyWorkspace([]);
  const mixed = `${world.read("AGENTS.md")}\n<!-- mca:begin -->\n`;
  world.box.write("ws/AGENTS.md", mixed);
  const result = await world.mca(["upgrade"], { packageRoot: release() });
  assert.match(result.out, /Skipped AGENTS\.md: both mca: and agency: markers/);
  assert.equal(world.read("AGENTS.md"), mixed);
});

test("doctor names each leftover with its fix", async () => {
  await world.mca(quiet);
  plantLegacyNames(world);
  world.box.write(
    "ws/.agents/overlay/rules/mine.md",
    "Run /agency-ship first.\n",
  );
  const doctor = await world.mca(["doctor"]);
  const line = doctor.out.split("\n").find((item) => item.includes("renamed:"));
  assert.match(line, /^WARN/);
  for (const part of [
    ".agents/skills/agency-plan (run mca update)",
    ".claude/skills/agency-plan (run mca update)",
    ".claude/settings.json hook lines (run mca update)",
    ".agents/hooks.json agency-* groups (run mca update)",
    "AGENTS.md agency: markers (run mca update)",
    "CLAUDE.md agency: markers (run mca update)",
    ".agents/overlay/rules/mine.md names an /agency-* command (edit it)",
  ]) {
    assert.ok(line.includes(part), part);
  }
});

function renamedLine(doctor) {
  return doctor.out.split("\n").find((item) => item.includes("renamed:"));
}

test("doctor accepts the forward agency.mjs and flags any other file by that name", async () => {
  await world.mca([...quiet, "--copy"]);
  assert.match(renamedLine(await world.mca(["doctor"])), /^OK/);
  world.box.write("ws/.agents/core/bin/agency.mjs", "old engine cli\n");
  const line = renamedLine(await world.mca(["doctor"]));
  assert.match(line, /^WARN/);
  assert.match(
    line,
    /\.agents\/core\/bin\/agency\.mjs is the old CLI, not the forward/,
  );
});

const OWN_RULE = "Bash(node .agents/core/bin/agency.mjs memory *)";
const EOLS = [
  ["LF", "\n"],
  ["CRLF", "\r\n"],
];

for (const [label, eol] of EOLS) {
  test(`upgrade renames the markers of an edited block and keeps its text (${label})`, async () => {
    await legacyWorkspace([]);
    const edited = world
      .read("AGENTS.md")
      .replace("agency:begin -->\n", "agency:begin -->\nmy own line\n")
      .replaceAll("\n", eol);
    writeFileSync(join(world.ws, "AGENTS.md"), edited);
    const result = await world.mca(["upgrade"]);
    assert.equal(result.code, 0, result.err);
    assert.equal(
      world.read("AGENTS.md"),
      edited
        .replace("agency:begin", "mca:begin")
        .replace("agency:end", "mca:end"),
    );
    assert.equal(world.exists(".agents/.upgrade/AGENTS.md.new"), true);
    const doctor = await world.mca(["doctor"]);
    assert.match(doctor.out, /OK\s+renamed:/);
  });
}

test("a permission rule of the person's own survives upgrade and is named by doctor", async () => {
  await legacyWorkspace([]);
  const settings = world.json(".claude/settings.json");
  settings.permissions = { ...settings.permissions };
  settings.permissions.allow = [
    ...(settings.permissions.allow ?? []),
    OWN_RULE,
  ];
  writeFileSync(
    join(world.ws, ".claude/settings.json"),
    `${JSON.stringify(settings, null, 2)}\n`,
  );
  await world.mca(["upgrade"]);
  const upgraded = world.read(".claude/settings.json");
  assert.equal(
    world.json(".claude/settings.json").permissions.allow.includes(OWN_RULE),
    true,
  );
  const doctor = await world.mca(["doctor"]);
  assert.match(doctor.out, /your own permission rule/);
  assert.equal(world.read(".claude/settings.json"), upgraded);
});
