import { test } from "node:test";
import assert from "node:assert/strict";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
} from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { sync } from "../../payload/core/lib/compiler/sync.mjs";
import { makeTempDir } from "../helpers/temp-dir.mjs";
import {
  mcaBin,
  fixtureCore,
  goldenDir,
  makeWorkspace,
  put,
  read,
  realCore,
} from "../helpers/compiler-fixture.mjs";

function snapshot(dir, prefix = "") {
  const entries = {};
  for (const name of readdirSync(join(dir, prefix)).sort()) {
    const rel = prefix === "" ? name : `${prefix}/${name}`;
    if (statSync(join(dir, rel)).isDirectory()) {
      Object.assign(entries, snapshot(dir, rel));
    } else {
      entries[rel] = readFileSync(join(dir, rel), "utf8");
    }
  }
  return entries;
}

function run(workspace, options = {}) {
  return sync({ workspace, coreDir: fixtureCore, ...options });
}

const goldenPaths = [
  "AGENTS.md",
  "CLAUDE.md",
  ".claude/agents/planner.md",
  ".claude/agents/explorer.md",
  ".claude/agents/builder.md",
  ".agents/agents/planner/agent.md",
  ".agents/agents/explorer/agent.md",
  ".agents/agents/builder/agent.md",
];

for (const path of goldenPaths) {
  test(`golden: ${path}`, () => {
    const workspace = makeWorkspace();
    run(workspace);
    assert.equal(
      read(workspace, path),
      readFileSync(join(goldenDir, path), "utf8"),
    );
  });
}

test("golden set lists exactly the generated files", () => {
  const workspace = makeWorkspace();
  const result = run(workspace);
  assert.deepEqual([...result.written].sort(), [...goldenPaths].sort());
});

test("a second sync is byte-identical and writes nothing", () => {
  const workspace = makeWorkspace({
    files: {
      "AGENTS.md": "# Mine\n\nkeep\n",
      "CLAUDE.md": "notes",
      ".agents/overlay/rules/team.md": "## Team rule\n\n- one\n",
    },
  });
  run(workspace);
  const first = snapshot(workspace);
  const second = run(workspace);
  assert.deepEqual(snapshot(workspace), first);
  assert.deepEqual(second.written, []);
  assert.equal(second.unchanged.length, goldenPaths.length);
});

test("block text carries no date or time", () => {
  const workspace = makeWorkspace();
  run(workspace);
  assert.doesNotMatch(
    read(workspace, "AGENTS.md"),
    /\d{4}-\d{2}-\d{2}|\d\d:\d\d/,
  );
});

const budgetCases = [
  [
    "over budget",
    { budget: { alwaysOnBytes: 100, hardCeilingBytes: 20000 } },
    "",
    /over the budget of 100/,
  ],
  [
    "above the hard ceiling even when the budget allows it",
    { budget: { alwaysOnBytes: 90000, hardCeilingBytes: 200 } },
    "",
    /above the hard ceiling of 200/,
  ],
  [
    "real ceiling with a large overlay rule",
    {},
    `## Big\n\n${"word ".repeat(5000)}\n`,
    /above the hard ceiling of 20000/,
  ],
];

for (const [name, kit, overlay, pattern] of budgetCases) {
  test(`budget: ${name}`, () => {
    const workspace = makeWorkspace({
      kit,
      files: overlay ? { ".agents/overlay/rules/big.md": overlay } : {},
    });
    assert.throws(() => run(workspace), pattern);
    assert.equal(existsSync(join(workspace, "AGENTS.md")), false);
    assert.equal(existsSync(join(workspace, ".claude")), false);
  });
}

test("budget: exactly at the limit passes", () => {
  const workspace = makeWorkspace();
  const { blockBytes } = run(workspace);
  const tight = makeWorkspace({
    kit: { budget: { alwaysOnBytes: blockBytes, hardCeilingBytes: 20000 } },
  });
  assert.equal(run(tight).blockBytes, blockBytes);
});

const toggleCases = [
  [
    "git.branchPerTask off",
    { rules: { git: { branchPerTask: false } } },
    "AGENTS.md",
    "One branch per task",
    false,
  ],
  ["git.branchPerTask on", {}, "AGENTS.md", "One branch per task", true],
  [
    "git.commitOnlyWhenAsked off",
    { rules: { git: { commitOnlyWhenAsked: false } } },
    "AGENTS.md",
    "Commit only when asked",
    false,
  ],
  [
    "humanPlanMirror off",
    { rules: { workflow: { humanPlanMirror: false } } },
    "AGENTS.md",
    "plain-language mirror",
    false,
  ],
  ["humanPlanMirror on", {}, "AGENTS.md", "plain-language mirror", true],
  [
    "react standards on",
    { rules: { codingStandards: { react: true } } },
    "AGENTS.md",
    "renderer maps",
    true,
  ],
  ["react standards off", {}, "AGENTS.md", "renderer maps", false],
  [
    "memory rule off",
    { rules: { memory: { enabled: false } } },
    "AGENTS.md",
    "## Memory",
    false,
  ],
  [
    "memory import off",
    { rules: { memory: { enabled: false } } },
    "CLAUDE.md",
    "MEMORY.md",
    false,
  ],
  ["memory import on", {}, "CLAUDE.md", "MEMORY.md", true],
  [
    "reply shape off",
    { replyShape: { enabled: false } },
    "AGENTS.md",
    "## Reply shape",
    false,
  ],
  ["reply shape on", {}, "AGENTS.md", "## Reply shape", true],
];

for (const [name, kit, file, needle, present] of toggleCases) {
  test(`toggle: ${name}`, () => {
    const workspace = makeWorkspace({ kit });
    run(workspace);
    assert.equal(read(workspace, file).includes(needle), present);
    assert.doesNotMatch(read(workspace, file), /<!-- (?:\/)?if /);
  });
}

test("conditionals also apply to overlay rules", () => {
  const workspace = makeWorkspace({
    kit: { rules: { git: { noAiAttribution: false } } },
    files: {
      ".agents/overlay/rules/x.md":
        "## X\n\n<!-- if rules.git.noAiAttribution -->\n\n- hidden\n\n<!-- /if -->\n\n- shown\n",
    },
  });
  run(workspace);
  const text = read(workspace, "AGENTS.md");
  assert.ok(text.includes("- shown"));
  assert.ok(!text.includes("hidden"));
});

test("claude import block puts the memory index last", () => {
  const workspace = makeWorkspace();
  run(workspace);
  assert.equal(
    read(workspace, "CLAUDE.md"),
    [
      "<!-- mca:begin -->",
      "@AGENTS.md",
      "@.agents/memory/MEMORY.md",
      "<!-- mca:end -->",
      "",
    ].join("\n"),
  );
});

test("disabled harness writes none of its files", () => {
  const workspace = makeWorkspace({
    kit: { harnesses: { claude: { enabled: false } } },
  });
  const result = run(workspace);
  assert.ok(
    result.written.every((p) => !p.startsWith(".claude/") && p !== "CLAUDE.md"),
  );
  assert.ok(result.written.includes(".agents/agents/planner/agent.md"));
});

test("an enabled harness without a target is an error", () => {
  const workspace = makeWorkspace({
    kit: { harnesses: { codex: { enabled: true } } },
  });
  assert.throws(() => run(workspace), /no compiler target for harness codex/);
});

test("overlay rules follow core rules in filename order", () => {
  const workspace = makeWorkspace({
    files: {
      ".agents/overlay/rules/b-second.md": "## Second\n",
      ".agents/overlay/rules/a-first.md": "## First\n",
    },
  });
  run(workspace);
  const text = read(workspace, "AGENTS.md");
  const order = [
    "## Team",
    "## Workflow",
    "## Memory",
    "## First",
    "## Second",
  ];
  const positions = order.map((heading) => text.indexOf(heading));
  assert.ok(positions.every((p) => p >= 0));
  assert.deepEqual(
    [...positions].sort((a, b) => a - b),
    positions,
  );
});

test("an overlay role replaces the core role of the same name", () => {
  const overlay = [
    "---",
    "name: planner",
    "description: Overlay planner.",
    "tier: fast",
    "effort: low",
    "access: plans-only",
    "alwaysOn: true",
    "tools: [read]",
    "---",
    "",
    "Overlay body.",
    "",
  ].join("\n");
  const workspace = makeWorkspace({
    files: { ".agents/overlay/roles/planner.md": overlay },
  });
  run(workspace);
  const claude = read(workspace, ".claude/agents/planner.md");
  const antigravity = read(workspace, ".agents/agents/planner/agent.md");
  for (const text of [claude, antigravity]) {
    assert.ok(text.includes("Overlay body."));
    assert.ok(text.includes("Overlay planner."));
    assert.ok(!text.includes("never product code"));
  }
  assert.ok(claude.includes("model: haiku"));
  assert.ok(claude.includes("tools: Read\n"));
  assert.ok(antigravity.includes("tools: [read_file]"));
});

test("an overlay-only role is added", () => {
  const overlay =
    "---\nname: extra\ndescription: Extra.\ntier: standard\neffort: medium\ntools: [read]\n---\n\nBody.\n";
  const workspace = makeWorkspace({
    files: { ".agents/overlay/roles/extra.md": overlay },
  });
  run(workspace);
  assert.ok(existsSync(join(workspace, ".claude/agents/extra.md")));
  assert.ok(existsSync(join(workspace, ".agents/agents/extra/agent.md")));
});

const preserveCases = [
  ["absent file is created", null, (b) => `${b}\n`],
  [
    "text before is kept and the block appended",
    "# Mine\n\nnotes",
    (b) => `# Mine\n\nnotes\n\n${b}\n`,
  ],
  ["trailing newline is not doubled", "# Mine\n", (b) => `# Mine\n\n${b}\n`],
  [
    "text around an existing block is kept byte for byte",
    "top\r\n\n<!-- mca:begin -->\nold\n<!-- mca:end -->\n\n\nbottom  \n",
    (b) => `top\r\n\n${b}\n\n\nbottom  \n`,
  ],
];

for (const [name, existing, expected] of preserveCases) {
  test(`AGENTS.md: ${name}`, () => {
    const workspace = makeWorkspace({
      files: existing === null ? {} : { "AGENTS.md": existing },
    });
    run(workspace);
    const text = read(workspace, "AGENTS.md");
    const start = text.indexOf("<!-- mca:begin -->");
    const end = text.indexOf("<!-- mca:end -->") + "<!-- mca:end -->".length;
    assert.equal(text, expected(text.slice(start, end)));
    assert.ok(text.slice(start, end).includes("## Team"));
  });
}

const unbalancedCases = [
  [
    "two begins",
    "<!-- mca:begin -->\na\n<!-- mca:begin -->\n<!-- mca:end -->\n",
  ],
  ["end before begin", "<!-- mca:end -->\n<!-- mca:begin -->\n"],
  ["begin only", "<!-- mca:begin -->\nx\n"],
];

for (const [name, existing] of unbalancedCases) {
  test(`unbalanced markers refuse the file: ${name}`, () => {
    const workspace = makeWorkspace({ files: { "AGENTS.md": existing } });
    const result = run(workspace);
    assert.equal(read(workspace, "AGENTS.md"), existing);
    const skipped = result.skipped.find((s) => s.path === "AGENTS.md");
    assert.ok(skipped.refused);
    assert.ok(result.written.includes("CLAUDE.md"));
  });
}

test("a same-name agent file without generated-by is skipped and reported", () => {
  const foreign = "---\nname: planner\ndescription: mine\n---\nhand written\n";
  const workspace = makeWorkspace({
    files: {
      ".claude/agents/planner.md": foreign,
      ".agents/agents/planner/agent.md": "no frontmatter at all\n",
    },
  });
  const result = run(workspace);
  assert.equal(read(workspace, ".claude/agents/planner.md"), foreign);
  assert.equal(
    read(workspace, ".agents/agents/planner/agent.md"),
    "no frontmatter at all\n",
  );
  assert.deepEqual(result.skipped.map((s) => s.path).sort(), [
    ".agents/agents/planner/agent.md",
    ".claude/agents/planner.md",
  ]);
  assert.ok(result.skipped.every((s) => !s.refused));
  assert.ok(result.written.includes(".claude/agents/builder.md"));
});

test("a generated agent file that was edited is regenerated", () => {
  const workspace = makeWorkspace();
  run(workspace);
  put(
    workspace,
    ".claude/agents/planner.md",
    "---\nname: planner\ngenerated-by: manguito-code-agency\n---\nedited\n",
  );
  const result = run(workspace);
  assert.deepEqual(result.written, [".claude/agents/planner.md"]);
  assert.equal(
    read(workspace, ".claude/agents/planner.md"),
    readFileSync(join(goldenDir, ".claude/agents/planner.md"), "utf8"),
  );
});

const tierCases = [
  [
    "claude",
    ".claude/agents/planner.md",
    { tiers: { claude: { deep: "" } } },
    /^model:/m,
  ],
  [
    "antigravity",
    ".agents/agents/planner/agent.md",
    { tiers: { antigravity: { deep: "" } } },
    /^model:/m,
  ],
];

for (const [name, path, kit, pattern] of tierCases) {
  test(`empty tier entry omits model on ${name}`, () => {
    const workspace = makeWorkspace({ kit });
    run(workspace);
    const text = read(workspace, path);
    assert.doesNotMatch(text, pattern);
    assert.equal(/^effort: high$/m.test(text), name === "claude");
  });
}

const roleMapCases = [
  [
    "claude explorer omits the always-on file",
    ".claude/agents/explorer.md",
    /^omitClaudeMd: true$/m,
    true,
  ],
  [
    "claude planner keeps it",
    ".claude/agents/planner.md",
    /omitClaudeMd/,
    false,
  ],
  [
    "claude carries generated-by",
    ".claude/agents/planner.md",
    /^generated-by: manguito-code-agency$/m,
    true,
  ],
  [
    "antigravity writes no effort",
    ".agents/agents/builder/agent.md",
    /^effort:/m,
    false,
  ],
  ["claude keeps xhigh", ".claude/agents/builder.md", /^effort: xhigh$/m, true],
  [
    "antigravity sets mainAgent",
    ".agents/agents/planner/agent.md",
    /^mainAgent: true$/m,
    true,
  ],
  [
    "antigravity sets subagent",
    ".agents/agents/planner/agent.md",
    /^subagent: true$/m,
    true,
  ],
  [
    "antigravity has no claude key",
    ".agents/agents/explorer/agent.md",
    /omitClaudeMd/,
    false,
  ],
  [
    "antigravity drops search to run_command only",
    ".agents/agents/explorer/agent.md",
    /^tools: \[read_file, run_command\]$/m,
    true,
  ],
  [
    "claude lists search tools",
    ".claude/agents/explorer.md",
    /^tools: Read, Grep, Glob, Bash, PowerShell$/m,
    true,
  ],
  [
    "read-only role keeps its brief line once",
    ".claude/agents/explorer.md",
    /Read only your brief and this role\./g,
    true,
  ],
];

for (const [name, path, pattern, expected] of roleMapCases) {
  test(`role mapping: ${name}`, () => {
    const workspace = makeWorkspace();
    run(workspace);
    assert.equal(pattern.test(read(workspace, path)), expected);
  });
}

test("the brief line is added when a read-only role body lacks it", () => {
  const workspace = makeWorkspace();
  run(workspace);
  const text = read(workspace, ".agents/agents/explorer/agent.md");
  assert.equal(text.match(/Read only your brief and this role\./g).length, 1);
});

test("real core compiles within the default budget for both targets", () => {
  const workspace = makeWorkspace();
  const result = sync({ workspace, coreDir: realCore });
  assert.ok(result.blockBytes < 12000);
  const roles = readdirSync(join(realCore, "roles")).length;
  assert.equal(readdirSync(join(workspace, ".claude/agents")).length, roles);
  assert.equal(readdirSync(join(workspace, ".agents/agents")).length, roles);
  assert.deepEqual(result.skipped, []);
});

function cli(args, cwd) {
  return spawnSync(process.execPath, [mcaBin, ...args], {
    cwd,
    encoding: "utf8",
  });
}

test("cli: --workspace syncs and reports the block size", () => {
  const workspace = makeWorkspace();
  const out = cli(["sync", "--workspace", workspace], process.cwd());
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /^AGENTS\.md block: \d+ bytes$/m);
  assert.ok(existsSync(join(workspace, "AGENTS.md")));
});

test("cli: cwd inside the workspace is walked up to the kit.json", () => {
  const workspace = makeWorkspace();
  const child = join(workspace, "repo-a", "src");
  mkdirSync(child, { recursive: true });
  const out = cli(["sync"], child);
  assert.equal(out.status, 0, out.stderr);
  assert.ok(existsSync(join(workspace, "AGENTS.md")));
  assert.ok(!existsSync(join(child, "AGENTS.md")));
});

test("cli: the engine path is never used as the workspace", () => {
  const core = join(makeTempDir("mca-core-"), "payload", "core");
  cpSync(realCore, core, { recursive: true });
  const out = spawnSync(
    process.execPath,
    [join(core, "bin", "mca.mjs"), "sync"],
    { cwd: core, encoding: "utf8" },
  );
  assert.equal(out.status, 1);
  assert.match(out.stderr, /no \.agents[/\\]kit\.json found/);
});

test("cli: budget failure exits non-zero and writes nothing", () => {
  const workspace = makeWorkspace({
    kit: { budget: { alwaysOnBytes: 10, hardCeilingBytes: 20000 } },
  });
  const out = cli(["sync", "--workspace", workspace], process.cwd());
  assert.equal(out.status, 1);
  assert.match(out.stderr, /over the budget/);
  assert.ok(!existsSync(join(workspace, "AGENTS.md")));
});

test("cli: unknown command prints usage", () => {
  const out = cli(["nope"], process.cwd());
  assert.equal(out.status, 2);
  assert.match(out.stderr, /Usage/);
});

test("kit.json antigravity tool names are the verified set", () => {
  const verified = new Set([
    "read_file",
    "write_file",
    "edit_file",
    "run_command",
    "search_web",
    "read_url_content",
    "invoke_subagent",
    "send_message",
    "manage_task",
  ]);
  const workspace = makeWorkspace();
  const kit = JSON.parse(read(workspace, ".agents/kit.json"));
  for (const names of Object.values(kit.tools.antigravity)) {
    for (const name of names) assert.ok(verified.has(name), name);
  }
});

const escapes = [
  ["a dangling AGENTS.md link", "AGENTS.md", "../outside.md"],
  ["a dangling CLAUDE.md link", "CLAUDE.md", "../outside-claude.md"],
  ["a dangling agents folder link", ".claude/agents", "../outside-dir"],
];

for (const [label, path, target] of escapes) {
  test(`sync refuses to write through ${label}`, () => {
    const workspace = makeWorkspace();
    mkdirSync(join(workspace, ".claude"), { recursive: true });
    symlinkSync(target, join(workspace, path));
    const result = run(workspace);
    assert.ok(result.skipped.some((item) => item.refused));
    assert.equal(existsSync(join(workspace, target)), false);
    const cli = spawnSync(process.execPath, [mcaBin, "sync"], {
      cwd: workspace,
      encoding: "utf8",
    });
    assert.equal(cli.status, 1);
    assert.equal(existsSync(join(workspace, target)), false);
  });
}

test("sync refuses a folder link even when it stays inside the workspace", () => {
  const workspace = makeWorkspace();
  put(workspace, "docs/keep.md", "mine\n");
  mkdirSync(join(workspace, ".claude"), { recursive: true });
  symlinkSync("../docs", join(workspace, ".claude", "agents"));
  const result = run(workspace);
  assert.ok(result.skipped.some((item) => item.refused));
  assert.deepEqual(readdirSync(join(workspace, "docs")), ["keep.md"]);
});

test("sync still writes through a link that stays inside the workspace", () => {
  const workspace = makeWorkspace();
  put(workspace, "docs/real.md", "mine\n");
  symlinkSync("docs/real.md", join(workspace, "CLAUDE.md"));
  const result = run(workspace);
  assert.equal(
    result.skipped.filter((item) => item.path === "CLAUDE.md").length,
    0,
  );
  assert.match(read(workspace, "docs/real.md"), /mca:begin/);
});
