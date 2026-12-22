import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { sync } from "../../payload/core/lib/compiler/sync.mjs";
import { helpers } from "../../payload/core/lib/hooks/gates/helpers.mjs";
import {
  assertPluginRole,
  droppedHelpers,
  loadRoles,
} from "../../payload/core/lib/compiler/roles.mjs";
import {
  fixtureCore,
  makeWorkspace,
  put,
  read,
} from "../helpers/compiler-fixture.mjs";
import { root } from "../helpers/genericity-patterns.mjs";
import { makeTempDir } from "../helpers/temp-dir.mjs";

const CLAUDE_PARENT = ".claude/agents/planner.md";
const AGY_PARENT = ".agents/agents/planner/agent.md";
const HOOKS = ".agents/hooks.json";

function roleText(name, extra = {}) {
  const data = {
    name,
    description: `${name} work.`,
    tier: "fast",
    effort: "low",
    access: "read-only",
    tools: "[read]",
    ...extra,
  };
  const lines = Object.entries(data).map(([key, value]) => `${key}: ${value}`);
  return `---\n${lines.join("\n")}\n---\n\nBody of ${name}.\n`;
}

function makeCore(roles = {}) {
  const base = makeTempDir("mca-core-");
  const core = join(base, "core");
  cpSync(fixtureCore, core, { recursive: true });
  for (const [name, extra] of Object.entries(roles)) {
    put(core, `roles/${name}.md`, roleText(name, extra));
  }
  return core;
}

const helper = (...parents) => ({ helperOf: `[${parents.join(", ")}]` });
const overlayRole = (name, extra) => ({
  [`.agents/overlay/roles/${name}.md`]: roleText(name, extra),
});

function load({ core = {}, files = {} }) {
  return loadRoles(makeCore(core), makeWorkspace({ files }));
}

function compile({ core = {}, files = {} }) {
  const coreDir = makeCore(core);
  const workspace = makeWorkspace({ files });
  const run = () => sync({ workspace, coreDir });
  return { workspace, coreDir, run, result: run() };
}

const five = ["a1", "a2", "a3", "a4", "a5"];
const helpersOfPlanner = (names) =>
  Object.fromEntries(names.map((name) => [name, helper("planner")]));

const refusals = [
  [
    "a helper that writes",
    { core: { seeker: { ...helper("planner"), access: "write" } } },
    /seeker\.md: a helper \(helperOf\) must be access: read-only/,
  ],
  ...["write", "edit"].map((tool) => [
    `a helper with the ${tool} tool`,
    { core: { seeker: { ...helper("planner"), tools: `[read, ${tool}]` } } },
    /seeker\.md: a helper \(helperOf\) may not list the write or edit tool/,
  ]),
  [
    "an overlay helper with a write tool",
    {
      core: { "feature-engineer": { access: "write" } },
      files: overlayRole("seeker", {
        ...helper("feature-engineer"),
        tools: "[read, write]",
      }),
    },
    /overlay role seeker\.md: .* may not list the write or edit tool/,
  ],
  [
    "an overlay that replaces a core helper and adds edit",
    {
      core: {
        "ui-design-specialist": { access: "write" },
        copywriter: helper("ui-design-specialist"),
      },
      files: overlayRole("copywriter", {
        ...helper("ui-design-specialist"),
        tools: "[read, edit]",
      }),
    },
    /overlay role copywriter\.md: .* may not list the write or edit tool/,
  ],
  [
    "a helper with the agents tool",
    { core: { seeker: { ...helper("planner"), tools: "[read, agents]" } } },
    /may not list the agents tool/,
  ],
  [
    "a helper of a helper",
    { core: { seeker: helper("planner"), digger: helper("seeker") } },
    /helperOf names seeker, which is a helper itself/,
  ],
  [
    "a role that helps itself",
    { core: { seeker: helper("seeker") } },
    /helperOf names seeker, which is a helper itself/,
  ],
  [
    "a fifth helper",
    { core: helpersOfPlanner(five) },
    /role planner: at most 4 helpers, got 5 \(a1, a2, a3, a4, a5\)/,
  ],
  [
    "an overlay helper of the planner",
    { files: overlayRole("seeker", helper("planner")) },
    /overlay role seeker\.md: an overlay role may be a helper of ui-design-specialist, feature-engineer, doc-writer, report-writer only, not planner/,
  ],
  [
    "an overlay helper of an uninstalled non-builder",
    { files: overlayRole("seeker", helper("code-reviewer")) },
    /may be a helper of .* only, not code-reviewer/,
  ],
  [
    "a parent named like a hook event",
    { core: { seeker: helper("stop") } },
    /helperOf may not name stop/,
  ],
  [
    "helperOf that is not a list",
    { core: { seeker: { helperOf: "planner" } } },
    /helperOf must be a list of role names/,
  ],
  [
    "a parent name with a path",
    { core: { seeker: { helperOf: '["../planner"]' } } },
    /helperOf entry "\.\.\/planner" is not a role name/,
  ],
  [
    "a parent listed twice",
    { core: { seeker: helper("planner", "planner") } },
    /helperOf lists planner twice/,
  ],
  [
    "a helper description with a line break",
    {
      core: {
        seeker: { ...helper("planner"), description: '"one\\n## two"' },
      },
    },
    /needs a description of one line of text/,
  ],
  [
    "a fifth skill",
    { core: { seeker: { skills: "[a, b, c, d, e]" } } },
    /skills may list at most 4, got 5/,
  ],
  [
    "a skill name that leaves the skills folder",
    { core: { seeker: { skills: '["../../secret"]' } } },
    /skills entry "\.\.\/\.\.\/secret" is not a skill name/,
  ],
  [
    "a skill name that adds a frontmatter line",
    { core: { seeker: { skills: '["a\\ntools: Bash"]' } } },
    /is not a skill name/,
  ],
  [
    "skills that is not a list",
    { core: { seeker: { skills: "mca-a" } } },
    /skills must be a list of skill names/,
  ],
];

for (const [name, setup, pattern] of refusals) {
  test(`role keys refused: ${name}`, () => {
    assert.throws(() => load(setup), pattern);
  });
}

const accepted = [
  [
    "an unknown parent is dropped",
    { core: { seeker: helper("nobody") } },
    "{}",
  ],
  [
    "an uninstalled builder parent is dropped for an overlay role",
    { files: overlayRole("seeker", helper("doc-writer")) },
    "{}",
  ],
  [
    "an overlay helper of an installed builder",
    {
      core: { "feature-engineer": { access: "write" } },
      files: overlayRole("seeker", helper("feature-engineer")),
    },
    '{"feature-engineer":["seeker"]}',
  ],
  [
    "four helpers",
    { core: helpersOfPlanner(five.slice(1)) },
    '{"planner":["a2","a3","a4","a5"]}',
  ],
];

for (const [name, setup, expected] of accepted) {
  test(`role keys accepted: ${name}`, () => {
    const { workspace } = compile(setup);
    const map = existsSync(join(workspace, HOOKS))
      ? JSON.parse(read(workspace, HOOKS)).helpers
      : {};
    assert.equal(JSON.stringify(map), expected);
  });
}

const block = [
  "Helpers you may start: digger — digger work.",
  "Helpers you may start: seeker — seeker work.",
  "Helper rules: ",
].join("\n");

test("a parent gets the agent tools and the helper block on both harnesses", () => {
  const { workspace } = compile({
    core: { seeker: helper("planner"), digger: helper("planner") },
  });
  const claude = read(workspace, CLAUDE_PARENT);
  const antigravity = read(workspace, AGY_PARENT);
  assert.match(claude, /^tools: .*\bAgent\b/m);
  for (const tool of ["invoke_subagent", "send_message", "manage_task"]) {
    assert.match(antigravity, new RegExp(`^tools: \\[.*${tool}`, "m"));
  }
  for (const text of [claude, antigravity]) {
    assert.ok(text.includes(`\n\n${block}`), text);
    assert.ok(text.includes("never pass model or effort"));
  }
  const seeker = read(workspace, ".claude/agents/seeker.md");
  assert.doesNotMatch(seeker, /Helpers you may start|\bAgent,|, Agent$/m);
});

test("a parent that already has the agents tool lists it once", () => {
  const { workspace } = compile({
    core: {
      lead: { access: "write", tools: "[read, agents]" },
      seeker: helper("lead"),
    },
  });
  const tools = /^tools: (.*)$/m.exec(
    read(workspace, ".claude/agents/lead.md"),
  );
  assert.equal(tools[1].split(", ").filter((t) => t === "Agent").length, 1);
});

const skillFile = (front) => `---\nname: s\n${front}---\n\nText.\n`;
const installed = (name, front = "description: d\n") => ({
  [`.agents/skills/${name}/SKILL.md`]: skillFile(front),
});

const preloadCases = [
  ["installed", installed("one"), true],
  [
    "with frontmatter the kit parser rejects",
    installed("one", "description: >\n  long\nmetadata:\n  a: b\n"),
    true,
  ],
  [
    "invocation explicitly allowed",
    installed("one", "disable-model-invocation: false # ok\n"),
    true,
  ],
  ["without frontmatter", { ".agents/skills/one/SKILL.md": "Text.\n" }, true],
  ["missing", {}, false],
  [
    "model invocation off",
    installed("one", "disable-model-invocation: true\n"),
    false,
  ],
  [
    "model invocation off, quoted",
    installed("one", '"disable-model-invocation": "True"\n'),
    false,
  ],
  [
    "frontmatter never closed",
    { ".agents/skills/one/SKILL.md": "---\nname: s\n" },
    false,
  ],
];

const unreadable = [
  ["a second key", "false\ndisable-model-invocation: true"],
  ["an escaped key", 'false\n"disable\\u002dmodel-invocation": true'],
]
  .map(([name, rest]) => [name, `disable-model-invocation: ${rest}\n`])
  .concat([
    ["an indented key", "  disable-model-invocation: true\n"],
    ["a flow mapping", "{disable-model-invocation: true}\n"],
  ])
  .map(([name, front]) => [
    `model invocation hidden by ${name}`,
    installed("one", front),
    false,
  ]);
const crOnly = "---\rname: s\rdisable-model-invocation: true\r---\r";
preloadCases.push(
  ...unreadable,
  [
    "model invocation hidden by CR line endings",
    { ".agents/skills/one/SKILL.md": crOnly },
    false,
  ],
  [
    "a first fence with a trailing space",
    { ".agents/skills/one/SKILL.md": "--- \ndisable-model-invocation: true\n" },
    false,
  ],
);

const reader = { core: { seeker: { skills: "[one]" } } };
const seekerOf = (workspace, coreDir) =>
  loadRoles(coreDir, workspace).find((role) => role.name === "seeker");

for (const [name, files, preloaded] of preloadCases) {
  test(`skill preload: ${name}`, () => {
    const { workspace } = compile({ ...reader, files });
    const claude = read(workspace, ".claude/agents/seeker.md");
    assert.equal(claude.includes("\nskills: [one]\n"), preloaded);
    assert.equal(claude.includes("\nskills:"), preloaded);
    assert.ok(
      read(workspace, ".agents/agents/seeker/agent.md").includes(
        "\n\nRead these skills first, when present: .agents/skills/one/SKILL.md\n\n",
      ),
    );
  });
}

function linked(target, at = ".agents/skills/one", engine = false) {
  const coreDir = makeCore(reader.core);
  const workspace = makeWorkspace();
  const outside = makeTempDir("mca-outside-");
  put(outside, "SKILL.md", skillFile("description: d\n"));
  put(outside, "current/payload/skills/one/SKILL.md", skillFile(""));
  put(workspace, ".agents/skills/keep", "");
  if (at !== ".agents/skills/one") put(workspace, ".agents/skills/one/x", "");
  if (engine) put(coreDir, "../skills/one/SKILL.md", skillFile(""));
  const home = engine ? join(coreDir, "..", "skills", "one") : null;
  symlinkSync(home ?? join(outside, target), join(workspace, at));
  return { workspace, coreDir };
}

const linkCases = [
  ["a folder link out of the skills folder", "", undefined, false],
  ["a SKILL.md link", "SKILL.md", ".agents/skills/one/SKILL.md", false],
  [
    "a kit link whose skill the kit does not ship",
    "current/payload/skills/one",
    undefined,
    false,
  ],
  [
    "a look-alike of the kit's path",
    "current/payload/skills/one",
    undefined,
    false,
    true,
  ],
  ["a link to the kit's own skill", "", undefined, true, true, true],
];

for (const [name, target, at, loaded, shipped, engine] of linkCases) {
  test(`skill preload: ${name}`, () => {
    const { workspace, coreDir } = linked(target, at, engine);
    if (shipped) {
      put(coreDir, "../skills/one/SKILL.md", skillFile("description: d\n"));
    }
    assert.deepEqual(
      seekerOf(workspace, coreDir).preload,
      loaded ? ["one"] : [],
    );
  });
}

const userHooks = { mine: { Stop: [{ type: "command", command: "true" }] } };
const json = (value) => `${JSON.stringify(value, null, 2)}\n`;
const withSeeker = { core: { seeker: helper("planner") } };
const map = { planner: ["seeker"] };

test("sync writes the helpers map and keeps other hooks, then drops it", () => {
  const { workspace, coreDir, run, result } = compile({
    ...withSeeker,
    files: { [HOOKS]: json(userHooks) },
  });
  assert.ok(result.written.includes(HOOKS));
  assert.equal(read(workspace, HOOKS), json({ ...userHooks, helpers: map }));
  assert.ok(run().unchanged.includes(HOOKS));
  rmSync(join(coreDir, "roles", "seeker.md"));
  run();
  assert.equal(read(workspace, HOOKS), json(userHooks));
});

test("sync creates hooks.json for a first helper", () => {
  const { workspace } = compile(withSeeker);
  assert.equal(read(workspace, HOOKS), json({ helpers: map }));
});

const untouched = [
  ["no file", {}],
  ["a user file", { [HOOKS]: '{"mine":{}}' }],
  ["a file with comments", { [HOOKS]: "// mine\n{}\n" }],
  ["a user hook named helpers", { [HOOKS]: '{"helpers":{"enabled":false}}' }],
];

for (const [name, files] of untouched) {
  test(`without helpers sync leaves hooks.json alone: ${name}`, () => {
    const { workspace, result } = compile({ files });
    assert.equal(existsSync(join(workspace, HOOKS)), HOOKS in files);
    if (HOOKS in files) assert.equal(read(workspace, HOOKS), files[HOOKS]);
    const listed = [...result.written, ...result.unchanged];
    assert.equal(listed.includes(HOOKS), false);
    assert.deepEqual(result.skipped, []);
  });
}

const refusedFiles = [
  ["comments", "// mine\n{}\n", /not plain JSON/],
  [
    "a user hook named helpers",
    '{"helpers":{"enabled":false}}',
    /hook of its own/,
  ],
];

for (const [name, text, reason] of refusedFiles) {
  test(`with helpers sync refuses hooks.json: ${name}`, () => {
    const { workspace, result } = compile({
      ...withSeeker,
      files: { [HOOKS]: text },
    });
    const [skipped] = result.skipped;
    assert.equal(skipped.path, HOOKS);
    assert.equal(skipped.refused, true);
    assert.match(skipped.reason, reason);
    assert.equal(read(workspace, HOOKS), text);
  });
}

test("sync never writes the helpers map through a link", () => {
  const outside = makeTempDir("mca-outside-");
  put(outside, "hooks.json", "{}");
  const coreDir = makeCore(withSeeker.core);
  const workspace = makeWorkspace();
  symlinkSync(join(outside, "hooks.json"), join(workspace, HOOKS));
  const { skipped } = sync({ workspace, coreDir });
  assert.match(skipped[0].reason, /symbolic link/);
  assert.equal(read(outside, "hooks.json"), "{}");
});

test("a plugin role cannot want a helper that writes", () => {
  const files = overlayRole("researcher", { tools: "[read, write]" });
  const wanting = {
    name: "scout",
    source: "plugin",
    plugin: "demo",
    wants: ["researcher"],
    data: { tools: ["read"], access: "read-only", alwaysOn: false },
    body: "Scout.",
  };
  const roles = loadRoles(makeCore(), makeWorkspace({ files }), [wanting]);
  assert.equal(roles.find((role) => role.name === "scout").helpers, undefined);
  assert.deepEqual(droppedHelpers(roles), [
    { role: "scout", plugin: "demo", helper: "researcher" },
  ]);
});

const hidden = [
  ["a zero width space", "one\u200Btwo"],
  ["a tag character", "one\u{E0041}two"],
  ["a very long line", "a".repeat(301)],
  ["a variation selector", "one\uFE0Ftwo"],
  ["a supplementary selector", "one\u{E0100}two"],
  ["a braille blank", "one\u2800two"],
  ["a Mongolian selector", "one\u180Btwo"],
];

for (const [name, text] of hidden) {
  test(`X6S-9: a helper description with ${name} is refused`, () => {
    const core = { seeker: { ...helper("planner"), description: text } };
    assert.throws(
      () => load({ core }),
      /needs a description of one line of text/,
    );
  });
}

const remaps = [
  ["read gains Write", { claude: { read: ["Read", "Write"] } }, "Write"],
  ["web becomes Edit", { claude: { web: ["Edit"] } }, "Edit"],
  ["read gains Agent", { claude: { read: ["Read", "Agent"] } }, "Agent"],
  [
    "a renamed write tool",
    { claude: { write: ["Put"], read: ["Read", "Put"] } },
    "Put",
  ],
  [
    "Antigravity read gains a writer",
    { antigravity: { read: ["read_file", "write_file"] } },
    "write_file",
  ],
];

const smuggled = ["MultiEdit", "Task", "mcp__db__drop", "Write ", "Edit(*)"];
remaps.push(
  ...smuggled.map((tool) => [
    `read gains ${JSON.stringify(tool)}`,
    { claude: { read: ["Read", tool] } },
    tool,
  ]),
);

for (const [name, tools, tool] of remaps) {
  test(`X7S-4: a helper is refused when kit.json ${name}`, () => {
    const coreDir = makeCore({
      seeker: { ...helper("planner"), tools: "[read, web]" },
    });
    const workspace = makeWorkspace({ kit: { tools } });
    assert.throws(
      () => sync({ workspace, coreDir }),
      (error) =>
        error.message.startsWith(
          `role seeker: a helper may not get the ${tool} tool`,
        ),
    );
  });
}

test("X7R-3: the read, search, shell and web tools still make a helper", () => {
  const coreDir = makeCore({
    seeker: { ...helper("planner"), tools: "[read, search, shell, web]" },
  });
  const workspace = makeWorkspace();
  sync({ workspace, coreDir });
  assert.match(
    read(workspace, ".claude/agents/seeker.md"),
    /^tools: Read, Grep, Glob, Bash, PowerShell, WebFetch, WebSearch$/m,
  );
});

test("a plugin role may not declare helperOf", () => {
  assert.throws(() => assertPluginRole("demo", "seeker", { helperOf: [] }), {
    message: "demo: role seeker may not declare helperOf",
  });
  assertPluginRole("demo", "seeker", { skills: ["one"] });
});

test("the shipped designer preloads the accessibility skill on both harnesses", () => {
  const skill = ".agents/skills/mca-accessibility/SKILL.md";
  const workspace = makeWorkspace();
  mkdirSync(join(workspace, ".agents", "skills"), { recursive: true });
  symlinkSync(
    join(root, "payload", "skills", "mca-accessibility"),
    join(workspace, ".agents", "skills", "mca-accessibility"),
  );
  sync({ workspace, coreDir: join(root, "payload", "core") });
  assert.match(
    read(workspace, ".claude/agents/ui-design-specialist.md"),
    /^skills:.*mca-accessibility/m,
  );
  assert.ok(
    read(workspace, ".agents/agents/ui-design-specialist/agent.md").includes(
      `Read these skills first, when present: ${skill}`,
    ),
  );
});

const shippedParents = [
  ["planner", ["explorer", "researcher"], /## Lookups[^]*`Lookups needed`/],
  ["ui-design-specialist", ["copywriter"], /## Before you design/],
];
const harnessFiles = [
  [
    "Claude Code",
    (role) => `.claude/agents/${role}.md`,
    /^tools: .*\bAgent\b/m,
  ],
  [
    "Antigravity",
    (role) => `.agents/agents/${role}/agent.md`,
    /^tools: \[.*invoke_subagent/m,
  ],
];

function shippedWorkspace() {
  const workspace = makeWorkspace();
  sync({ workspace, coreDir: join(root, "payload", "core") });
  return workspace;
}

for (const [parent, names, body] of shippedParents) {
  for (const [harness, path, tools] of harnessFiles) {
    test(`the shipped ${parent} names its helpers on ${harness}`, () => {
      const workspace = shippedWorkspace();
      const text = read(workspace, path(parent));
      assert.match(text, tools);
      for (const name of names) {
        assert.ok(text.includes(`Helpers you may start: ${name} — `), name);
      }
      assert.match(text, body);
      assert.deepEqual(
        JSON.parse(read(workspace, HOOKS)).helpers[parent],
        names,
      );
    });
  }
}

test("the shipped helpers map lists only those parents", () => {
  const map = JSON.parse(read(shippedWorkspace(), HOOKS)).helpers;
  assert.deepEqual(
    Object.keys(map),
    shippedParents.map(([parent]) => parent),
  );
});

const designerCalls = [
  ["copywriter", null],
  ["feature-engineer", "block"],
];

for (const [helperType, action] of designerCalls) {
  test(`the gate on a designer starting ${helperType}: ${action ?? "allow"}`, () => {
    const verdict = helpers.run(
      {
        tool: "agents",
        fromSubagent: true,
        agentType: "ui-design-specialist",
        helperType,
      },
      { workspace: shippedWorkspace() },
    );
    assert.equal(verdict?.action ?? null, action);
  });
}
