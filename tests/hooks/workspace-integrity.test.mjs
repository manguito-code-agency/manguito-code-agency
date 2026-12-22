import { after, test } from "node:test";
import assert from "node:assert/strict";
import {
  cpSync,
  mkdirSync,
  readFileSync,
  rmSync,
  unlinkSync,
  symlinkSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { treeHash } from "../../payload/core/lib/digest.mjs";
import { put } from "../helpers/compiler-fixture.mjs";
import {
  EMPTY_LOCK,
  makeHookWorld,
  parseOut,
  realCore,
} from "../helpers/hooks-fixture.mjs";

const worlds = [];
function world() {
  const made = makeHookWorld({ kit: { gates: { guard: { enabled: false } } } });
  worlds.push(made);
  return made;
}
after(() => worlds.forEach((made) => made.cleanup()));

const push = "git push --force origin main";
const HELPERS = { helpers: { planner: ["explorer"] } };

function verdict(w) {
  const stdin = w.fixture("claude", "pre-tool-bash", {
    cwd: w.workspace,
    tool_input: { command: push },
  });
  return parseOut(w.run("claude", "pre-tool", stdin))?.hookSpecificOutput
    .permissionDecision;
}

function sessionStart(w) {
  return w.run("claude", "session-start", w.fixture("claude", "session-start"));
}

const edit = (w, rel, text) => {
  mkdirSync(join(w.workspace, rel, ".."), { recursive: true });
  writeFileSync(join(w.workspace, rel), text);
};

function copyCore(w) {
  const core = join(w.workspace, ".agents", "core");
  rmSync(core, { recursive: true });
  cpSync(realCore, core, { recursive: true });
  w.reseal({
    ...EMPTY_LOCK,
    entries: [{ path: ".agents/core", mode: "copied", sha256: treeHash(core) }],
  });
}

const lapses = [
  [
    "kit.json is edited",
    (w) => {
      const path = join(w.workspace, ".agents", "kit.json");
      const kit = JSON.parse(readFileSync(path, "utf8"));
      kit.gates = { notify: { enabled: true, command: "true" } };
      writeFileSync(path, JSON.stringify(kit));
    },
    /\.agents\/kit\.json changed since the last mca init/,
  ],
  [
    "an overlay rule is added",
    (w) => edit(w, ".agents/overlay/rules/new.md", "# rule\n"),
    /overlay\/rules\/new\.md changed/,
  ],
  [
    "the install record is deleted",
    (w) => unlinkSync(join(w.workspace, ".agents", "kit.lock.json")),
    /no install record/,
  ],
  [
    "the install record is not signed by this engine",
    (w) => edit(w, ".agents/kit.lock.json", JSON.stringify({ ...EMPTY_LOCK })),
    /not written by the kit/,
  ],
  [
    "the install record seals no inputs",
    (w) => {
      const path = join(w.workspace, ".agents", "kit.lock.json");
      const lock = JSON.parse(readFileSync(path, "utf8"));
      delete lock.inputs;
      writeFileSync(path, JSON.stringify(lock));
    },
    /not written by the kit/,
  ],
  [
    "a copied core was edited",
    (w) => {
      copyCore(w);
      writeFileSync(join(w.workspace, ".agents", "core", "extra.mjs"), "x");
    },
    /no longer matches the copy recorded/,
  ],
  [
    "a copied core has no record",
    (w) => {
      copyCore(w);
      w.reseal();
    },
    /does not vouch for/,
  ],
];

test("a clean registered workspace keeps its own settings", () => {
  const w = world();
  assert.equal(verdict(w), undefined);
  assert.equal(sessionStart(w), "");
});

for (const [label, lapse, reason] of lapses) {
  test(`MCA-89: hooks run guard-only and say why when ${label}`, () => {
    const w = world();
    lapse(w);
    assert.equal(verdict(w), "deny");
    assert.match(sessionStart(w), reason);
    assert.match(sessionStart(w), /Hooks run guard-only here/);
  });
}

const OWN_GUARD = {
  protectedBranches: ["develop"],
  readOnlyPaths: ["vendor/**"],
};

function reviewed(guard = OWN_GUARD) {
  const made = makeHookWorld({ kit: { gates: { guard } } });
  worlds.push(made);
  put(made.workspace, ".agents/hooks.json", JSON.stringify(HELPERS));
  return made;
}

function decision(w, command, cwd = w.workspace, env = {}) {
  const stdin = w.fixture("claude", "pre-tool-bash", {
    cwd,
    tool_input: { command },
  });
  const extra = { CLAUDE_PROJECT_DIR: cwd, ...env };
  const out = parseOut(w.run("claude", "pre-tool", stdin, extra));
  return out?.hookSpecificOutput.permissionDecision ?? "pass";
}

function helperStart(w, caller) {
  const stdin = w.fixture("claude", "pre-tool-agent", {
    ...caller,
    tool_input: { prompt: "go", subagent_type: "explorer" },
  });
  return parseOut(w.run("claude", "pre-tool", stdin))?.hookSpecificOutput;
}

const SUBAGENT = { agent_id: "agent-1", agent_type: "planner" };
const unreviewedBy = [
  [
    "an overlay rule written by an agent",
    (w) => edit(w, ".agents/overlay/rules/n.md", "x"),
  ],
  [
    "a git folder at the workspace root",
    (w) => mkdirSync(join(w.workspace, ".git")),
  ],
  [
    "a git folder inside a kit skill",
    (w) =>
      mkdirSync(join(w.workspace, ".agents", "skills", "x", ".git"), {
        recursive: true,
      }),
  ],
];
const OWNED = [
  "git push --force origin develop",
  "git push --force origin main",
  "git push --force origin master",
  "echo x > vendor/a",
  "echo x > .agents/kit.json",
  "rm -rf ~",
];

for (const [label, change] of unreviewedBy) {
  test(`MCA-421: ${label} stops subagents from starting helpers`, () => {
    const w = reviewed();
    assert.equal(helperStart(w, SUBAGENT), undefined);
    change(w);
    const refused = helperStart(w, SUBAGENT);
    assert.equal(refused?.permissionDecision, "deny");
    assert.match(refused.permissionDecisionReason, /unreviewed workspace/);
    assert.equal(helperStart(w, {}), undefined);
  });

  test(`MCA-421: ${label} keeps the owner's branches and paths`, () => {
    const w = reviewed();
    change(w);
    for (const command of OWNED) {
      assert.equal(decision(w, command), "deny", command);
    }
    assert.equal(
      decision(w, "echo x > ../vendor/a", join(w.workspace, "alpha")),
      "deny",
    );
  });
}

test("MCA-421: unreviewed settings only tighten the guard", () => {
  const w = reviewed();
  edit(
    w,
    ".agents/kit.json",
    JSON.stringify({
      ...JSON.parse(
        readFileSync(join(w.workspace, ".agents", "kit.json"), "utf8"),
      ),
      gates: {
        guard: { enabled: false, protectedBranches: [], readOnlyPaths: [] },
        helpers: { enabled: false },
      },
    }),
  );
  assert.equal(decision(w, "git push --force origin main"), "deny");
  assert.equal(decision(w, "echo x > .agents/kit.json"), "deny");
  assert.equal(helperStart(w, SUBAGENT)?.permissionDecision, "deny");
});

for (const [label, change] of [["as it is", () => {}], ...unreviewedBy]) {
  test(`a workspace that was never registered is left alone, ${label}`, () => {
    const w = reviewed();
    change(w);
    writeFileSync(
      join(w.engine, "workspaces.json"),
      JSON.stringify({ schema: 1, workspaces: [] }),
    );
    assert.equal(helperStart(w, SUBAGENT), undefined);
    assert.equal(decision(w, "git push --force origin develop"), "pass");
    assert.equal(decision(w, "echo x > vendor/a"), "pass");
  });
}

const FROM_A_REPO = (ws) => [
  `mv ${ws}/.agents /tmp/x`,
  `rm -r ${ws}/.agents/state`,
  `rm -rf ${ws}/beta`,
  `git init ${ws}`,
];

for (const [label, change] of unreviewedBy) {
  test(`MCA-421: ${label} still protects the kit folders from a subfolder`, () => {
    const w = reviewed({ ...OWN_GUARD, noGitInit: ["."] });
    mkdirSync(join(w.workspace, "beta", ".git"), { recursive: true });
    change(w);
    const repo = join(w.workspace, "alpha");
    for (const command of FROM_A_REPO(w.workspace)) {
      assert.equal(decision(w, command, repo), "deny", command);
    }
    assert.equal(decision(w, `cp -r t/. ${w.workspace}/.claude/`, repo), "ask");
    assert.equal(decision(w, "rm -rf build", repo), "pass");
  });
}

const kitText = (text) => (w) => edit(w, ".agents/kit.json", text);
const registry = (w, text) =>
  writeFileSync(join(w.engine, "workspaces.json"), text);
const unlist = (w, ...names) =>
  names.forEach((name) => unlinkSync(join(w.workspace, ".agents", name)));
const listed = (w, schema) =>
  registry(w, JSON.stringify({ schema, workspaces: [{ path: w.workspace }] }));
const otherEngine = (w) =>
  JSON.stringify({ engine: { home: join(w.home, "elsewhere") } });
const lostRecords = [
  ["kit.json has a trailing comma", kitText('{"engine":{},}'), /kit\.json/],
  ["kit.json is empty", kitText(""), /kit\.json/],
  ["kit.json is a list", kitText("[]"), /kit\.json/],
  ["kit.json is null", kitText("null"), /kit\.json/],
  ["kit.json is an empty object", kitText("{}"), /kit\.json/],
  [
    "kit.json is missing",
    (w) => unlinkSync(join(w.workspace, ".agents", "kit.json")),
    /kit\.json/,
  ],
  ["workspaces.json is broken", (w) => registry(w, "{,"), /workspaces\.json/],
  ["workspaces.json is empty", (w) => registry(w, ""), /workspaces\.json/],
  [
    "kit.json and workspaces.json are both broken",
    (w) => {
      kitText("{")(w);
      registry(w, "{");
    },
    /workspaces\.json/,
  ],
  [
    "kit.json and the install record are both missing",
    (w) => unlist(w, "kit.json", "kit.lock.json"),
    /kit\.json/,
  ],
  [
    "kit.json names another engine",
    (w) => kitText(otherEngine(w))(w),
    /kit\.json/,
  ],
  [
    "kit.json is a link",
    (w) => {
      const kit = join(w.workspace, ".agents", "kit.json");
      renameSync(kit, `${kit}.real`);
      symlinkSync(`${kit}.real`, kit);
    },
    /kit\.json/,
  ],
  [
    "workspaces.json is gone",
    (w) => unlinkSync(join(w.engine, "workspaces.json")),
    /workspaces\.json/,
  ],
  [
    "workspaces.json holds only broken entries",
    (w) => registry(w, '{"schema":1,"workspaces":[{"path":7}]}'),
    /workspaces\.json/,
  ],
  ["the registry schema is text", (w) => listed(w, "1"), /workspaces\.json/],
  ["the registry schema is a fraction", (w) => listed(w, 0.5), /workspaces/],
];

for (const [label, change, reason] of lostRecords) {
  test(`a workspace counts as needing review when ${label}`, () => {
    const w = reviewed();
    change(w);
    const refused = helperStart(w, SUBAGENT);
    assert.equal(refused?.permissionDecision, "deny");
    assert.match(refused.permissionDecisionReason, reason);
    assert.equal(helperStart(w, {}), undefined);
    assert.match(sessionStart(w), /Hooks run guard-only here/);
    assert.equal(decision(w, "git push --force origin main"), "deny");
    assert.equal(decision(w, "echo x > .agents/kit.lock.json"), "deny");
  });
}

for (const [label, change] of lostRecords.slice(0, 6)) {
  test(`a folder the engine never registered is left alone when ${label}`, () => {
    const w = reviewed();
    change(w);
    registry(w, JSON.stringify({ schema: 1, workspaces: [] }));
    assert.equal(helperStart(w, SUBAGENT), undefined);
    assert.equal(sessionStart(w), "");
  });
}

test("MCA-442: a kept git folder says what to do and leaves the main thread", () => {
  const w = reviewed();
  mkdirSync(join(w.workspace, ".git"));
  assert.match(sessionStart(w), /\.git puts this workspace inside a git/);
  assert.match(sessionStart(w), /move that \.git away, or move the workspace/);
  assert.equal(decision(w, "git status"), "pass");
  assert.equal(helperStart(w, {}), undefined);
});

test("MCA-89: resealing after a reviewed edit trusts the workspace again", () => {
  const w = world();
  edit(w, ".agents/overlay/rules/new.md", "# rule\n");
  assert.equal(verdict(w), "deny");
  w.reseal();
  assert.equal(verdict(w), undefined);
});
