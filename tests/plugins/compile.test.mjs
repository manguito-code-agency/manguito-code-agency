import {
  after,
  afterEach,
  before,
  beforeEach,
  describe,
  test,
} from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { recordedProblem } from "../../payload/core/lib/plugins/contributions.mjs";
import { helpers } from "../../payload/core/lib/hooks/gates/helpers.mjs";
import { posixOnly } from "../helpers/platform.mjs";
import {
  ORG,
  makePluginWorld,
  manifestOf,
  roleText,
} from "../helpers/plugin-fixture.mjs";

const ROOT = ".agents/plugins/kit";
const CLAUDE_ROLE = ".claude/agents/kit-maker.md";
const ANTIGRAVITY_ROLE = ".agents/agents/kit-maker/agent.md";
const MCP = ".mcp.json";
const ANTIGRAVITY_MCP = ".agents/mcp_config.json";
const HOOKS = ".agents/hooks.json";
const ENV = { KIT_SAFE_MODE: "1" };

const stdio = (name, choice, env) => ({
  name,
  type: "stdio",
  command: "uvx",
  args: [`${name}@1.0.0`],
  ...(env ? { env } : {}),
  when: { config: "server", is: choice },
});

const CONNECTORS = [
  stdio("kit-a", "community", ENV),
  stdio("kit-b", "official"),
  { name: "kit-web", type: "http", url: "https://mcp.example.com/mcp" },
];

const CONTRIBUTES = {
  roles: ["roles/*.md"],
  rules: ["rules/*.md"],
  pathRules: ["path-rules/*.md"],
  skills: ["skills/*"],
  connectors: CONNECTORS,
  roleUses: {
    "kit-maker": {
      helpers: ["researcher"],
      connectors: {
        "kit-a": ["look", "get_scene"],
        "kit-b": ["render"],
        "kit-web": ["fetch_item"],
      },
    },
  },
};

const FILES = {
  "roles/kit-maker.md": roleText("kit-maker"),
  "rules/quiet.md": "Keep the kit rule short.\n",
  "path-rules/scenes.md":
    '---\npaths: "**/*.blend"\n---\n\nNever overwrite a scene.\n',
  "skills/scene/SKILL.md":
    "---\nname: scene\ndescription: scenes\n---\n\nOpen the scene.\n",
  "skills/scene/scripts/run.py": "print(1)\n",
};

const REQUIRES = [
  {
    kind: "config",
    key: "server",
    type: "choice",
    choices: ["community", "official"],
    prompt: "Which server?",
  },
];

const RESEARCHER = roleText("researcher", { access: "read-only" }, "Looks up.");

function release(
  world,
  { version = "0.1.0", contributes, files = FILES, name = "kit" } = {},
) {
  return world.publish(`${ORG}/mca-plugin-${name}`, {
    manifest: manifestOf(name, {
      version,
      harnesses: ["claude", "antigravity"],
      requires: REQUIRES,
      contributes: contributes ?? CONTRIBUTES,
    }),
    files,
  });
}

const addArgs = (choice, name = "kit") => [
  "plugin",
  "add",
  `${ORG}/mca-plugin-${name}`,
  "--yes",
  "--plugin-config",
  `${name}.server=${choice}`,
];

function put(world, rel, text) {
  mkdirSync(dirname(join(world.ws, rel)), { recursive: true });
  writeFileSync(join(world.ws, rel), text);
}

async function makeKitWorld({ researcher = RESEARCHER, prepare } = {}) {
  const world = makePluginWorld();
  if (researcher !== null) {
    put(world, ".agents/overlay/roles/researcher.md", researcher);
  }
  prepare?.(world);
  const done = await world.cli([
    "init",
    "--yes",
    "--no-third-party",
    "--trust-kit-json",
  ]);
  assert.equal(done.code, 0, done.err);
  return world;
}

async function installed(world, choice = "community") {
  release(world);
  const done = await world.cli(addArgs(choice));
  assert.equal(done.code, 0, done.err);
  return done;
}

function coreRun(world, command) {
  const script = join(world.engine, "current/payload/core/bin/mca.mjs");
  return spawnSync(
    process.execPath,
    [script, command, "--workspace", world.ws],
    {
      encoding: "utf8",
      cwd: world.ws,
      env: { ...process.env, HOME: world.home },
    },
  );
}

const outputs = (tree) =>
  Object.fromEntries(
    Object.entries(tree).filter(
      ([path]) =>
        !path.startsWith(".agents/kit.lock") &&
        !path.startsWith(".agents/.backup"),
    ),
  );

describe("an installed plugin", posixOnly("tools"), () => {
  let world;

  before(async () => {
    world = await makeKitWorld();
    await installed(world);
  });

  after(() => world.dispose());

  const contributions = [
    ["a rule in the always-on block", "AGENTS.md", /Keep the kit rule short\./],
    [
      "a Claude path rule",
      ".claude/rules/mca-kit-scenes.md",
      /Never overwrite a scene\./,
    ],
    [
      "an Antigravity path rule",
      ".agents/rules/mca-kit-scenes.md",
      /Never overwrite a scene\./,
    ],
    [
      "a Claude skill, renamed",
      ".claude/skills/kit-scene/SKILL.md",
      /^name: kit-scene$/m,
    ],
    [
      "an Antigravity skill, renamed",
      ".agents/skills/kit-scene/SKILL.md",
      /^name: kit-scene$/m,
    ],
    [
      "a skill script",
      ".claude/skills/kit-scene/scripts/run.py",
      /^print\(1\)$/m,
    ],
    [
      "a Claude role with helper and connector tools",
      CLAUDE_ROLE,
      /^tools: Read, Grep, Glob, Agent, mcp__kit-a__look, mcp__kit-a__get_scene, mcp__kit-web__fetch_item$/m,
    ],
    [
      "the helper line",
      CLAUDE_ROLE,
      /^Helpers you may start: researcher — researcher of the example plugin\.$/m,
    ],
    [
      "an Antigravity role without connector tools",
      ANTIGRAVITY_ROLE,
      /^tools: \[read_file, invoke_subagent, send_message, manage_task\]$/m,
    ],
    ["the helper map", HOOKS, /"kit-maker": \[\s*"researcher"\s*\]/],
  ];

  for (const [name, path, expected] of contributions) {
    test(name, () => assert.match(world.read(path), expected));
  }

  const servers = [
    [
      "Claude",
      MCP,
      {
        "kit-a": { command: "uvx", args: ["kit-a@1.0.0"], env: ENV },
        "kit-web": { type: "http", url: "https://mcp.example.com/mcp" },
      },
    ],
    [
      "Antigravity",
      ANTIGRAVITY_MCP,
      {
        "kit-a": { command: "uvx", args: ["kit-a@1.0.0"], env: ENV },
        "kit-web": { serverUrl: "https://mcp.example.com/mcp" },
      },
    ],
  ];

  for (const [name, path, expected] of servers) {
    test(`${name} servers, and they survive a re-sync`, async () => {
      assert.deepEqual(world.json(path).mcpServers, expected);
      const done = await world.cli(["connectors", "on", "chrome-devtools"]);
      assert.equal(done.code, 0, done.err);
      for (const [server, config] of Object.entries(expected)) {
        assert.deepEqual(world.json(path).mcpServers[server], config);
      }
      await world.cli(["connectors", "off", "chrome-devtools"]);
    });
  }

  test("records the choice and marks its outputs in the lock", () => {
    assert.deepEqual(world.plugins()[0].choices, { server: "community" });
    assert.equal(world.entry(CLAUDE_ROLE).plugin, "kit");
    assert.equal(
      world.entry(".claude/skills/kit-scene/scripts/run.py").plugin,
      "kit",
    );
  });

  test("the core sync compiles the same files", () => {
    const before = world.tree();
    const run = coreRun(world, "sync");
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.deepEqual(world.tree(), before);
  });

  const gate = [
    ["its helper", "researcher", null],
    ["another role", "feature-engineer", "block"],
  ];
  for (const [name, helperType, action] of gate) {
    test(`the helper gate judges ${name}`, () => {
      const verdict = helpers.run(
        {
          kind: "pre-tool",
          tool: "agents",
          fromSubagent: true,
          agentType: "kit-maker",
          helperType,
        },
        { workspace: world.ws },
      );
      assert.equal(verdict?.action ?? null, action);
    });
  }
});

describe("a plugin that changed on disk", posixOnly("tools"), () => {
  let world;

  beforeEach(async () => {
    world = await makeKitWorld();
    await installed(world);
  });

  afterEach(() => world.dispose());

  const changes = [
    ["an edited file", () => put(world, `${ROOT}/roles/kit-maker.md`, "bad\n")],
    ["a missing file", () => rmSync(join(world.ws, ROOT, "rules", "quiet.md"))],
    ["an extra file", () => put(world, `${ROOT}/extra.md`, "x\n")],
  ];

  for (const [name, change] of changes) {
    test(`${name} compiles nothing and keeps what was there`, () => {
      change();
      const before = world.tree();
      const run = coreRun(world, "sync");
      assert.match(run.stdout, /skipped \.agents\/plugins\/kit: files changed/);
      assert.deepEqual(world.tree(), before);
    });
  }

  test("the installer keeps what a changed plugin had compiled", async () => {
    put(world, `${ROOT}/extra.md`, "x\n");
    const role = world.read(CLAUDE_ROLE);
    const block = world.read("AGENTS.md");
    const done = await world.cli(["connectors", "on", "chrome-devtools"]);
    assert.equal(done.code, 0, done.err);
    assert.equal(world.read(CLAUDE_ROLE), role);
    assert.equal(world.read("AGENTS.md"), block);
    assert.ok(world.json(MCP).mcpServers["kit-a"]);
    assert.ok(world.exists(".claude/skills/kit-scene/SKILL.md"));
  });

  test("remove moves aside an output edited by hand", async () => {
    const script = ".claude/skills/kit-scene/scripts/run.py";
    put(world, script, "mine\n");
    const done = await world.cli(["plugin", "remove", "kit"]);
    assert.equal(done.code, 0, done.err);
    assert.match(done.out, /run\.py moved to \.agents\/\.removed\//);
    assert.ok(!world.exists(script));
  });

  const forgeries = [
    [
      "an extra role use",
      (record) => (record.contributions.roleUses.planner = { helpers: [] }),
    ],
    [
      "an extra tool",
      (record) =>
        record.contributions.roleUses["kit-maker"].connectors["kit-a"].push(
          "paid_call",
        ),
    ],
    [
      "a changed environment value",
      (record) => (record.contributions.connectors[0].env.KIT_SAFE_MODE = "0"),
    ],
    ["a changed choice", (record) => (record.choices.server = "official")],
  ];

  for (const [name, forge] of forgeries) {
    test(`a lock with ${name} and no valid signature compiles no plugin`, () => {
      const lock = world.lock();
      forge(lock.plugins[0]);
      put(world, ".agents/kit.lock.json", JSON.stringify(lock));
      rmSync(join(world.ws, CLAUDE_ROLE));
      coreRun(world, "sync");
      assert.ok(!world.exists(CLAUDE_ROLE));
      assert.doesNotMatch(world.read("AGENTS.md"), /kit rule/);
    });
  }

  test("doctor names a changed plugin", () => {
    put(world, `${ROOT}/extra.md`, "x\n");
    assert.match(
      coreRun(world, "doctor").stdout,
      /^WARN plugins: .*files changed, missing or added here/m,
    );
  });
});

describe("removing a plugin", posixOnly("tools"), () => {
  const own = { mcpServers: { mine: { command: "uvx", args: ["mine"] } } };
  const ownText = `${JSON.stringify(own, null, 2)}\n`;
  let world;
  let before;

  beforeEach(async () => {
    world = makePluginWorld();
    put(world, MCP, ownText);
  });

  afterEach(() => world.dispose());

  async function init() {
    put(world, ".agents/overlay/roles/researcher.md", RESEARCHER);
    const done = await world.cli([
      "init",
      "--yes",
      "--no-third-party",
      "--trust-kit-json",
    ]);
    assert.equal(done.code, 0, done.err);
  }

  test("remove leaves the workspace as it was", async () => {
    await init();
    before = outputs(world.tree());
    await installed(world);
    assert.deepEqual(world.json(MCP).mcpServers.mine, own.mcpServers.mine);
    const done = await world.cli(["plugin", "remove", "kit"]);
    assert.equal(done.code, 0, done.err);
    assert.deepEqual(outputs(world.tree()), before);
    assert.equal(world.lock().plugins, undefined);
    assert.ok(world.lock().entries.every((entry) => !entry.plugin));
  });

  test("uninstall takes the plugin with it", async () => {
    before = world.tree();
    await init();
    await installed(world);
    const done = await world.cli(["uninstall", "--yes"]);
    assert.equal(done.code, 0, done.err);
    assert.equal(world.read(MCP), ownText);
    const left = Object.keys(world.tree()).filter(
      (path) => !(path in before) && /kit-|plugins|mcp_config/.test(path),
    );
    assert.deepEqual(left, []);
  });

  test("an update that cannot compile puts the previous one back", async () => {
    await init();
    await installed(world);
    before = outputs(world.tree());
    release(world, {
      version: "0.2.0",
      files: { "rules/quiet.md": `${"long rule text ".repeat(1500)}\n` },
    });
    const done = await world.cli([
      "plugin",
      "update",
      "kit",
      "--yes",
      "--trust-plugin",
    ]);
    assert.equal(done.code, 1, done.out);
    assert.match(done.err, /SYNC_FAILED/);
    assert.deepEqual(outputs(world.tree()), before);
    assert.equal(world.plugins()[0].version, "0.1.0");
  });

  test("a server of your own added later is skipped, not replaced", async () => {
    await init();
    await installed(world);
    writeFileSync(
      join(world.home, ".claude.json"),
      JSON.stringify({
        projects: { [world.ws]: { mcpServers: { "kit-a": {} } } },
      }),
    );
    const done = await world.cli(["connectors", "on", "chrome-devtools"]);
    assert.equal(done.code, 0, done.err);
    assert.match(done.out, /kit-a is also a local-scope server/);
    assert.ok(!world.read(CLAUDE_ROLE).includes("mcp__kit-a__"));
    assert.equal(world.json(MCP).mcpServers["kit-a"], undefined);
  });

  test("an update that drops contributions leaves no leftovers", async () => {
    await init();
    await installed(world);
    release(world, {
      version: "0.2.0",
      contributes: { connectors: [CONNECTORS[2]] },
      files: {},
    });
    const trusted = await world.cli([
      "plugin",
      "update",
      "kit",
      "--yes",
      "--trust-plugin",
    ]);
    assert.equal(trusted.code, 0, trusted.err);
    const gone = [
      CLAUDE_ROLE,
      ANTIGRAVITY_ROLE,
      ".claude/rules/mca-kit-scenes.md",
      ".claude/skills/kit-scene",
      ".agents/skills/kit-scene",
    ];
    assert.deepEqual(
      gone.filter((path) => world.exists(path)),
      [],
    );
    assert.doesNotMatch(world.read("AGENTS.md"), /kit rule/);
    assert.deepEqual(Object.keys(world.json(MCP).mcpServers).sort(), [
      "kit-web",
      "mine",
    ]);
    assert.doesNotMatch(world.read(HOOKS), /kit-maker/);
  });
});

describe("choices and helpers", posixOnly("tools"), () => {
  let world;

  afterEach(() => world.dispose());

  const choices = [
    ["community", "kit-a", "kit-b", /mcp__kit-a__look/],
    ["official", "kit-b", "kit-a", /mcp__kit-b__render/],
  ];
  for (const [choice, wanted, unwanted, tool] of choices) {
    test(`the ${choice} choice compiles its own server`, async () => {
      world = await makeKitWorld();
      await installed(world, choice);
      const names = Object.keys(world.json(MCP).mcpServers);
      assert.ok(names.includes(wanted));
      assert.ok(!names.includes(unwanted));
      assert.match(world.read(CLAUDE_ROLE), tool);
      assert.ok(!world.read(CLAUDE_ROLE).includes(`mcp__${unwanted}__`));
    });
  }

  test("a changed choice at update swaps the server", async () => {
    world = await makeKitWorld();
    await installed(world);
    release(world, { version: "0.2.0" });
    const done = await world.cli([
      "plugin",
      "update",
      "kit",
      "--yes",
      "--plugin-config",
      "kit.server=official",
    ]);
    assert.equal(done.code, 0, done.err);
    assert.deepEqual(Object.keys(world.json(MCP).mcpServers).sort(), [
      "kit-b",
      "kit-web",
    ]);
  });

  const unusable = [["a researcher that may write", roleText("researcher")]];
  for (const [name, researcher] of unusable) {
    test(`${name}: the helper is dropped and doctor warns`, async () => {
      world = await makeKitWorld({ researcher });
      await installed(world);
      assert.doesNotMatch(world.read(CLAUDE_ROLE), /, Agent|^Helpers/m);
      assert.ok(!world.read(HOOKS).includes("kit-maker"));
      const done = await world.cli(["doctor"]);
      assert.match(done.out, /plugins: .*kit-maker may not start researcher/);
    });
  }
});

describe("refused at install", posixOnly("tools"), () => {
  let world;

  before(async () => {
    world = await makeKitWorld({
      prepare: (made) => {
        put(
          made,
          ".agents/overlay/roles/local-role.md",
          roleText("local-role"),
        );
        put(made, MCP, '{ "mcpServers": { "project-one": {} } }\n');
        writeFileSync(
          join(made.home, ".claude.json"),
          JSON.stringify({
            projects: { [made.ws]: { mcpServers: { "local-one": {} } } },
          }),
        );
      },
    });
    release(world, {
      name: "first",
      contributes: {
        roles: ["roles/*.md"],
        connectors: [
          { name: "first-one", type: "http", url: "https://example.com/mcp" },
        ],
      },
      files: { "roles/first-role.md": roleText("first-role") },
    });
    const done = await world.cli(addArgs("community", "first"));
    assert.equal(done.code, 0, done.err);
  });

  after(() => world.dispose());

  let version = 0;

  async function refused(contributes, files, message) {
    version += 1;
    release(world, { version: `0.1.${version}`, contributes, files });
    const tree = world.tree();
    const lock = world.read(".agents/kit.lock.json");
    const done = await world.cli(addArgs("community"));
    assert.equal(done.code, 1, done.out);
    assert.match(done.err, message);
    assert.deepEqual(world.tree(), tree);
    assert.equal(world.read(".agents/kit.lock.json"), lock);
  }

  const role = (name, keys, message, text = roleText(name, keys)) => [
    name,
    { roles: [`roles/${name}.md`] },
    { [`roles/${name}.md`]: text },
    message,
  ];

  const server = (name, message) => [
    `a connector named ${name}`,
    {
      connectors: [{ name, type: "http", url: "https://example.com/mcp" }],
    },
    {},
    message,
  ];

  const refusals = [
    role("misnamed", { name: "other" }, /differs from its file/),
    role("planner", {}, /role planner is also a core or overlay role/),
    role("local-role", {}, /role local-role is also a core or overlay role/),
    role("first-role", {}, /role first-role is also plugin first/),
    role("boss", { helperOf: "[planner]" }, /may not declare helperOf/),
    role("starter", { tools: "[read, agents]" }, /tools may only list/),
    role("reacher", { tools: "[read, mcp__x__y]" }, /tools may only list/),
    role("chooser", { model: "opus" }, /may not declare model/),
    role("wired", { connectors: "[a/b]" }, /may not declare connectors/),
    role("hooked", { hooks: "x" }, /declares hooks/),
    role("stop", {}, /the harness reserves/),
    server("chrome-devtools", /is also a connector the kit ships/),
    server("local-one", /is also a local-scope server of your own settings/),
    server("project-one", /is also a server already in this workspace/),
    server("first-one", /is also plugin first/),
    [
      "a skill that pre-approves tools",
      { skills: ["skills/s"] },
      {
        "skills/s/SKILL.md": "---\nname: s\nallowed-tools: Bash\n---\nx\n",
      },
      /may not declare allowed-tools/,
    ],
    [
      "a rule with a block marker",
      { rules: ["rules/r.md"] },
      { "rules/r.md": "<!-- mca:end -->\n" },
      /managed-block marker/,
    ],
    [
      "rules over the budget",
      { rules: ["rules/big.md"] },
      { "rules/big.md": `${"long rule text ".repeat(1500)}\n` },
      /(over the budget|above the hard ceiling)[^]*kit \(\d+ bytes\)/,
    ],
  ];

  for (const [name, contributes, files, message] of refusals) {
    test(name, async () => {
      await refused(contributes, files, message);
    });
  }
});

describe("recordedProblem", () => {
  const record = (contributions) => ({
    name: "kit",
    version: "0.1.0",
    contributions: {
      harnesses: ["claude"],
      requires: REQUIRES,
      roles: [],
      rules: [],
      pathRules: [],
      skills: [],
      ...contributions,
    },
  });

  const shapes = [
    ["nothing recorded", {}, null],
    [
      "a wildcard tool",
      {
        connectors: CONNECTORS,
        roleUses: { maker: { connectors: { "kit-a": ["*"] } } },
      },
      /exact tool name/,
    ],
    [
      "an unknown helper",
      { roleUses: { maker: { helpers: ["explorer"] } } },
      /must be one of/,
    ],
    ["a list that is not of files", { roles: [1] }, /not lists of files/],
    [
      "a condition on a free text setting",
      {
        requires: [],
        connectors: [CONNECTORS[0]],
      },
      /names no config requirement/,
    ],
  ];

  for (const [name, contributions, expected] of shapes) {
    test(name, () => {
      const problem = recordedProblem(record(contributions));
      if (expected === null) assert.equal(problem, null);
      else assert.match(problem, expected);
    });
  }
});

describe("web-checker browser tools", () => {
  let world;

  before(async () => {
    world = makePluginWorld();
    await world.init();
  });

  after(() => world.dispose());

  const states = [
    ["off", false],
    ["on", true],
    ["off", false],
  ];
  for (const [state, listed] of states) {
    test(`connector ${state}`, async () => {
      const done = await world.cli(["connectors", state, "chrome-devtools"]);
      assert.equal(done.code, 0, done.err);
      const claude = world.read(".claude/agents/web-checker.md");
      assert.equal(
        claude.includes("mcp__chrome-devtools__take_screenshot"),
        listed,
      );
      assert.ok(!claude.includes("mcp__chrome-devtools__evaluate_script"));
      assert.ok(
        !world
          .read(".agents/agents/web-checker/agent.md")
          .includes("take_screenshot"),
      );
    });
  }
});

describe("the connectors role key", () => {
  let world;

  before(async () => {
    world = makePluginWorld();
    await world.init();
  });

  after(() => world.dispose());

  test("belongs to core roles only", () => {
    put(
      world,
      ".agents/overlay/roles/mine.md",
      roleText("mine", { connectors: "[chrome-devtools/click]" }),
    );
    const run = coreRun(world, "sync");
    assert.notEqual(run.status, 0);
    assert.match(run.stderr, /connectors belongs to core roles only/);
  });
});
