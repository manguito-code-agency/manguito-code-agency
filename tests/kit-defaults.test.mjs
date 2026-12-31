import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { root } from "./helpers/genericity-patterns.mjs";

const workspaceSeed = join(root, "payload", "workspace");
const defaultsPath = join(root, "payload", "core", "defaults", "kit.json");
const kit = JSON.parse(readFileSync(defaultsPath, "utf8"));

const valueCases = [
  ["schema", kit.schema, 1],
  ["engine home is unresolved", kit.engine.home, ""],
  ["harness list", Object.keys(kit.harnesses), ["claude", "antigravity"]],
  [
    "claude tiers",
    kit.tiers.claude,
    { deep: "opus", standard: "sonnet", fast: "haiku" },
  ],
  [
    "antigravity tiers",
    kit.tiers.antigravity,
    { deep: "inherit", standard: "inherit", fast: "flash" },
  ],
  ["always-on budget", kit.budget.alwaysOnBytes, 12000],
  ["hard ceiling", kit.budget.hardCeilingBytes, 20000],
  ["react standards off", kit.rules.codingStandards.react, false],
  ["lanes off", kit.rules.workflow.lanes, false],
  ["agents at once in a swarm", kit.rules.workflow.maxAgents, 4],
  ["reply shape on", kit.replyShape.enabled, true],
  ["stale chat idle", kit.gates.staleChat.idleMinutes, 60],
  ["stale chat tokens", kit.gates.staleChat.minTokens, 150000],
  ["owner ask gate on", kit.gates.ownerAsk, { enabled: true }],
  ["helper gate on", kit.gates.helpers, { enabled: true }],
  [
    "no own ask phrases",
    kit.rules.git.askPhrases,
    { checkpoint: [], draft: [], ship: [] },
  ],
  [
    "pull request settings are empty",
    kit.rules.git.pr,
    { reviewers: [], labels: [], base: "", baseByRepo: {}, template: "" },
  ],
  ["no direct branch repos", kit.rules.git.directBranchRepos, []],
  ["no own commit rules", kit.rules.git.commitRules, {}],
  ["commit message gate on", kit.gates.commitMessage, { enabled: true }],
  ["checklist gate on", kit.gates.checklist.enabled, true],
  [
    "checklist plan folder",
    kit.gates.checklist.humanPlanDir,
    ".agents/state/human-plan",
  ],
  ["checklist window", kit.gates.checklist.windowDays, 10],
  ["placement gate on", kit.gates.placement.enabled, true],
  ["notify off", kit.gates.notify.enabled, false],
  ["claude auto memory", kit.memory.claudeAutoMemory, "off"],
  ["link mode", kit.links.mode, "symlink"],
  ["third-party auto install", kit.skills.thirdParty.autoInstall, true],
  ["no workspace third-party entries", kit.skills.thirdParty.entries, []],
  ["connector names", kit.connectors.map((c) => c.name), ["chrome-devtools"]],
  [
    "plugin registry",
    kit.plugins.registry,
    { org: "manguito-code-agency", topic: "mca-plugin" },
  ],
  ["no declined plugins", kit.plugins.declined, []],
  [
    "plugin keys",
    Object.keys(kit.plugins),
    ["registry", "declined", "providers"],
  ],
  ["no provider picked", kit.plugins.providers, {}],
  [
    "tracker extras off",
    kit.tracker,
    { parkIssues: false, deferredIssues: false, recapUpdates: false },
  ],
  ["connectors disabled", kit.connectors.map((c) => c.enabled), [false]],
  [
    "state folders",
    kit.state.folders,
    [
      "state/plans",
      "state/plans/reference",
      "state/human-plan",
      "state/reports",
      "state/docs",
      "state/references",
      "state/scripts",
    ],
  ],
];

for (const [name, actual, expected] of valueCases) {
  test(`kit.json default: ${name}`, () => {
    assert.deepEqual(actual, expected);
  });
}

const abstractTools = [
  "read",
  "search",
  "write",
  "edit",
  "shell",
  "web",
  "agents",
];
const efforts = ["low", "medium", "high", "xhigh"];

for (const harness of ["claude", "antigravity"]) {
  test(`${harness} maps cover every abstract tool`, () => {
    assert.deepEqual(Object.keys(kit.tools[harness]), abstractTools);
  });
}

test("claude maps cover every effort and antigravity has none", () => {
  assert.deepEqual(Object.keys(kit.efforts.claude), efforts);
  assert.equal("antigravity" in kit.efforts, false);
});

test("every state folder has a seed folder", () => {
  for (const folder of kit.state.folders) {
    assert.ok(existsSync(join(workspaceSeed, folder)), folder);
  }
});

test("overlay seed folders exist", () => {
  for (const folder of ["overlay/rules", "overlay/roles"]) {
    assert.ok(existsSync(join(workspaceSeed, folder)), folder);
  }
});

test("a workspace seed kit.json, if present, is identical to the core defaults", () => {
  const seeded = join(workspaceSeed, "kit.json");
  if (!existsSync(seeded)) return;
  assert.equal(
    readFileSync(seeded, "utf8"),
    readFileSync(defaultsPath, "utf8"),
  );
});
