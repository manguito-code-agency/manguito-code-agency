import { test } from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { join } from "node:path";
import { sync } from "../../payload/core/lib/compiler/sync.mjs";
import {
  parsePathRule,
  ruleState,
} from "../../payload/core/lib/compiler/path-rules.mjs";
import { loadKit } from "../../payload/core/lib/compiler/kit.mjs";
import { checkPathRules } from "../../payload/core/lib/doctor/files.mjs";
import { readFolderInputs } from "../../src/installer/surface.mjs";
import {
  fixtureCore,
  goldenDir,
  makeWorkspace,
  put,
  read,
} from "../helpers/compiler-fixture.mjs";
import { makeWorld } from "../helpers/mca-fixture.mjs";
import { posixOnly } from "../helpers/platform.mjs";

const DIR = ".agents/overlay/path-rules";
const CLAUDE = ".claude/rules/mca-overlay-api.md";
const AGY = ".agents/rules/mca-overlay-api.md";
const AGY_DEMAND = ".agents/rules/mca-overlay-release.md";

const rule = (frontmatter, body = "Validate every input.") =>
  `---\n${frontmatter}\n---\n\n${body}\n`;

const API = rule(
  'paths:\n  - "api/src/**/*.{ts,tsx}"\n  - "api/tests/**"\ndescription: API code',
  "# API\n\nValidate every input.",
);
const RELEASE = rule("description: When writing release notes", "Be brief.");
const SOURCES = { [`${DIR}/api.md`]: API, [`${DIR}/release.md`]: RELEASE };

const run = (workspace, options) =>
  sync({ workspace, coreDir: fixtureCore, ...options });

function compiled(files = SOURCES, kit) {
  const workspace = makeWorkspace({ kit, files });
  run(workspace);
  return workspace;
}

const exists = (workspace, path) => existsSync(join(workspace, path));
const remove = (workspace, path) => rmSync(join(workspace, path));

for (const path of [CLAUDE, AGY, AGY_DEMAND]) {
  test(`golden: ${path}`, () => {
    assert.equal(
      read(compiled(), path),
      readFileSync(join(goldenDir, path), "utf8"),
    );
  });
}

test("a rule without paths is not made always-on for Claude Code", () => {
  assert.equal(
    exists(compiled(), ".claude/rules/mca-overlay-release.md"),
    false,
  );
});

test("no path rules means no rule folders", () => {
  const workspace = compiled({});
  assert.equal(exists(workspace, ".claude/rules"), false);
  assert.equal(exists(workspace, ".agents/rules"), false);
});

test("a second sync writes and removes nothing", () => {
  const second = run(compiled());
  assert.deepEqual([second.written, second.removed], [[], []]);
});

test("a changed source rewrites and a removed source removes", () => {
  const workspace = compiled();
  put(workspace, `${DIR}/api.md`, rule('paths: ["web/**"]'));
  assert.deepEqual(run(workspace).written.sort(), [AGY, CLAUDE]);
  remove(workspace, `${DIR}/api.md`);
  assert.deepEqual(run(workspace).removed.sort(), [AGY, CLAUDE]);
  assert.equal(exists(workspace, AGY_DEMAND), true);
});

test("a disabled harness loses its path rules", () => {
  const workspace = compiled();
  const kit = loadKit(workspace);
  kit.harnesses.antigravity.enabled = false;
  put(workspace, ".agents/kit.json", JSON.stringify(kit));
  assert.deepEqual(run(workspace).removed.sort(), [AGY, AGY_DEMAND]);
});

const protectedCases = [
  ["a file the user wrote", () => "mine\n"],
  ["a generated file the user edited", (text) => `${text}mine\n`],
];

for (const [label, change] of protectedCases) {
  test(`sync never overwrites or removes ${label}`, () => {
    const workspace = compiled();
    const mine = change(read(workspace, CLAUDE));
    put(workspace, CLAUDE, mine);
    const [skipped] = run(workspace).skipped;
    assert.deepEqual([skipped.path, skipped.refused], [CLAUDE, false]);
    assert.match(skipped.reason, /generated-by/);
    remove(workspace, `${DIR}/api.md`);
    assert.deepEqual(run(workspace).removed, [AGY]);
    assert.equal(read(workspace, CLAUDE), mine);
  });
}

test("a CRLF copy of a generated file still counts as untouched", () => {
  const text = read(compiled(), CLAUDE).replaceAll("\n", "\r\n");
  assert.equal(ruleState(text), "kit");
});

const braceCases = [
  ["a/*.{js,ts}", ["a/*.js", "a/*.ts"]],
  ["{a,b}/{c,d}", ["a/c", "a/d", "b/c", "b/d"]],
  ["x{,.min}.js", ["x.js", "x.min.js"]],
  ["plain/**", ["plain/**"]],
];

for (const [pattern, globs] of braceCases) {
  test(`Antigravity globs for ${pattern}`, () => {
    const parsed = parsePathRule({
      source: "demo",
      name: "r",
      text: rule(`paths: ${JSON.stringify(pattern)}`),
    });
    assert.deepEqual(parsed.globs, globs);
    assert.deepEqual(parsed.patterns, [pattern]);
  });
}

const paths = (value) => rule(`paths: [${JSON.stringify(value)}]`);

const invalid = [
  ["no frontmatter", "text\n", /missing frontmatter/],
  ["an unknown key", rule('globs: "a"\ndescription: d'), /unknown key globs/],
  ["a forged marker", rule("description: d\ngenerated-by: x"), /unknown key/],
  ["no paths or description", "---\n---\nbody\n", /needs paths/],
  ["an empty list", rule("paths: []"), /paths is empty/],
  ["an empty body", rule("description: d", ""), /no rule text/],
  ["a number", rule("paths: 3"), /not a string/],
  ["an empty pattern", paths(""), /is empty/],
  ["a parent segment", paths("../x"), /leaves the workspace/],
  ["a parent in braces", paths("{a,..}/x"), /leaves the workspace/],
  ["an absolute path", paths("/etc/*"), /relative/],
  ["a root in braces", paths("{/etc,a}/x"), /relative/],
  ["a home path", paths("~/x"), /relative/],
  ["a drive letter", paths("C:/x"), /relative/],
  ["a backslash", paths("a\\b"), /backslash/],
  ["a bare comma", paths("a,b"), /comma/],
  ["one-option braces", paths("a{b}"), /without a comma/],
  ["an open brace", paths("a{b,c"), /unbalanced/],
  ["a brace bomb", paths("{a,b}".repeat(8)), /over 64 globs/],
  ["a long pattern", paths("a".repeat(257)), /over 256/],
  ["a newline in a pattern", paths("a\nb"), /control character/],
  ["a newline in a description", rule('description: "a\\nb"'), /one line/],
  ["a list description", rule("description: [a]"), /one line/],
  ["a bidi mark", rule("description: d", "a\u202eb"), /control character/],
  ["an escape byte", rule("description: d", "a\u001bb"), /control character/],
  ["bad YAML", rule("description: d\n  nested: 1"), /frontmatter line/],
];

for (const [label, text, message] of invalid) {
  test(`a path rule with ${label} is refused`, () => {
    const workspace = makeWorkspace({ files: { [`${DIR}/bad.md`]: text } });
    assert.throws(() => run(workspace), message);
    assert.throws(() => run(workspace), /path-rules\/bad\.md/);
  });
}

const badNames = ["Bad", "a b", "a--b", "-a", "a".repeat(65), "../a"];

for (const name of badNames) {
  test(`the rule name or source ${name.slice(0, 12)} is refused`, () => {
    const text = rule("description: d");
    assert.throws(() => parsePathRule({ source: "demo", name, text }), /name/);
    assert.throws(
      () => parsePathRule({ source: name, name: "r", text }),
      /source/,
    );
  });
}

test("a rule too large for Antigravity is refused", () => {
  const files = {
    [`${DIR}/big.md`]: rule("description: d", "a".repeat(24000)),
  };
  assert.throws(() => run(makeWorkspace({ files })), /over 24000 bytes/);
});

const linkCases = [
  ["the Claude rules folder", ".claude/rules", "dir"],
  ["the Antigravity rules folder", ".agents/rules", "dir"],
  ["a compiled rule file", CLAUDE, "file"],
];

for (const [label, path, type] of linkCases) {
  test(`a link at ${label} is refused`, posixOnly("symlinks"), () => {
    const workspace = makeWorkspace({ files: SOURCES });
    put(workspace, "elsewhere/keep.md", "keep\n");
    mkdirSync(join(workspace, path, ".."), { recursive: true });
    const target = type === "dir" ? "elsewhere" : "elsewhere/keep.md";
    symlinkSync(join(workspace, target), join(workspace, path), type);
    const result = run(workspace);
    assert.ok(result.skipped.some((item) => item.refused));
    assert.equal(read(workspace, "elsewhere/keep.md"), "keep\n");
    assert.equal(exists(workspace, "elsewhere/mca-overlay-api.md"), false);
  });
}

test("a linked source is refused", posixOnly("symlinks"), () => {
  const workspace = makeWorkspace({ files: { "x.md": API } });
  mkdirSync(join(workspace, DIR), { recursive: true });
  symlinkSync(join(workspace, "x.md"), join(workspace, DIR, "api.md"));
  assert.throws(() => run(workspace), { code: "LINK_IN_PATH" });
});

const PLUGIN = [
  { source: "code-intel", name: "explorer", text: rule('paths: ["**/*.ts"]') },
];
const PLUGIN_FILE = ".claude/rules/mca-code-intel-explorer.md";

test("plugin rules compile, survive a plain sync and leave with the plugin", () => {
  const workspace = makeWorkspace();
  run(workspace, { pluginRules: PLUGIN });
  assert.equal(exists(workspace, PLUGIN_FILE), true);
  assert.deepEqual(run(workspace).removed, []);
  assert.deepEqual(run(workspace, { pluginRules: [] }).removed.sort(), [
    ".agents/rules/mca-code-intel-explorer.md",
    PLUGIN_FILE,
  ]);
});

const badPluginSets = [
  [
    "reuses the overlay source",
    [{ ...PLUGIN[0], source: "overlay" }],
    /reserved/,
  ],
  ["collides on a file name", [PLUGIN[0], PLUGIN[0]], /two path rules/],
];

for (const [label, pluginRules, message] of badPluginSets) {
  test(`a plugin that ${label} is refused`, () => {
    assert.throws(() => run(makeWorkspace(), { pluginRules }), message);
  });
}

function doctor(workspace) {
  const lines = [];
  checkPathRules((id, status, message) => lines.push({ id, status, message }), {
    ws: workspace,
    kit: loadKit(workspace),
  });
  return lines[0];
}

const doctorCases = [
  ["in place", () => {}, "ok", /2 path rules in place.*release/],
  ["missing", (ws) => remove(ws, CLAUDE), "warn", /missing/],
  [
    "out of date",
    (ws) => put(ws, `${DIR}/api.md`, rule('paths: ["web/**"]')),
    "warn",
    /out of date/,
  ],
  [
    "edited",
    (ws) => put(ws, CLAUDE, `${read(ws, CLAUDE)}mine\n`),
    "warn",
    /edited by hand/,
  ],
  ["left over", (ws) => remove(ws, `${DIR}/api.md`), "warn", /source is gone/],
  ["broken", (ws) => put(ws, `${DIR}/api.md`, "x\n"), "fail", /frontmatter/],
];

for (const [label, change, status, message] of doctorCases) {
  test(`doctor path-rules: ${label}`, () => {
    const workspace = compiled();
    change(workspace);
    const line = doctor(workspace);
    assert.deepEqual([line.id, line.status], ["path-rules", status]);
    assert.match(line.message, message);
  });
}

async function installed() {
  const world = makeWorld();
  for (const [path, text] of Object.entries(SOURCES)) {
    world.box.write(`ws/${path}`, text);
  }
  const init = await world.mca([
    "init",
    "--yes",
    "--no-third-party",
    "--trust-kit-json",
  ]);
  assert.equal(init.code, 0, init.out + init.err);
  return world;
}

test("init records path rules, seals sources and uninstall removes them", async () => {
  const world = await installed();
  for (const path of [CLAUDE, AGY, AGY_DEMAND]) {
    assert.equal(world.entry(path)?.mode, "created", path);
  }
  assert.ok(Object.hasOwn(readFolderInputs(world.ws), `${DIR}/api.md`));
  const result = await world.mca(["uninstall", "--yes"]);
  assert.equal(result.code, 0, result.out + result.err);
  for (const path of [CLAUDE, AGY, AGY_DEMAND]) {
    assert.equal(world.exists(path), false, path);
  }
  assert.equal(world.read(`${DIR}/api.md`), API);
  world.cleanup();
});

test("uninstall keeps edited and user files and takes unrecorded kit rules", async () => {
  const world = await installed();
  const edited = `${world.read(CLAUDE)}mine\n`;
  world.box.write(`ws/${CLAUDE}`, edited);
  world.box.write("ws/.claude/rules/mine.md", "mine\n");
  world.box.write("ws/.claude/rules/mca-mine.md", "mine\n");
  run(world.ws, { coreDir: undefined, pluginRules: PLUGIN });
  await world.mca(["uninstall", "--yes"]);
  assert.equal(world.read(CLAUDE), edited);
  assert.equal(world.read(".claude/rules/mine.md"), "mine\n");
  assert.equal(world.read(".claude/rules/mca-mine.md"), "mine\n");
  assert.equal(world.exists(PLUGIN_FILE), false);
  world.cleanup();
});
