import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { makeWorld, repoRoot } from "../helpers/mca-fixture.mjs";
import {
  ALLOW,
  SETTINGS,
  allowOf,
  answers,
  unanswer,
  writePnpmRepo,
} from "../helpers/allow-rules.mjs";
import { editJson, quiet } from "../helpers/config-fixture.mjs";
import { assertValidLock } from "../../src/installer/lock-guard.mjs";
import {
  PERMISSIONS_QUESTION,
  analyzeWorkspace,
  antigravityRules,
} from "../../src/installer/permissions.mjs";
import { onWindows } from "../helpers/platform.mjs";

const payloadRoot = join(repoRoot, "payload");
const GITHUB = `${["git", "github.com"].join("@")}:acme/alpha.git`;

let world;

beforeEach(() => {
  world = makeWorld();
});

afterEach(() => world.cleanup());

const analyze = (platform = "linux") =>
  analyzeWorkspace({ workspace: world.ws, payloadRoot, platform });

const kitRules = (analysis) => analysis.groups.map((group) => group.id);

test("a workspace with no stacks gets only the kit and search rules", () => {
  const analysis = analyze();
  assert.deepEqual(kitRules(analysis), ["kit", "web-search"]);
  assert.deepEqual(analysis.items, [
    "Bash(node .agents/core/bin/mca.mjs doctor)",
    "Bash(node .agents/core/bin/mca.mjs report check *)",
    "Bash(node .agents/core/bin/mca.mjs git check *)",
    "Bash(node .agents/core/bin/mca.mjs asked *)",
    "Bash(node .agents/core/bin/mca.mjs reviewed *)",
    "Bash(node .agents/core/bin/mca.mjs swarm *)",
    "Bash(node .agents/core/bin/mca.mjs consent impeccable)",
    "Bash(node .agents/core/bin/mca.mjs consent design-taste-frontend)",
    "WebSearch",
    "WebFetch",
  ]);
});

test("gate scripts become word-boundary rules; screened scripts are left out and named", () => {
  writePnpmRepo(world, "alpha", {
    lint: "eslint .",
    test: "vitest",
    validate: "pnpm lint && pnpm ship",
    ship: "npm publish",
  });
  const analysis = analyze();
  assert.deepEqual(analysis.groups.find((g) => g.id === "gate-scripts").bash, [
    "pnpm run lint",
    "pnpm run lint *",
    "pnpm run test",
    "pnpm run test *",
  ]);
  const repo = analysis.repos.find((item) => item.name === "alpha");
  assert.deepEqual(repo.allowed, ["lint", "test"]);
  assert.equal(repo.leftOut.length, 1);
  assert.equal(repo.leftOut[0].name, "validate");
  assert.match(repo.leftOut[0].reason, /calls ship/);
});

test("a script screened in one repo drops its rule for every repo on that package manager", () => {
  writePnpmRepo(world, "alpha", { lint: "eslint ." });
  writePnpmRepo(world, "beta", { lint: "eslint . && git push" });
  const analysis = analyze();
  assert.equal(
    analysis.items.some((rule) => rule.includes("pnpm lint")),
    false,
  );
  const alpha = analysis.repos.find((item) => item.name === "alpha");
  assert.deepEqual(alpha.allowed, []);
  assert.match(alpha.leftOut[0].reason, /another repo/);
});

const SHAPES = [
  [
    "a GitHub remote adds the read-only gh commands",
    (w) => writePnpmRepo(w, "alpha", {}, { remote: GITHUB }),
    "Bash(gh pr view *)",
    true,
  ],
  [
    "no GitHub remote adds none",
    (w) => writePnpmRepo(w, "alpha", {}),
    "Bash(gh pr view *)",
    false,
  ],
  [
    "a Cargo repo adds exact cargo rules without a wildcard",
    (w) => w.box.write("ws/alpha/Cargo.toml", ""),
    "Bash(cargo test)",
    true,
  ],
  [
    "a Cargo repo never gets a cargo wildcard",
    (w) => w.box.write("ws/alpha/Cargo.toml", ""),
    "Bash(cargo test *)",
    false,
  ],
  [
    "npm gets the exact run form and the exact direct test form only",
    (w) => {
      w.box.write("ws/alpha/package.json", '{"scripts":{"lint":"x"}}');
      w.box.write("ws/alpha/package-lock.json", "{}");
    },
    "Bash(npm lint)",
    false,
  ],
  [
    "npm run form is allowed for a gate script",
    (w) => {
      w.box.write("ws/alpha/package.json", '{"scripts":{"lint":"x"}}');
      w.box.write("ws/alpha/package-lock.json", "{}");
    },
    "Bash(npm run lint)",
    true,
  ],
];

for (const [label, setup, rule, present] of SHAPES) {
  test(`stack rules: ${label}`, () => {
    setup(world);
    assert.equal(analyze().items.includes(rule), present);
  });
}

test("Windows adds a PowerShell twin for each command rule but not for the web tools", () => {
  const items = analyze("win32").items;
  assert.ok(items.includes("WebSearch"));
  assert.ok(items.includes("PowerShell(node .agents/core/bin/mca.mjs doctor)"));
  assert.ok(items.includes("WebFetch"));
  assert.equal(items.includes("PowerShell(WebSearch)"), false);
  assert.equal(items.includes("PowerShell(WebFetch)"), false);
  assert.equal(
    analyze("linux").items.some((r) => r.startsWith("PowerShell(")),
    false,
  );
});

const ANTIGRAVITY = [
  ["linux", "pnpm run lint *", "command(pnpm run lint)"],
  ["linux", "cargo test", "command(regex:cargo test)"],
  ["win32", "pnpm run lint *", "command(regex:pnpm run lint( .*)?)"],
  [
    "win32",
    "node .agents/core/bin/mca.mjs report check *",
    "command(regex:node \\.agents/core/bin/mca\\.mjs report check( .*)?)",
  ],
  [
    "win32",
    "node .agents/core/bin/mca.mjs git check *",
    "command(regex:node \\.agents/core/bin/mca\\.mjs git check( .*)?)",
  ],
  [
    "win32",
    "node .agents/core/bin/mca.mjs asked *",
    "command(regex:node \\.agents/core/bin/mca\\.mjs asked( .*)?)",
  ],
  ["win32", "go test ./...", "command(regex:go test \\./\\.\\.\\.)"],
];

for (const [platform, rule, expected] of ANTIGRAVITY) {
  test(`Antigravity form on ${platform}: ${rule}`, () => {
    world.box.write("ws/alpha/go.mod", "");
    world.box.write("ws/alpha/Cargo.toml", "");
    writePnpmRepo(world, "beta", { lint: "eslint ." });
    assert.ok(antigravityRules(analyze(platform)).includes(expected), expected);
  });
}

test("a catalog rule on the never-allowed list stops the analysis", () => {
  const catalog = JSON.parse(
    readFileSync(join(payloadRoot, "core", "permissions.json"), "utf8"),
  );
  catalog.groups[0].rules.push("gh *");
  world.box.write("pkg/core/permissions.json", JSON.stringify(catalog));
  assert.throws(
    () =>
      analyzeWorkspace({
        workspace: world.ws,
        payloadRoot: world.box.path("pkg"),
      }),
    /never allows/,
  );
});

const initArgs = [...quiet];

const PLATFORMS = onWindows ? ["win32"] : ["linux", "win32"];
const FORMS = {
  linux: {
    lint: "command(pnpm run lint)",
    kit: "command(node .agents",
    added: 9,
  },
  win32: {
    lint: "command(regex:pnpm run lint( .*)?)",
    kit: "command(regex:node \\.agents",
    added: 17,
  },
};

for (const platform of PLATFORMS) {
  test(`init --yes answers on: rules, the kit.json setting and the lock record agree on ${platform}`, async () => {
    writePnpmRepo(world, "alpha", { lint: "eslint ." });
    const result = await world.mca(initArgs, { platform });
    assert.equal(result.code, 0, result.err);
    assert.equal(world.json(".agents/kit.json").permissions.defaults, "on");
    const allow = allowOf(world);
    assert.ok(allow.includes("Bash(pnpm run lint *)"));
    assert.ok(allow.includes("WebSearch"));
    assert.deepEqual(world.entry(SETTINGS).items[ALLOW], allow);
    assert.match(result.out, /Permissions: on \(\d+ rules/);
    assert.match(result.out, /alpha: pnpm, allowed lint/);
    assert.match(result.out, /accept its folder trust prompt/);
    assert.match(result.out, /Antigravity keeps its allow rules/);
    assert.ok(
      result.out.split("\n").includes(`  ${FORMS[platform].lint}`),
      result.out,
    );
    assert.equal(result.out.includes("kit.json  (permissions"), false);
  });
}

const OFF_FLAGS = [
  ["--permissions off", ["--permissions", "off"]],
  ["--no-permissions", ["--no-permissions"]],
];

for (const [label, flags] of OFF_FLAGS) {
  test(`init ${label} writes no rules and records the answer`, async () => {
    const result = await world.mca([...quiet, ...flags]);
    assert.equal(result.code, 0, result.err);
    assert.equal(world.json(".agents/kit.json").permissions.defaults, "off");
    assert.equal(allowOf(world), undefined);
    assert.match(result.out, /Permissions: off/);
    assert.doesNotMatch(result.out, /Antigravity keeps/);
  });
}

const BAD_FLAGS = [
  [["--permissions", "maybe"], /takes on or off/],
  [["--permissions", "on", "--no-permissions"], /disagree/],
];

for (const [flags, message] of BAD_FLAGS) {
  test(`init refuses ${flags.join(" ")}`, async () => {
    const result = await world.mca([...quiet, ...flags]);
    assert.equal(result.code, 2);
    assert.match(result.err, message);
    assert.equal(world.exists(".agents/kit.json"), false);
  });
}

test("init --yes without a terminal leaves the answer unset and says how to set it", async () => {
  const result = await world.mca(quiet, { interactive: false });
  assert.equal(result.code, 0, result.err);
  assert.equal(world.json(".agents/kit.json").permissions, undefined);
  assert.equal(allowOf(world), undefined);
  assert.match(result.out, /Permissions: not set yet/);
  assert.match(result.out, /run mca permissions on in your own terminal/);
});

test("init --permissions on without a terminal exits 2 and writes nothing", async () => {
  const result = await world.mca([...quiet, "--permissions", "on"], {
    interactive: false,
  });
  assert.equal(result.code, 2);
  assert.match(result.err, /in your own terminal/);
  assert.equal(world.exists(".agents/kit.json"), false);
});

test("init --permissions off still works without a terminal", async () => {
  const result = await world.mca([...quiet, "--permissions", "off"], {
    interactive: false,
  });
  assert.equal(result.code, 0, result.err);
  assert.equal(world.json(".agents/kit.json").permissions.defaults, "off");
});

test("--yes does not override an answer already stored", async () => {
  await world.mca([...quiet, "--no-permissions"]);
  const again = await world.mca(quiet);
  assert.equal(again.code, 0, again.err);
  assert.equal(world.json(".agents/kit.json").permissions.defaults, "off");
  assert.equal(allowOf(world), undefined);
});

test("an explicit flag changes a stored answer and the rules follow", async () => {
  await world.mca(quiet);
  assert.ok(allowOf(world).length > 0);
  await world.mca([...quiet, "--no-permissions"]);
  assert.equal(allowOf(world), undefined);
  await world.mca([...quiet, "--permissions", "on"]);
  assert.ok(allowOf(world).includes("WebSearch"));
});

test("interactive init asks the one question and stores the answer", async () => {
  const replies = answers(true, true);
  const first = await world.mca(["init", "--no-third-party"], replies);
  assert.equal(first.code, 0, first.err);
  assert.deepEqual(replies.asked, [PERMISSIONS_QUESTION, "Apply this plan?"]);
  assert.match(
    first.out,
    /Permissions: not set yet; these \d+ rules would be added/,
  );
  assert.equal(world.json(".agents/kit.json").permissions.defaults, "on");
  const again = answers(true);
  await world.mca(["init", "--no-third-party"], again);
  assert.equal(again.asked.includes(PERMISSIONS_QUESTION), false);
});

test("answering no in the question stores off and writes no rules", async () => {
  const replies = answers(false, true);
  const result = await world.mca(["init", "--no-third-party"], replies);
  assert.equal(result.code, 0, result.err);
  assert.equal(world.json(".agents/kit.json").permissions.defaults, "off");
  assert.equal(allowOf(world), undefined);
});

test("dry run asks nothing, writes nothing and says the answer is not set", async () => {
  const replies = answers(true);
  const result = await world.mca(
    ["init", "--dry-run", "--no-third-party"],
    replies,
  );
  assert.equal(result.code, 0, result.err);
  assert.deepEqual(replies.asked, []);
  assert.match(result.out, /Permissions: not set yet/);
  assert.equal(world.exists(".agents"), false);
});

test("a folder kit.json that sets permissions on is a trust review", async () => {
  world.box.write(
    "ws/.agents/kit.json",
    JSON.stringify({ schema: 1, permissions: { defaults: "on" } }),
  );
  const refused = await world.mca(quiet);
  assert.equal(refused.code, 1);
  assert.match(refused.err, /KIT_JSON_UNTRUSTED/);
  assert.match(refused.out, /\[weakens a check\] permissions\.defaults = "on"/);
  assert.equal(world.exists(".agents/kit.lock.json"), false);
  const trusted = await world.mca([...quiet, "--trust-kit-json"]);
  assert.equal(trusted.code, 0, trusted.err);
  assert.ok(allowOf(world).includes("WebSearch"));
});

test("a folder kit.json that sets permissions on needs a terminal: with none the setting is dropped and no rules are written", async () => {
  world.box.write(
    "ws/.agents/kit.json",
    JSON.stringify({ schema: 1, permissions: { defaults: "on" } }),
  );
  const trusted = await world.mca([...quiet, "--trust-kit-json"], {
    interactive: false,
  });
  assert.equal(trusted.code, 0, trusted.err);
  assert.equal(allowOf(world), undefined);
  assert.equal(world.json(".agents/kit.json").permissions, undefined);
  assert.match(trusted.out, /needs a person at the keyboard/);
});

test("dropping a folder setting on keeps the rest of kit.json as written", async () => {
  const kept =
    '{\t"schema":1,\n\t"workspace": {"note":"mine"},\n\t"engine":{"home":"../engine"},\n  "x" : [1,\n 2]\n}';
  const raw = kept.replace(
    '"x"',
    '"permissions":\t{ "defaults" : "on" },\n  "x"',
  );
  world.box.write("ws/.agents/kit.json", raw);
  const result = await world.mca([...quiet, "--trust-kit-json"], {
    interactive: false,
  });
  assert.equal(result.code, 0, result.err);
  assert.equal(world.read(".agents/kit.json").includes(kept), true);
  assert.equal(world.json(".agents/kit.json").permissions, undefined);
});

test("dropping a folder setting on while kit.json also migrates writes neither back", async () => {
  world.box.write(
    "ws/.agents/kit.json",
    JSON.stringify({
      schema: 1,
      permissions: { defaults: "on" },
      tiers: {
        antigravity: { deep: "pro", standard: "flash", fast: "flash_lite" },
      },
    }),
  );
  const result = await world.mca([...quiet, "--trust-kit-json"], {
    interactive: false,
  });
  assert.equal(result.code, 0, result.err);
  assert.match(result.out, /permissions\.defaults on removed/);
  assert.equal(world.json(".agents/kit.json").permissions, undefined);
  assert.equal(
    world.json(".agents/kit.json").tiers.antigravity.deep,
    "inherit",
  );
  assert.equal(allowOf(world), undefined);
  const again = await world.mca(["update", "--no-third-party", "--yes"], {
    interactive: false,
  });
  assert.equal(world.json(".agents/kit.json").permissions, undefined);
  assert.doesNotMatch(again.out, /permissions\.defaults on removed/);
});

test("a dry run with a folder setting on and no terminal writes nothing", async () => {
  world.box.write(
    "ws/.agents/kit.json",
    JSON.stringify({ schema: 1, permissions: { defaults: "on" } }),
  );
  const result = await world.mca(["init", "--dry-run", "--no-third-party"], {
    interactive: false,
  });
  assert.equal(result.code, 0, result.err);
  assert.equal(world.exists(".agents/kit.lock.json"), false);
});

test("the untrusted refusal says the owner reviews the listed settings first", async () => {
  world.box.write(
    "ws/.agents/kit.json",
    JSON.stringify({ schema: 1, permissions: { defaults: "on" } }),
  );
  const refused = await world.mca(quiet, { interactive: false });
  assert.equal(refused.code, 1);
  assert.match(refused.err, /owner must read the plan and the listed settings/);
});

test("a folder kit.json that sets permissions off needs no review", async () => {
  world.box.write(
    "ws/.agents/kit.json",
    JSON.stringify({ schema: 1, permissions: { defaults: "off" } }),
  );
  const result = await world.mca(quiet);
  assert.equal(result.code, 0, result.err);
  assert.equal(allowOf(world), undefined);
});

test("Windows init writes PowerShell twins and prints the regex Antigravity form", async () => {
  const result = await world.mca(quiet, { platform: "win32" });
  assert.equal(result.code, 0, result.err);
  assert.ok(
    allowOf(world).includes("PowerShell(node .agents/core/bin/mca.mjs doctor)"),
  );
  assert.match(
    result.out,
    /command\(regex:node \\\.agents\/core\/bin\/mca\\\.mjs report check\( \.\*\)\?\)/,
  );
});

for (const platform of PLATFORMS) {
  test(`permissions show lists kit rules, declined ones and the user's own count on ${platform}`, async () => {
    world.box.write(
      "ws/.claude/settings.json",
      JSON.stringify({ permissions: { allow: ["Bash(mine)"] } }),
    );
    await world.mca(quiet, { platform });
    const file = JSON.parse(world.read(SETTINGS));
    file.permissions.allow = file.permissions.allow.filter(
      (rule) => rule !== "WebSearch",
    );
    world.box.write(`ws/${SETTINGS}`, JSON.stringify(file));
    await world.mca(["permissions", "on"], { platform });
    const shown = await world.mca(["permissions", "show"], { platform });
    assert.equal(shown.code, 0, shown.err);
    assert.match(shown.out, /^Permissions: on$/m);
    assert.ok(
      shown.out.includes(
        `Allow rules the kit added (${FORMS[platform].added}):`,
      ),
      shown.out,
    );
    assert.match(
      shown.out,
      /Rules you removed, never added again \(1\):\n {2}WebSearch/,
    );
    assert.match(shown.out, /Your own allow rules: 1/);
    assert.doesNotMatch(shown.out, /Antigravity keeps/);
  });
}

for (const platform of PLATFORMS) {
  test(`permissions show --antigravity prints the snippet and writes nothing on ${platform}`, async () => {
    await world.mca([...quiet, "--no-permissions"], { platform });
    const before = world.read(".agents/kit.json");
    const shown = await world.mca(["permissions", "show", "--antigravity"], {
      platform,
    });
    assert.equal(shown.code, 0, shown.err);
    assert.match(shown.out, /Permissions: off/);
    assert.match(shown.out, /Antigravity keeps its allow rules/);
    assert.ok(shown.out.includes(FORMS[platform].kit), shown.out);
    assert.equal(world.read(".agents/kit.json"), before);
  });
}

test("permissions off releases the kit's rules and keeps the user's; on brings them back", async () => {
  world.box.write(
    "ws/.claude/settings.json",
    JSON.stringify({ permissions: { allow: ["Bash(mine)"] } }),
  );
  await world.mca(quiet);
  const off = await world.mca(["permissions", "off"]);
  assert.equal(off.code, 0, off.err);
  assert.deepEqual(allowOf(world), ["Bash(mine)"]);
  assert.equal(world.json(".agents/kit.json").permissions.defaults, "off");
  assert.equal(world.entry(SETTINGS).items, undefined);
  const on = await world.mca(["permissions", "on"]);
  assert.equal(on.code, 0, on.err);
  assert.ok(allowOf(world).includes("WebSearch"));
  assert.equal(allowOf(world)[0], "Bash(mine)");
  assert.match(on.out, /accept its folder trust prompt/);
});

test("mca permissions on without a terminal exits 2 and writes nothing", async () => {
  writePnpmRepo(world, "alpha", { lint: "eslint ." });
  await world.mca([...quiet, "--permissions", "off"]);
  const result = await world.mca(["permissions", "on"], {
    interactive: false,
  });
  assert.equal(result.code, 2);
  assert.match(
    result.err,
    /mca permissions on needs a person at the keyboard: run it in your own terminal/,
  );
  assert.equal(world.json(".agents/kit.json").permissions.defaults, "off");
  const off = await world.mca(["permissions", "off"], { interactive: false });
  assert.equal(off.code, 0, off.err);
});

test("mca permissions on in an agent session exits 2 and writes nothing", async () => {
  await world.mca([...quiet, "--permissions", "off"]);
  const result = await world.mca(["permissions", "on"], {
    env: {
      HOME: world.home,
      MCA_ENGINE_HOME: world.engine,
      CLAUDE_CODE_SESSION_ID: "x",
    },
  });
  assert.equal(result.code, 2);
  assert.match(result.err, /needs a person at the keyboard: this session/);
  assert.equal(world.json(".agents/kit.json").permissions.defaults, "off");
});

for (const [name, argv, code, stored] of [
  ["--yes leaves the question open", ["--yes"], 0, undefined],
  ["--permissions on is refused", ["--yes", "--permissions", "on"], 2, null],
]) {
  test(`init in an agent session with a terminal: ${name}`, async () => {
    const result = await world.mca(["init", "--no-third-party", ...argv], {
      interactive: true,
      env: {
        HOME: world.home,
        MCA_ENGINE_HOME: world.engine,
        CLAUDE_CODE_SESSION_ID: "x",
      },
    });
    assert.equal(result.code, code, result.err);
    const kit = world.exists(".agents/kit.json")
      ? world.json(".agents/kit.json").permissions?.defaults
      : null;
    assert.equal(kit, stored);
  });
}

const USAGE_ROWS = [
  [["permissions", "maybe"], /Usage: mca permissions/],
  [["permissions", "on", "off"], /Usage: mca permissions/],
  [["permissions", "on", "--antigravity"], /belongs to mca permissions show/],
];

for (const [argv, message] of USAGE_ROWS) {
  test(`mca ${argv.join(" ")} is a usage error`, async () => {
    await world.mca(quiet);
    const result = await world.mca(argv);
    assert.equal(result.code, 2);
    assert.match(result.err, message);
  });
}

test("upgrade re-screens scripts and drops a rule whose script grew a screened word", async () => {
  writePnpmRepo(world, "alpha", { lint: "eslint ." });
  await world.mca(quiet);
  assert.ok(allowOf(world).includes("Bash(pnpm run lint *)"));
  writePnpmRepo(world, "alpha", { lint: "eslint . && git push" });
  const result = await world.mca(["upgrade"]);
  assert.equal(result.code, 0, result.err);
  assert.equal(allowOf(world).includes("Bash(pnpm run lint *)"), false);
  assert.match(result.out, /removed kit permission rule/);
});

test("upgrade leaves rules alone while the answer is unset", async () => {
  await world.mca(quiet);
  unanswer(world);
  const before = allowOf(world);
  const result = await world.mca(["upgrade"]);
  assert.equal(result.code, 0, result.err);
  assert.deepEqual(allowOf(world), before);
});

test("upgrade ignores a permissions setting that was not reviewed", async () => {
  await world.mca([...quiet, "--no-permissions"]);
  const kit = world.json(".agents/kit.json");
  kit.permissions.defaults = "on";
  world.box.write("ws/.agents/kit.json", JSON.stringify(kit));
  const result = await world.mca(["upgrade"]);
  assert.equal(result.code, 0, result.err);
  assert.equal(allowOf(world), undefined);
});

test("uninstall releases the kit's rules and keeps the user's", async () => {
  world.box.write(
    "ws/.claude/settings.json",
    JSON.stringify({ permissions: { allow: ["Bash(mine)"] } }),
  );
  await world.mca(quiet);
  await world.mca(["uninstall", "--yes"]);
  assert.deepEqual(world.json(SETTINGS).permissions.allow, ["Bash(mine)"]);
});

for (const answer of ["on", "off"]) {
  test(`uninstall removes the permissions.defaults ${answer} the kit wrote and a reinstall asks again`, async () => {
    await world.mca([...quiet, "--permissions", answer]);
    editJson(world, ".agents/kit.json", (kit) => {
      kit.workspace.note = "mine";
    });
    const before = world.json(".agents/kit.json");
    const result = await world.mca(["uninstall", "--yes"]);
    assert.equal(result.code, 0, result.err);
    assert.match(result.out, /permissions\.defaults \w+ removed/);
    const kit = world.json(".agents/kit.json");
    delete before.permissions;
    assert.deepEqual(kit, before);
    const again = await world.mca(quiet);
    assert.equal(again.code, 0, again.err);
    assert.equal(world.json(".agents/kit.json").permissions.defaults, "on");
    assert.ok(allowOf(world).includes("WebSearch"));
  });
}

const KEPT_ROWS = [
  [
    "the owner changed the value after the kit wrote it",
    async () => {
      await world.mca([...quiet, "--permissions", "on"]);
      editJson(world, ".agents/kit.json", (kit) => {
        kit.permissions.defaults = "off";
      });
    },
  ],
  [
    "the value arrived with the folder's own kit.json",
    async () => {
      world.box.write(
        "ws/.agents/kit.json",
        JSON.stringify({ permissions: { defaults: "off" } }),
      );
      await world.mca([...quiet, "--trust-kit-json"]);
    },
  ],
];

for (const [label, prepare] of KEPT_ROWS) {
  test(`uninstall keeps permissions.defaults when ${label}`, async () => {
    await prepare();
    const before = world.read(".agents/kit.json");
    const result = await world.mca(["uninstall", "--yes"]);
    assert.equal(result.code, 0, result.err);
    assert.equal(world.read(".agents/kit.json"), before);
    assert.doesNotMatch(result.out, /permissions\.defaults/);
  });
}

const BAD_SETTINGS = [
  ["a list", ["permissions.defaults"]],
  ["an unknown path", { "engine.home": "on" }],
  ["a value that is not on or off", { "permissions.defaults": "maybe" }],
];

for (const [label, settings] of BAD_SETTINGS) {
  test(`a lock whose settings hold ${label} is invalid`, () => {
    assert.throws(
      () => assertValidLock({ entries: [], thirdParty: [], settings }),
      { code: "LOCK_INVALID" },
    );
  });
}
