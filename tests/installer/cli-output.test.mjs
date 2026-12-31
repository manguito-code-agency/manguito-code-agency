import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PassThrough } from "node:stream";
import { join } from "node:path";
import {
  SHA_B,
  clonePackage,
  fakeFetcher,
  makeWorld,
  repoRelease,
  repoRoot,
  writeExpoApp,
  writeWebRepo,
} from "../helpers/mca-fixture.mjs";
import { onWindows } from "../helpers/platform.mjs";
import { scriptedPrompt } from "../helpers/scripted-prompt.mjs";
import { ESC, SGR, makeStream, makeTimers } from "../helpers/fake-terminal.mjs";
import { DOWN, ENTER, screenTerminal } from "../helpers/screen-terminal.mjs";

const catalog = JSON.parse(
  readFileSync(
    join(repoRoot, "payload", "core", "skills-catalog.json"),
    "utf8",
  ),
).skills;

const catalogFiles = (extra = []) =>
  Object.fromEntries(
    catalog.map((entry) => [
      `${entry.repo}/${entry.path}`,
      [
        ["SKILL.md", `---\nname: ${entry.name}\ndescription: d\n---\nv1\n`],
        ...extra,
      ],
    ]),
  );

const plain = (text) =>
  text.replace(new RegExp(SGR, "g"), "").replaceAll("⠋\b", "");
const CLEAR = `\r${ESC}[2K`;
const STEP_LINE = /^\[(\d+)\/(\d+)\] .+\.\.\.$/;
const quiet = ["init", "--yes", "--no-third-party"];

let world;

beforeEach(() => {
  world = makeWorld();
});

afterEach(() => world.cleanup());

function tty(env = {}, platform = "linux", columns = 100) {
  const writes = [];
  const timers = makeTimers();
  const stream = makeStream({ writes, columns });
  const run = (argv, extra = {}) =>
    world.mca(argv, {
      terminal: { stream, env, timers, platform },
      stdout: (line) => writes.push(`${line}\n`),
      stderr: (line) => writes.push(`${line}\n`),
      ...extra,
    });
  return { writes, timers, run, text: () => writes.join("") };
}

describe("non-TTY output", () => {
  test("status prints exactly the 0.1.2 lines", async () => {
    await world.mca(quiet);
    const result = await world.mca(["status"]);
    const lock = world.lock();
    assert.equal(result.code, 0, result.err);
    assert.equal(
      result.out,
      [
        `Workspace: ${world.ws}`,
        `Engine: ${result.out.split("\n")[1].slice("Engine: ".length)}`,
        `Workspace installed version: ${lock.engineVersion} (up to date)`,
        "Apps: claude, antigravity",
        "Connectors: chrome-devtools: off",
        `Links and copies: ${lock.entries.filter((e) => e.mode === "linked" || e.mode === "copied").length}`,
        "Extra skills: none",
        "Registered: yes",
      ].join("\n"),
    );
    assert.doesNotMatch(result.out, new RegExp(ESC));
  });

  test("init prints one numbered plain line per step and no escapes", async () => {
    const result = await world.mca(quiet);
    const steps = result.out.split("\n").filter((l) => STEP_LINE.test(l));
    assert.deepEqual(
      steps.map((l) => l.replace(/^\[\d+\/\d+\] /, "")),
      [
        "Installing the engine version...",
        "Settling the core folder...",
        "Seeding the workspace files...",
        "Linking the core and skills...",
        "Writing agent files...",
        "Merging harness settings...",
        "Signing the lock and registering the workspace...",
      ],
    );
    steps.forEach((line, i) => {
      assert.match(line, new RegExp(`^\\[${i + 1}/7\\] `));
    });
    assert.doesNotMatch(result.out, new RegExp(ESC));
    assert.doesNotMatch(result.out, /manguito-code-agency \d/);
  });

  test("init with skills adds one step per skill", async () => {
    writeExpoApp(world.box);
    const result = await world.mca(["init", "--yes"], {
      fetcher: fakeFetcher({ files: catalogFiles() }),
    });
    const lines = result.out.split("\n");
    const skillSteps = lines.filter((l) =>
      /\] Installing .+ \(\d+\/\d+\)\.\.\.$/.test(l),
    );
    assert.ok(skillSteps.length >= 1, result.out);
    const total = Number(skillSteps[0].match(/\/(\d+)\]/)[1]);
    assert.equal(total, 7 + skillSteps.length);
  });

  test("upgrade and rollback print step lines", async () => {
    await world.mca(quiet);
    const upgrade = await world.mca(["upgrade"]);
    assert.match(upgrade.out, /^\[1\/2\] Switching the engine to .+\.\.\.$/m);
    assert.match(upgrade.out, /^\[2\/2\] Syncing .+\.\.\.$/m);
  });

  test("upgrade --rollback prints the same two kinds of step", async () => {
    await world.mca(quiet);
    const original = world.lock().engineVersion;
    await world.mca(["upgrade"], {
      packageRoot: clonePackage(world.box, {
        version: "9.9.9",
        lists: [repoRelease],
      }),
    });
    const result = await world.mca(["upgrade", "--rollback"]);
    assert.match(
      result.out,
      new RegExp(
        `^\\[1/2\\] Switching the engine to ${original.replace("+", "\\+")}\\.\\.\\.$`,
        "m",
      ),
    );
    assert.match(result.out, /^\[2\/2\] Syncing .+\.\.\.$/m);
  });

  test("update prints engine, sync, check and install steps in one numbering", async () => {
    await world.mca(quiet);
    const result = await world.mca(["update", "--yes"], {
      fetcher: fakeFetcher({ files: catalogFiles() }),
    });
    assert.equal(result.code, 0, result.err);
    const labels = result.out
      .split("\n")
      .filter((l) => STEP_LINE.test(l))
      .map((l) => l.replace(/^\[\d+\/\d+\] /, ""));
    assert.deepEqual(labels, [
      labels[0],
      `Syncing ${world.ws}...`,
      "Installing diagram-design...",
    ]);
    assert.match(labels[0], /^Switching the engine to /);
    assert.doesNotMatch(result.out, new RegExp(ESC));
  });

  test("update --all prints one plain numbered line per workspace", async () => {
    await world.mca(quiet);
    const second = world.addWorkspace("ws2");
    await world.mca([...quiet, "--workspace", second]);
    const result = await world.mca(["update", "--all", "--yes"], {
      fetcher: fakeFetcher({ files: catalogFiles() }),
    });
    assert.equal(result.code, 0, result.err);
    const lines = result.out.split("\n").filter((l) => STEP_LINE.test(l));
    assert.equal(lines.filter((l) => /\] Syncing /.test(l)).length, 2);
    assert.equal(lines.filter((l) => /\] Installing /.test(l)).length, 2);
    assert.match(lines[0], /^\[1\/3\] Switching/);
    assert.doesNotMatch(result.out, new RegExp(ESC));
  });

  test("skills list prints a step line", async () => {
    await world.mca(quiet);
    const result = await world.mca(["skills", "list"], {
      fetcher: fakeFetcher(),
    });
    assert.match(
      result.out,
      /^\[1\/1\] Checking installed skills against upstream\.\.\.$/m,
    );
  });
});

describe("the Antigravity closing note", () => {
  const cases = [
    ["both harnesses", [...quiet], true],
    ["claude only", [...quiet, "--harness", "claude"], false],
  ];
  for (const [name, argv, shown] of cases) {
    test(name, async () => {
      const result = await world.mca(argv);
      assert.equal(result.out.includes("run the lead on Gemini 4 Neon"), shown);
      assert.equal(
        result.out.includes("agy --agent planner --model <id from agy models>"),
        shown,
      );
      if (shown) {
        const lines = result.out.trimEnd().split("\n");
        assert.match(lines.at(-1), /^mca is not on your PATH\. Where you read/);
        assert.match(lines.at(-3), /^Antigravity: run the lead/);
      }
    });
  }
});

describe("TTY output", () => {
  test("init shows the banner before the plan, then a check mark per step", async () => {
    const term = tty();
    const result = await term.run(quiet);
    assert.equal(result.code, 0, result.err);
    const text = plain(term.text());
    const banner = text.indexOf("manguito-code-agency ");
    const plan = text.indexOf("Plan:");
    assert.ok(banner >= 0 && plan > banner, text);
    assert.equal(text.match(/✓/g).length, 7);
    assert.match(
      text,
      /\[7\/7\] Signing the lock and registering the workspace… ✓/,
    );
    assert.ok(term.timers.handles.every((h) => h.cleared));
  });

  test("status shows the banner above the unchanged lines", async () => {
    await world.mca(quiet);
    const term = tty();
    const result = await term.run(["status"]);
    assert.equal(result.code, 0, result.err);
    const text = plain(term.text());
    assert.ok(
      text.indexOf("manguito-code-agency ") < text.indexOf("Workspace: "),
    );
    assert.match(text, /roles 21/);
  });

  test("status still prints its banner when an overlay role is malformed", async () => {
    await world.mca(quiet);
    world.box.write("ws/.agents/overlay/roles/broken.md", "no frontmatter\n");
    const term = tty();
    const result = await term.run(["status"]);
    assert.equal(result.code, 0, result.err);
    const text = plain(term.text());
    assert.match(text, /roles 21/);
    assert.match(text, /Workspace: /);
  });

  test("NO_COLOR keeps every escape code out of the output", async () => {
    const term = tty({ NO_COLOR: "1" });
    await term.run(quiet);
    const text = term.text().split(CLEAR).join("");
    assert.doesNotMatch(text, SGR);
  });

  test("a rejected fetch ends its step with a cross and FETCH_FAILED", async () => {
    await world.mca(quiet);
    const term = tty();
    const result = await term.run(["skills", "add", catalog[0].name], {
      fetcher: fakeFetcher({ offline: true }),
    });
    assert.equal(result.code, 1);
    assert.match(
      plain(term.text()),
      new RegExp(`Fetching ${catalog[0].name}… ✗`),
    );
    assert.match(plain(term.text()), /\[FETCH_FAILED\]/);
  });
});

describe("setup for a person", () => {
  const ALL = [ENTER];
  const SHOW_FIRST = [DOWN, DOWN, ENTER];
  const NO_PATH = [DOWN, ENTER];

  async function setUp({ lists, env = {}, argv = ["init"] }) {
    const screen = screenTerminal({ lists });
    const result = await world.mca([...argv, "--no-third-party"], {
      ...screen.extra,
      env: { HOME: world.home, MCA_ENGINE_HOME: world.engine, ...env },
      terminal: {
        stream: screen.extra.prompt.output,
        env,
        platform: "linux",
        timers: makeTimers(),
      },
    });
    assert.equal(result.code, 0, result.err);
    return plain(result.out);
  }

  const RUNS = [
    [
      "a yes shows what was done",
      { lists: [ALL, NO_PATH] },
      [
        /1\/3 What setup will do/,
        /2\/3 Setting up/,
        /✓ Version/,
        /╭─ 3\/3 Ready/,
      ],
      [/^Changed:/m, /^Engine /m, /command\(/, /agy --agent/],
    ],
    [
      "asking to see everything keeps the long lists",
      { lists: [SHOW_FIRST, ALL, NO_PATH] },
      [/^Changed:/m, /^Engine .+ version /m, /agy --agent/],
      [/2\/3 Setting up/],
    ],
  ];
  for (const [name, options, shown, hidden] of RUNS) {
    test(name, async () => {
      const text = await setUp(options);
      for (const pattern of shown) assert.match(text, pattern);
      for (const pattern of hidden) assert.doesNotMatch(text, pattern);
    });
  }

  test("--yes prints no block", async () => {
    const text = await setUp({ lists: [NO_PATH], argv: ["init", "--yes"] });
    assert.match(text, /^Changed:/m);
    assert.doesNotMatch(text, /Setting up|╭/);
  });
});

describe("what a person is told", () => {
  const ALL = [ENTER];
  const NO_PATH = [DOWN, ENTER];
  const STOP = [DOWN, DOWN, DOWN, ENTER];
  const PLAIN = /Screen reader\? .*MCA_PLAIN=1/;

  async function setUp({ lists = [ALL, NO_PATH], argv = [], env = {} } = {}) {
    const screen = screenTerminal({ lists });
    const result = await world.mca(["init", ...argv], {
      ...screen.extra,
      fetcher: fakeFetcher({ files: catalogFiles() }),
      env: { HOME: world.home, MCA_ENGINE_HOME: world.engine, ...env },
      terminal: {
        stream: screen.extra.prompt.output,
        env,
        platform: "linux",
        timers: makeTimers(),
      },
    });
    return { ...result, text: plain(result.out) };
  }

  test("the plain mode is named before the drawing", async () => {
    const { text } = await setUp({ argv: ["--no-third-party"] });
    assert.ok(text.search(PLAIN) >= 0, text);
    assert.ok(text.search(PLAIN) < text.indexOf("manguito-code-agency "));
  });

  test("the plain mode is not named when it is on", async () => {
    const run = await setUp({
      argv: ["--no-third-party"],
      env: { MCA_PLAIN: "1" },
      lists: [],
    });
    assert.doesNotMatch(run.text, PLAIN);
  });

  test("stopping reads as a choice, not an error", async () => {
    const run = await setUp({ argv: ["--no-third-party"], lists: [STOP] });
    assert.equal(run.code, 1);
    assert.equal(run.err.trim(), "Stopped. Nothing was changed.");
  });

  const WRITTEN = [
    [
      "a settings file with comments",
      [],
      "{ // mine\n}\n",
      [/Check these[^]+Setting up/, /Skipped|settings\.json/],
      [/✓ Permissions/, /✓ Status line/, /folder trust prompt/],
    ],
    [
      "Antigravity only",
      ["--harness", "antigravity"],
      null,
      [/Antigravity keeps its own allow rules/],
      [/✓ Permissions/, /✓ Status line/, /folder trust prompt/, /Check these/],
    ],
    [
      "Claude Code",
      [],
      null,
      [/✓ Permissions +\d+ commands allowed in Claude Code/],
      [/Check these/],
    ],
  ];
  for (const [name, argv, settings, shown, hidden] of WRITTEN) {
    test(`ticks only what was written: ${name}`, async () => {
      if (settings !== null) {
        world.box.write("ws/.claude/settings.json", settings);
      }
      const { text } = await setUp({ argv: [...argv, "--no-third-party"] });
      for (const pattern of shown) assert.match(text, pattern);
      for (const pattern of hidden) assert.doesNotMatch(text, pattern);
    });
  }

  test("yes to all leaves no loose helper script lines", async () => {
    writeWebRepo(world.box, "web");
    const run = await setUp();
    assert.equal(run.code, 0, run.err);
    assert.match(
      run.text,
      /✓ Helper scripts +on: design-taste-frontend, impeccable/,
    );
    assert.match(run.text, /kit skills and \d+ extra/);
    assert.doesNotMatch(run.text, /yes \(all\)|helper scripts allowed/);
    const said = run.text.replace(/[\s│]+/g, " ");
    assert.equal(said.match(/sends telemetry/g)?.length, 1);
  });

  test("upgrade names each workspace before its report", async () => {
    await world.mca(quiet);
    const second = world.addWorkspace("ws2");
    await world.mca([...quiet, "--workspace", second]);
    const term = tty({}, "linux", 500);
    const result = await term.run(["upgrade"], {
      packageRoot: clonePackage(world.box, {
        version: "9.9.9",
        lists: [repoRelease],
      }),
    });
    assert.equal(result.code, 0, result.err);
    const text = plain(term.text());
    for (const ws of [world.ws, second]) {
      assert.ok(text.includes(`Workspace ${ws}:\n`), text);
    }
  });
});

describe("update", () => {
  test("shows a check mark per step and asks without a spinner on the line", async () => {
    await world.mca(quiet);
    const term = tty();
    const seen = [];
    const result = await term.run(["update"], {
      fetcher: fakeFetcher({ files: catalogFiles() }),
      confirm: async () => {
        seen.push(term.timers.handles.some((h) => !h.cleared));
        return true;
      },
    });
    assert.equal(result.code, 0, result.err);
    const text = plain(term.text());
    assert.match(text, /Installing diagram-design… ✓/);
    assert.match(text, /Syncing .+… ✓/);
    assert.deepEqual(seen, [false]);
    assert.ok(term.timers.handles.every((h) => h.cleared));
  });
});

describe("TTY upgrade, rollback and update --all", () => {
  const upgraded = () =>
    world.mca(["upgrade"], {
      packageRoot: clonePackage(world.box, {
        version: "9.9.9",
        lists: [repoRelease],
      }),
    });

  const checked = [
    [
      "upgrade",
      async () => {},
      ["upgrade"],
      {},
      [/\[1\/2\] Switching the engine to .+… ✓/, /\[2\/2\] Syncing .+… ✓/],
    ],
    [
      "upgrade --rollback",
      upgraded,
      ["upgrade", "--rollback"],
      {},
      [/\[1\/2\] Switching the engine to .+… ✓/, /\[2\/2\] Syncing .+… ✓/],
    ],
    [
      "update --all",
      async () => {
        const second = world.addWorkspace("ws2");
        await world.mca([...quiet, "--workspace", second]);
      },
      ["update", "--all", "--yes"],
      { fetcher: fakeFetcher({ files: catalogFiles() }) },
      [
        /Switching the engine to .+… ✓/,
        /Syncing .+[\\/]ws… ✓/,
        /Syncing .+[\\/]ws2… ✓/,
        /Installing diagram-design… ✓/,
      ],
    ],
  ];

  for (const [name, prepare, argv, extra, patterns] of checked) {
    test(`${name} shows a check mark per step and leaves no timer running`, async () => {
      await world.mca(quiet);
      await prepare();
      const term = tty({}, "linux", 500);
      const result = await term.run(argv, extra);
      assert.equal(result.code, 0, result.err);
      const text = plain(term.text());
      for (const pattern of patterns) assert.match(text, pattern);
      assert.ok(term.timers.handles.every((h) => h.cleared));
    });
  }

  test("on Windows a terminal gets ASCII glyphs and no braille or check marks", async () => {
    const term = tty({}, "win32");
    const result = await term.run(quiet);
    assert.equal(result.code, 0, result.err);
    const text = plain(term.text());
    assert.match(
      text,
      /\[7\/7\] Signing the lock and registering the workspace\.\.\. ok/,
    );
    assert.doesNotMatch(text, /[✓✗…⠋⠙⠹]/);
    assert.ok(term.timers.handles.every((h) => h.cleared));
  });
});

describe("skills update", () => {
  const newer = (name) => ({
    ...catalogFiles([[`evil${ESC}[2K${name}.md`, "x"]]),
  });

  async function installed() {
    writeExpoApp(world.box);
    await world.mca(["init", "--yes"], {
      fetcher: fakeFetcher({ files: catalogFiles() }),
    });
  }

  test("a question is never asked on a spinner line", async () => {
    await installed();
    const term = tty();
    const seen = [];
    await term.run(["skills", "update", "gestures"], {
      fetcher: fakeFetcher({
        files: newer("a"),
        heads: { "emilkowalski/skills": SHA_B },
      }),
      confirm: async () => {
        seen.push({
          lastWrite: term.writes.at(-1),
          running: term.timers.handles.some((h) => !h.cleared),
        });
        return false;
      },
    });
    assert.equal(seen.length, 1);
    assert.equal(seen[0].lastWrite, CLEAR);
    assert.equal(seen[0].running, false);
  });

  const unsafeNames = [
    ["a terminal escape", `evil${ESC}[2K`],
    ["a bidi override", "evil\u202egnp."],
    ["a bidi isolate", "evil\u2066"],
  ];

  for (const [label, name] of unsafeNames) {
    test(`upstream file names with ${label} are shown clean and refused`, async () => {
      await installed();
      const result = await world.mca(
        ["skills", "update", "gestures", "--yes"],
        {
          fetcher: fakeFetcher({
            files: catalogFiles([[`${name}.md`, "x"]]),
            heads: { "emilkowalski/skills": SHA_B },
          }),
        },
      );
      assert.equal(result.code, 1);
      assert.doesNotMatch(
        result.out + result.err,
        /[\u202a-\u202e\u2066-\u2069]/,
      );
      assert.doesNotMatch(result.out + result.err, new RegExp(ESC));
      assert.match(result.err, /Unsafe file path in skill/);
    });
  }
});

describe("the readline question", () => {
  test("is printed without bidi controls or escapes", async () => {
    const escapes = onWindows ? "" : `${ESC}[2K`;
    const bidi = makeWorld({ workspace: `ws‮${escapes}` });
    await bidi.mca(quiet);
    const input = new PassThrough();
    const output = new PassThrough();
    const shown = [];
    output.on("data", (chunk) => shown.push(chunk.toString()));
    input.end("n\n");
    const result = await bidi.mca(["uninstall"], {
      confirm: undefined,
      interactive: true,
      prompt: { input, output },
    });
    assert.equal(result.code, 1, result.err);
    const text = shown.join("");
    assert.match(text, /Uninstall from .+ \[y\/N\] /);
    assert.doesNotMatch(text, /[‪-‮⁦-⁩]/);
    assert.doesNotMatch(text, new RegExp(ESC));
    bidi.cleanup();
  });
  const UNINSTALL_ROWS = [
    ["a", 1],
    ["all", 1],
    ["x", 1],
    ["", 1],
    ["y", 0],
    ["YES", 0],
  ];

  for (const [reply, code] of UNINSTALL_ROWS) {
    test(`a question without a kind reads [y/N] and answers ${JSON.stringify(reply)} with exit ${code}`, async () => {
      const world = makeWorld();
      await world.mca(quiet);
      const prompt = scriptedPrompt([reply]);
      const result = await world.mca(["uninstall"], prompt.extra);
      assert.equal(result.code, code, result.err);
      assert.match(prompt.questions[0], /Uninstall from .+ \[y\/N\]$/);
      world.cleanup();
    });
  }
});
