import { afterEach, beforeEach, describe, mock, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, rmSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { clearInterval, setImmediate, setInterval } from "node:timers";
import { SIGNED_IN, fakeSpawn } from "../helpers/fake-spawn.mjs";
import { ESC, makeTimers } from "../helpers/fake-terminal.mjs";
import { gitIn } from "../helpers/git-world.mjs";
import {
  catalogFetcher,
  clonePackage,
  readAnswer,
  snapshotTree,
  writeWebRepo,
} from "../helpers/mca-fixture.mjs";
import { posixOnly } from "../helpers/platform.mjs";
import {
  ORG,
  makePluginWorld,
  manifestOf,
} from "../helpers/plugin-fixture.mjs";
import { DOWN, ENTER, screenTerminal } from "../helpers/screen-terminal.mjs";

const UP = `${ESC}[A`;
const INIT = ["init"];
const PICK = {
  all: [ENTER],
  parts: [DOWN, ENTER],
  show: [DOWN, DOWN, ENTER],
  stop: [DOWN, DOWN, DOWN, ENTER],
};
const AGENT = { CLAUDE_CODE_SESSION_ID: "x" };
const SUMMARY = /What setup will do/;
const SETUP = /Set this up\?/;
const PATH_QUESTION = /Add mca to your PATH/;
const PERMISSIONS = /Run these commands without asking\?/;
const BRANCH = /pull requests of shop-api go\?/;
const AGENTS_AT_ONCE = /How many agents/;
const NO = [DOWN, ENTER];
const REST = [DOWN, DOWN, ENTER];
const DETAILS = [DOWN, DOWN, DOWN, ENTER];
const byScreen = (answers) => (screen) =>
  answers.find(([wanted]) => wanted.test(screen))?.[1];
const OUTSIDE = "acme/mca-plugin-outside";
const RECOMMENDED = ["code-intel", "tracker"];
const HOME_FILES = [".local/bin/mca", ".zshrc"];

let world;
let saved;

function addRepo(name, branches = []) {
  const bare = world.box.mkdir("origins", name);
  gitIn(bare, "init", "-q", "--bare", "-b", "main");
  gitIn(world.ws, "clone", "-q", bare, name);
  const repo = world.box.path("ws", name);
  gitIn(repo, "commit", "-q", "--allow-empty", "-m", "chore: init");
  for (const branch of ["main", ...branches]) {
    gitIn(repo, "push", "-q", "origin", `HEAD:${branch}`);
  }
  gitIn(repo, "remote", "set-head", "origin", "main");
  return repo;
}

function publish(
  name,
  extra = {},
  fullName = `${ORG}/mca-plugin-${name}`,
  files,
) {
  world.publish(fullName, {
    files,
    manifest: manifestOf(name, {
      recommend: { tool: "gh" },
      contributes: {
        connectors: [
          {
            name: `${name}-http`,
            type: "http",
            url: "https://mcp.example.com/mcp",
          },
        ],
      },
      ...extra,
    }),
  });
}

function setUpScene() {
  saved = { HOME: process.env.HOME, SSH: process.env.GIT_SSH_COMMAND };
  world = makePluginWorld();
  process.env.HOME = world.home;
  for (const name of ["alpha", "beta"]) {
    rmSync(world.box.path("ws", name), { recursive: true });
  }
  addRepo("shop-api", ["develop"]);
  addRepo("shop-web");
  publish("code-intel");
  publish("tracker");
}

function tearDownScene() {
  mock.timers.reset();
  syncBuiltinESMExports();
  process.env.HOME = saved.HOME;
  if (saved.SSH === undefined) delete process.env.GIT_SSH_COMMAND;
  else process.env.GIT_SSH_COMMAND = saved.SSH;
  world.dispose();
}

function answering({ how = "all", lists, pick, reply = () => undefined } = {}) {
  return screenTerminal({
    lists: lists ?? [PICK[how]],
    pick,
    reply: (question) => reply(question) ?? "",
  });
}

function mca(argv, term, { env = {}, ...extra } = {}) {
  return world.cli(argv, {
    env: { ...world.env, HOME: world.home, SHELL: "/bin/zsh", ...env },
    fetch: world.listing,
    fetcher: { ...world.fetcher, fetch: catalogFetcher().fetch },
    spawn: fakeSpawn(SIGNED_IN),
    platform: "linux",
    pathOptions: { pathEnv: world.bin, managedDirs: [] },
    ...term?.extra,
    ...extra,
  });
}

async function guided(options, argv = INIT, extra = {}) {
  const term = answering(options);
  const done = await mca(argv, term, extra);
  return { ...done, term, asked: asked(term) };
}

const asked = (term) => term.log.length;
const oneLine = (text) => text.replace(/[\s│]+/g, " ");
const installed = () =>
  world
    .plugins()
    .map((item) => item.name)
    .sort();
const kit = () => world.json(".agents/kit.json");
const bases = () => kit().rules?.git?.pr?.baseByRepo;
const settings = () => world.json(".claude/settings.json");
const homeFiles = () =>
  HOME_FILES.filter((rel) => existsSync(join(world.home, rel)));
const footprint = () => ({
  ws: snapshotTree(world.ws),
  engine: snapshotTree(world.engine),
  home: homeFiles(),
});

function assertNothingWritten(before) {
  assert.deepEqual(footprint(), before);
}

function assertSetUp() {
  assert.equal(kit().permissions.defaults, "on");
  assert.ok(settings().permissions.allow.length > 0);
  assert.ok(settings().statusLine);
  assert.deepEqual(bases(), { "shop-api": "develop" });
  assert.ok(world.lock().thirdParty.length > 0);
}

const setting = (key, extra) => ({
  kind: "config",
  key,
  type: "slug",
  prompt: `Which ${key}?`,
  ...extra,
});
describe("one yes in init", posixOnly("tools and shell launchers"), () => {
  beforeEach(setUpScene);
  afterEach(tearDownScene);

  describe("yes to all", () => {
    test("two questions, and everything is in place", async () => {
      writeWebRepo(world.box, "shop-web");
      const done = await guided();
      assert.equal(done.code, 0, `${done.err}\n${done.out}`);
      assert.deepEqual(done.term.questions, []);
      assert.equal(done.term.screens.length, 2);
      assert.match(done.term.screens[0], /Set this up\?/);
      assert.match(done.term.screens[1], PATH_QUESTION);
      assertSetUp();
      assert.deepEqual(installed(), RECOMMENDED);
      assert.equal(readAnswer(world, "impeccable"), "allowed");
      assert.deepEqual(homeFiles(), HOME_FILES);
    });

    const PATH_ANSWERS = [
      ["yes", [ENTER], HOME_FILES],
      ["no", [DOWN, ENTER], []],
    ];
    for (const [name, keys, files] of PATH_ANSWERS) {
      test(`mca on the PATH is still asked: ${name}`, async () => {
        const done = await guided({ lists: [PICK.all, keys] });
        assert.match(done.term.screens[1], PATH_QUESTION);
        assert.deepEqual(homeFiles(), files);
      });
    }

    const FOREIGN = [
      ["y", ["code-intel", "outside"]],
      ["", ["code-intel"]],
      ["a", ["code-intel"]],
    ];
    for (const [answer, names] of FOREIGN) {
      test(`an outside plugin is still asked, answer "${answer}"`, async () => {
        publish("outside", {}, OUTSIDE);
        const done = await guided(
          { reply: (q) => (/outside/.test(q) ? answer : undefined) },
          [...INIT, "--plugins", `code-intel,${OUTSIDE}`],
        );
        assert.equal(done.term.questions.length, 1, done.out);
        assert.match(done.term.questions[0], /outside.*\[y\/N\]$/);
        assert.deepEqual(installed(), names);
      });
    }

    const plantSettings = () =>
      world.box.write(
        "ws/.agents/kit.json",
        JSON.stringify({ schema: 1, tracker: { parkIssues: true } }),
      );
    const plantOldVersion = async () => {
      const other = world.addWorkspace("other");
      const done = await world.cli(
        ["init", "--yes", "--no-third-party", "--workspace", other],
        { packageRoot: clonePackage(world.box, { version: "0.0.5" }) },
      );
      assert.equal(done.code, 0, done.err);
    };
    const REFUSABLE = [
      [
        "settings of an unreviewed folder",
        plantSettings,
        /^Use these settings from this folder\?/,
      ],
      ["the engine's lock key", plantOldVersion, /^Replace that key now\?/],
    ];
    for (const [name, plant, question] of REFUSABLE) {
      test(`${name} is still asked, and no stops setup`, async () => {
        await plant();
        const before = footprint();
        const done = await guided({
          reply: (q) => (question.test(q) ? "n" : undefined),
        });
        assert.equal(done.code, 1);
        assert.match(done.err, /Nothing was changed/);
        assert.equal(done.term.questions.length, 1);
        assert.match(done.term.questions[0], question);
        assertNothingWritten(before);
      });
    }

    test("uninstall asks on its own, and an a is not a yes", async () => {
      await guided();
      const term = answering({ reply: () => "a" });
      const done = await mca(["uninstall"], term);
      assert.equal(done.code, 1, done.out);
      assert.match(term.questions[0], /^Uninstall from .*\[y\/N\]$/);
      assert.equal(world.exists(".agents/kit.lock.json"), true);
    });
  });

  describe("stop, escape and show", () => {
    const QUIT = [
      ["Stop, change nothing", PICK.stop],
      ["Esc", [ESC]],
      ["q", ["q"]],
    ];
    for (const [name, keys] of QUIT) {
      test(`${name} changes nothing`, async () => {
        const before = footprint();
        const done = await guided({ lists: [keys] });
        assert.equal(done.code, 1);
        assert.match(done.err, /Nothing was changed/);
        assert.equal(done.asked, 1);
        assertNothingWritten(before);
      });
    }

    const AFTER_SHOW = [
      ["stop", PICK.stop, 1],
      ["all", PICK.all, 0],
    ];
    for (const [name, second, code] of AFTER_SHOW) {
      test(`show prints the files and rules, asks again, then ${name}`, async () => {
        const done = await guided({ lists: [PICK.show, second] });
        assert.equal(done.code, code, done.err);
        assert.match(done.term.screens[1], /Set this up\?/);
        assert.match(done.out, /\.claude\/settings\.json/);
        assert.match(done.out, /kit: node \.agents\/core/);
        assert.match(done.out, /Plugins to add:\n {2}code-intel/);
        assert.match(done.out, /connector tracker-http: https:/);
        assert.equal(world.exists(".agents/kit.lock.json"), code === 0);
      });
    }
  });

  describe("part by part", () => {
    const BRANCHES = [
      ["another branch", [UP, ENTER], { "shop-api": "main" }],
      ["ask me later", [DOWN, ENTER], {}],
    ];
    const AGENTS = [
      ["more agents", [DOWN, ENTER], true],
      ["the same number", [ENTER], false],
    ];
    for (const [branchName, branchKeys, wanted] of BRANCHES) {
      for (const [agentName, agentKeys, changed] of AGENTS) {
        test(`saves ${branchName} and ${agentName}`, async () => {
          const done = await guided({
            pick: byScreen([
              [SETUP, PICK.parts],
              [PERMISSIONS, NO],
              [BRANCH, branchKeys],
              [AGENTS_AT_ONCE, agentKeys],
            ]),
          });
          assert.equal(done.code, 0, `${done.err}\n${done.out}`);
          assert.match(done.term.screens[1], /Step 1 of 5: Run these/);
          assert.match(done.term.screens[4], /Step 4 of 5: Where do pull/);
          assert.deepEqual(bases(), wanted);
          const usual = Number(/Up to (\d+) at once/.exec(done.out)[1]);
          const max = kit().rules?.workflow?.maxAgents;
          if (changed) assert.ok(max > usual, `${max} > ${usual}`);
          else assert.equal(max, usual);
          assert.equal(kit().permissions.defaults, "off");
          assert.ok(world.lock().thirdParty.length > 0);
        });
      }
    }

    test("a no to the extra skills installs none", async () => {
      const done = await guided({
        pick: byScreen([
          [SETUP, PICK.parts],
          [/extra skills?\?/, NO],
        ]),
      });
      assert.equal(done.code, 0, done.err);
      assert.deepEqual(world.lock().thirdParty ?? [], []);
    });

    test("yes to all the rest asks no other part", async () => {
      const done = await guided({
        pick: byScreen([
          [SETUP, PICK.parts],
          [PERMISSIONS, REST],
        ]),
      });
      assert.equal(done.code, 0, done.err);
      const asked = done.term.screens.filter((text) => /Step \d/.test(text));
      assert.equal(asked.length, 1);
      assertSetUp();
    });

    test("the details are shown first, then the part is asked again", async () => {
      let times = 0;
      const done = await guided({
        pick: (screen) => {
          if (SETUP.test(screen)) return PICK.parts;
          if (!PERMISSIONS.test(screen)) return undefined;
          times += 1;
          return times === 1 ? DETAILS : NO;
        },
      });
      assert.equal(done.code, 0, done.err);
      assert.equal(times, 2);
      assert.match(done.out, /kit: node \.agents\/core/);
      assert.equal(kit().permissions.defaults, "off");
    });

    const HELPERS = [
      ["yes", [ENTER], "allowed"],
      ["no", NO, "refused"],
    ];
    for (const [name, keys, answer] of HELPERS) {
      test(`the helper scripts are asked with their facts: ${name}`, async () => {
        writeWebRepo(world.box, "shop-web");
        const done = await guided({
          pick: byScreen([
            [SETUP, PICK.parts],
            [/helper scripts\?/, keys],
          ]),
        });
        assert.equal(done.code, 0, done.err);
        const shown = done.term.screens.find((text) =>
          text.includes("helper scripts?"),
        );
        assert.match(oneLine(shown), /impeccable/);
        assert.equal(readAnswer(world, "impeccable"), answer);
      });
    }
  });

  describe("without a person", () => {
    const MODES = [
      ["an agent session", INIT, { env: AGENT }, "a", 1],
      ["no terminal", INIT, { interactive: false }, "a", 1],
      ["--yes", [...INIT, "--yes"], {}, "a", 0],
      ["--dry-run", [...INIT, "--dry-run"], {}, "a", 0],
    ];
    for (const [name, argv, extra, answer, code] of MODES) {
      test(`${name} never sees the summary and never gets an all`, async () => {
        const before = footprint();
        const done = await guided({ reply: () => answer }, argv, extra);
        assert.equal(done.code, code, `${done.err}\n${done.out}`);
        assert.doesNotMatch(done.out, SUMMARY);
        assert.doesNotMatch(done.out, /\(all\)/);
        assert.ok(done.term.screens.every((s) => !/Set this up/.test(s)));
        assert.ok(done.term.questions.every((q) => !q.includes("/a]")));
        assert.deepEqual(homeFiles(), []);
        if (argv.includes("--yes")) assert.equal(done.asked, 0);
        else assertNothingWritten(before);
      });
    }

    test("an agent is never asked for the permissions", async () => {
      const done = await guided(
        { reply: (q) => (/Apply this plan/.test(q) ? "y" : "a") },
        [...INIT, "--no-plugins", "--statusline", "off"],
        { env: AGENT },
      );
      assert.equal(done.code, 0, done.err);
      assert.ok(!done.term.questions.some((q) => PERMISSIONS.test(q)));
      assert.match(done.out, /permissions are not answered/);
      assert.equal(kit().permissions, undefined);
      assert.deepEqual(bases(), {});
    });
  });

  describe("a plugin or a remote that lets setup down", () => {
    const CHANGES = [
      ["a manifest", { description: "Something else now" }],
      ["a moved tag, same manifest", { files: { "extra.txt": "new\n" } }],
    ];
    for (const [name, change] of CHANGES) {
      test(`${name} changed after the summary is left out`, async () => {
        await changedAfterSummary(change);
      });
    }

    async function changedAfterSummary({ files, ...extra }) {
      const term = answering();
      const { write } = term.extra.prompt.output;
      let changed = false;
      term.extra.prompt.output.write = (text) => {
        if (!changed && text.includes("Set this up?")) {
          changed = true;
          publish("code-intel", extra, undefined, files);
        }
        return write(text);
      };
      const done = await mca(INIT, term);
      assert.match(
        done.out,
        /Left out code-intel: it changed after the summary was shown/,
      );
      assert.deepEqual(installed(), ["tracker"]);
      assertSetUp();
      assert.deepEqual(homeFiles(), HOME_FILES);
      assert.match(done.out, /mca settings: change any answer/);
      assert.equal(done.code, 1);
    }

    function fakeClock() {
      mock.timers.enable({ apis: ["setTimeout"] });
      syncBuiltinESMExports();
      return (ms) => {
        mock.timers.tick(ms);
        mock.timers.reset();
        syncBuiltinESMExports();
      };
    }

    test("a plugin list that never answers does not hold setup up", async () => {
      const tick = fakeClock();
      let stopped = false;
      const fetch = (url, options) => {
        if (!new URL(url).pathname.startsWith("/orgs/")) {
          return world.listing(url);
        }
        options.signal.addEventListener("abort", () => {
          stopped = true;
        });
        setImmediate(tick, 8_000);
        return new Promise(() => {});
      };
      const done = await guided({}, INIT, { fetch });
      assert.equal(done.code, 0, `${done.err}\n${done.out}`);
      assert.equal(stopped, true);
      assert.match(done.out, /list not reachable; add later: mca plugin/);
      assert.deepEqual(installed(), []);
      assertSetUp();
    });

    const apiRemote = (...args) =>
      gitIn(world.box.path("ws", "shop-api"), "remote", ...args);
    const REMOTES = [
      [
        "a missing remote",
        () => apiRemote("set-url", "origin", world.box.path("gone")),
        /shop-api: asked at your first pull request \(remote not reached\)/,
      ],
      [
        "no remote at all",
        () => apiRemote("remove", "origin"),
        /shop-api: no remote/,
      ],
    ];
    for (const [name, breakIt, line] of REMOTES) {
      test(`${name} saves no branch and setup finishes`, async () => {
        breakIt();
        const done = await guided();
        assert.equal(done.code, 0, `${done.err}\n${done.out}`);
        assert.match(oneLine(done.out), line);
        assert.deepEqual(bases(), {});
      });
    }

    test("a remote that never answers is given up on", async () => {
      const marker = world.box.path("ssh-started");
      apiRemote("set-url", "origin", "ssh://host.invalid/shop-api.git");
      gitIn(world.box.path("ws", "shop-web"), "remote", "remove", "origin");
      process.env.GIT_SSH_COMMAND = `touch '${marker}'; sleep 60; true`;
      const tick = fakeClock();
      const poll = setInterval(() => {
        if (!existsSync(marker)) return;
        clearInterval(poll);
        tick(4_000);
      }, 10);
      const started = Date.now();
      try {
        const done = await guided();
        assert.equal(done.code, 0, `${done.err}\n${done.out}`);
        assert.match(
          oneLine(done.out),
          /shop-api: asked at.*\(remote not reached\)/,
        );
        assert.deepEqual(bases(), {});
        assert.ok(Date.now() - started < 30_000);
      } finally {
        clearInterval(poll);
      }
    });
  });

  describe("yes to all the rest at one part", () => {
    const AT = [
      ["permissions", PERMISSIONS],
      ["the extra skills", /extra skills?\?/],
    ];
    for (const [name, at] of AT) {
      test(`at ${name} covers the rest of that run only`, async () => {
        writeWebRepo(world.box, "shop-web");
        const pick = byScreen([
          [SETUP, PICK.parts],
          [at, REST],
        ]);
        const done = await guided({ pick });
        assert.equal(done.code, 0, `${done.err}\n${done.out}`);
        const from = done.term.screens.findIndex((text) => at.test(text));
        assert.equal(done.term.screens.length, from + 2);
        assert.deepEqual(done.term.questions, []);
        assert.match(done.term.screens.at(-1), PATH_QUESTION);
        assert.deepEqual(installed(), RECOMMENDED);
        assert.equal(readAnswer(world, "impeccable"), "allowed");

        const other = world.addWorkspace("next");
        const again = await guided({ how: "parts" }, [
          ...INIT,
          "--workspace",
          other,
          "--no-plugins",
        ]);
        for (const [, part] of AT) {
          assert.ok(again.term.screens.some((text) => part.test(text)));
        }
      });
    }
  });

  const needs = [
    { kind: "tool", name: "gh", versionArg: "--version", min: "2.0" },
    { kind: "auth", name: "gh sign-in", check: ["gh", "auth", "status"] },
  ];
  const withSetup = (name, requires) =>
    world.publish(`${ORG}/mca-plugin-${name}`, {
      manifest: manifestOf(name, {
        recommend: { tool: "gh" },
        requires,
        contributes: { commands: { setup: "bin/setup.mjs" } },
        afterInstall: "setup",
      }),
      files: { "bin/setup.mjs": "export {};\n" },
    });

  describe("what the summary says", () => {
    const SETTINGS = [
      setting("engine", {
        type: "choice",
        choices: ["graph", "both"],
        default: "graph",
      }),
      setting("topic", { generate: true }),
      setting("team"),
    ];
    const GIVEN = [
      ["nothing given", [], "engine: graph, a random topic, asks you for team"],
      [
        "values given",
        ["tracker.engine=both", "tracker.topic=secret", "tracker.team=core"],
        "engine: both, your own topic, your own team",
      ],
    ];
    for (const [name, flags, said] of GIVEN) {
      test(`settings, needs, its own setup and the files: ${name}`, async () => {
        withSetup("tracker", [needs[0], ...SETTINGS]);
        const done = await guided({ lists: [PICK.stop] }, [
          ...INIT,
          ...flags.flatMap((value) => ["--plugin-config", value]),
        ]);
        const text = oneLine(done.out);
        assert.ok(
          text.includes(
            `tracker (MIT): has scripts, needs gh 2.0 or newer, ${said}, runs its own setup`,
          ),
          text,
        );
        assert.doesNotMatch(text, /secret|needs setting/);
        assert.match(
          text,
          /Files AGENTS\.md, \.agents\/, CLAUDE\.md, \.claude\/, \.mcp\.json in this folder the kit itself in/,
        );
      });
    }

    test("setup writes what the Files row names, and no more", async () => {
      const done = await guided();
      const written = readdirSync(world.ws).filter(
        (name) => !name.startsWith("shop-"),
      );
      assert.deepEqual(written.sort(), [
        ".agents",
        ".claude",
        ".mcp.json",
        "AGENTS.md",
        "CLAUDE.md",
      ]);
      assert.match(oneLine(done.out), /Files .*\.mcp\.json.* in this folder/);
    });

    test("a second init names what is installed and what you declined", async () => {
      const done = await guided({
        pick: byScreen([
          [SETUP, PICK.parts],
          [/tick what you want/, [" ", ENTER]],
        ]),
      });
      assert.deepEqual(installed(), ["tracker"], done.out);
      const again = await guided({ lists: [PICK.stop] });
      const text = oneLine(again.out);
      assert.match(text, /already installed: tracker/);
      assert.match(text, /left out, you said no before: code-intel/);
      assert.doesNotMatch(text, /none recommended/);
    });
  });

  describe("settings that came with the folder", () => {
    const plant = (extra) =>
      world.box.write(
        "ws/.agents/kit.json",
        JSON.stringify({ schema: 1, ...extra }),
      );
    const QUIET_SETTINGS = [
      [
        "a base branch",
        { rules: { git: { pr: { base: "release-x" } } } },
        /\[setting\] rules\.git\.pr\.base = "release-x"/,
      ],
      [
        "an agent limit",
        { rules: { workflow: { maxAgents: 2 } } },
        /\[setting\] rules\.workflow\.maxAgents = 2/,
      ],
    ];
    const TRUST = /^Use these settings from this folder\? \[y\/N\]$/;
    for (const [name, extra, listed] of QUIET_SETTINGS) {
      test(`${name}: listed and asked after yes to all, enter stops`, async () => {
        writeWebRepo(world.box, "shop-web");
        plant(extra);
        const before = footprint();
        const done = await guided();
        assert.equal(done.code, 1, done.out);
        assert.match(done.out, listed);
        assert.equal(done.term.questions.length, 1);
        assert.match(done.term.questions[0], TRUST);
        assertNothingWritten(before);
        assert.equal(readAnswer(world, "impeccable"), "missing");
      });

      test(`${name}: kept after a y, and not asked again`, async () => {
        plant(extra);
        const done = await guided({
          reply: (q) => (TRUST.test(q) ? "y" : undefined),
        });
        assert.equal(done.code, 0, `${done.err}\n${done.out}`);
        const again = await guided();
        assert.equal(again.code, 0, `${again.err}\n${again.out}`);
        assert.deepEqual(again.term.questions, []);
      });
    }

    test("a second init after a declined plugin asks nothing new", async () => {
      await guided({ lists: [PICK.parts, [ENTER], [ENTER], [" ", ENTER]] });
      const again = await guided();
      assert.equal(again.code, 0, `${again.err}\n${again.out}`);
      assert.deepEqual(again.term.questions, []);
    });
  });

  describe("what the summary promises", () => {
    const CASES = [
      ["Claude Code on", [], /commands run without asking in Claude Code/],
      [
        "Antigravity only",
        ["--harness", "antigravity"],
        /Permissions Antigravity keeps its own allow rules; see mca permissions/,
      ],
    ];
    for (const [name, flags, permissions] of CASES) {
      test(`${name}: permissions and helper scripts`, async () => {
        writeWebRepo(world.box, "shop-web");
        const done = await guided({ lists: [PICK.stop] }, [...INIT, ...flags]);
        const text = oneLine(done.out);
        assert.match(text, permissions);
        assert.match(text, /Helper scripts Yes to all turns these on: /);
      });
    }
  });

  describe("a long summary", () => {
    const REPOS = Array.from({ length: 9 }, (_, at) => `extra-${at + 1}`);
    const LONG = `aaa\u200b\u2060-${"y".repeat(80)}`;

    function crowd() {
      for (const name of [LONG, ...REPOS]) addRepo(name);
    }

    test("caps the rows, shortens names and drops unseen characters", async () => {
      crowd();
      const done = await guided({ lists: [PICK.stop] });
      const text = oneLine(done.out);
      assert.match(text, /and 6 more/);
      assert.doesNotMatch(text, /[\u200b\u2060]|y{41}|shop-web to/);
      assert.match(text, /aaa-y+\.\.\./);
    });

    test("show every file first lists all of it", async () => {
      crowd();
      const done = await guided({ lists: [PICK.show, PICK.stop] });
      for (const name of [...REPOS, "shop-web", "y".repeat(80)]) {
        assert.ok(done.out.includes(`${name} to main`), name);
      }
    });
  });

  describe("what a person reads after the yes", () => {
    const LOOSE = [
      /will use:/,
      /^Installed /m,
      /Start a new chat in your agent/,
      /^Added /m,
      /^For this terminal/m,
      /^Open a new terminal/m,
    ];

    const dressed = async () => {
      const term = answering({ lists: [PICK.all, [ENTER]] });
      const done = await mca(INIT, term, {
        terminal: {
          stream: term.extra.prompt.output,
          env: { NO_COLOR: "1" },
          platform: "linux",
          timers: makeTimers(),
        },
      });
      assert.equal(done.code, 0, `${done.err}\n${done.out}`);
      for (const pattern of LOOSE) assert.doesNotMatch(done.out, pattern);
      return done;
    };

    test("phone pings are part of their plugin's row", async () => {
      publish(
        "pings",
        { provides: { notify: { script: "bin/send.mjs", jobs: ["send"] } } },
        undefined,
        { "bin/send.mjs": "export {};\n" },
      );
      const done = await dressed();
      assert.doesNotMatch(done.out, /(Installing it turns|Turned) on phone/);
      assert.match(oneLine(done.out), /pings installed \S+ phone pings on /);
      assert.equal(kit().gates.notify.enabled, true);
    });

    test("one row per plugin, the random topic in it, mca in its own box", async () => {
      publish("tracker", {
        requires: [setting("topic", { generate: true })],
      });
      const done = await dressed();
      const text = oneLine(done.out);
      assert.match(
        text,
        /tracker installed \S+ topic: mca-[a-hj-km-np-z2-9]{20} /,
      );
      assert.match(text, /The mca command/);
      assert.ok(
        done.out.includes('export PATH="$PATH:$HOME/.local/bin"'),
        done.out,
      );
      assert.deepEqual(text.match(/\d\/\d(?= [A-Z])/g), ["1/3", "2/3", "3/3"]);
    });

    test("--yes keeps the plain lines", async () => {
      const done = await guided({}, [...INIT, "--yes", "--path", "on"]);
      assert.match(done.out, /^Installed tracker /m);
      assert.match(done.out, /^Start a new chat in your agent/m);
      assert.match(done.out, /^Added /m);
      assert.doesNotMatch(done.out, /The mca command/);
    });
  });

  describe("esc and enter in part by part", () => {
    const ESCAPED = [
      ["the first part", [PICK.parts, [ESC]]],
      ["the status line", [PICK.parts, [ENTER], [ESC]]],
      ["the skills", [PICK.parts, [ENTER], [ENTER], [ESC]]],
      ["the branch picker", [PICK.parts, [ENTER], [ENTER], [ENTER], [ESC]]],
    ];
    for (const [name, lists] of ESCAPED) {
      test(`esc in ${name} stops setup with nothing changed`, async () => {
        const before = footprint();
        const done = await guided({ lists });
        assert.equal(done.code, 1, done.out);
        assert.match(done.err, /Nothing was changed/);
        assert.equal(done.term.screens.length, lists.length);
        assertNothingWritten(before);
      });
    }

    test("enter takes what the summary proposed", async () => {
      writeWebRepo(world.box, "shop-web");
      const done = await guided({ how: "parts" });
      assert.equal(done.code, 0, `${done.err}\n${done.out}`);
      assert.deepEqual(done.term.questions, []);
      assertSetUp();
      assert.deepEqual(installed(), RECOMMENDED);
    });
  });

  describe("plugins named with --plugins", () => {
    const listDown = (url) =>
      new URL(url).pathname.startsWith("/orgs/")
        ? new globalThis.Response("", { status: 500 })
        : world.listing(url);
    const named = (spec, options, extra) =>
      guided(options, [...INIT, "--plugins", spec], extra);

    test("one the list has is described and covered by yes to all", async () => {
      const done = await named("code-intel");
      assert.match(oneLine(done.out), /code-intel \(MIT\): adds connectors/);
      assert.deepEqual(done.term.questions, []);
      assert.deepEqual(installed(), ["code-intel"]);
    });

    const UNDESCRIBED = [
      ["the list is not reached", "code-intel", listDown],
      ["it is pinned to a release", "code-intel@v0.1.0", undefined],
    ];
    const ANSWERS = [
      ["n", []],
      ["", ["code-intel"]],
    ];
    for (const [why, spec, fetch] of UNDESCRIBED) {
      for (const [answer, names] of ANSWERS) {
        test(`${why}: it keeps its own question, answer "${answer}"`, async () => {
          const done = await named(
            spec,
            { reply: () => answer },
            fetch && { fetch },
          );
          assert.match(
            oneLine(done.out),
            /you will be asked after its details/,
          );
          assert.equal(done.term.questions.length, 1, done.out);
          assert.match(
            done.term.questions[0],
            /^Install code-intel.*\[Y\/n\]$/,
          );
          assert.deepEqual(installed(), names);
        });
      }
    }
  });

  describe("an update after an a", () => {
    const CHOSEN = [
      ["enter takes the list", [ENTER], RECOMMENDED],
      ["q leaves it", ["q"], []],
    ];
    for (const [name, keys, names] of CHOSEN) {
      test(`still lists new plugins: ${name}`, async () => {
        const first = await mca(
          [...INIT, "--yes", "--no-plugins"],
          answering(),
        );
        assert.equal(first.code, 0, first.err);
        const done = await guided({ lists: [keys], reply: () => "a" }, [
          "update",
        ]);
        assert.match(done.term.screens[0], /Plugins: tick what you want/);
        assert.deepEqual(installed(), names);
        const told = /connector code-intel-http connects to/.test(done.out);
        assert.equal(told, names.length > 0);
      });
    }
  });

  describe("a plugin whose needs are not met", () => {
    const signedOut = { ...SIGNED_IN, "gh auth status": { code: 1 } };
    const LEFT_OUT = [
      [
        "a missing program",
        [{ ...needs[0], name: "nothere-tool" }],
        SIGNED_IN,
        /Left out code-intel: install nothere-tool 2\.0 or newer, then run: mca plugin add code-intel/,
      ],
      [
        "no sign-in",
        needs,
        signedOut,
        /Left out code-intel: sign in \(gh sign-in\), then run: mca plugin add code-intel/,
      ],
    ];
    for (const [name, requires, answers, line] of LEFT_OUT) {
      test(`after yes to all, ${name} says what to do`, async () => {
        publish("code-intel", { requires });
        const done = await guided({}, INIT, { spawn: fakeSpawn(answers) });
        assert.match(done.out, line);
        assert.doesNotMatch(done.out, /you left out/);
        assert.deepEqual(installed(), ["tracker"]);
      });
    }

    test("stop in init says the rest is kept", async () => {
      publish("code-intel", { requires: needs });
      const done = await guided(
        {
          pick: byScreen([
            [SETUP, PICK.parts],
            [/Stop here/, [ESC]],
          ]),
        },
        INIT,
        { spawn: fakeSpawn(signedOut) },
      );
      const stop = done.term.screens.find((text) => /Stop here/.test(text));
      assert.match(stop, /Stop here, keep what is done/);
      assert.doesNotMatch(stop, /change nothing/);
    });

    test("Ctrl-C at a plugin setting keeps what was held back", async () => {
      world.box.write("ws/.claude/settings.json", "{ // mine\n}\n");
      publish("code-intel", {
        requires: [
          {
            kind: "config",
            key: "topic",
            type: "slug",
            prompt: "Which topic?",
          },
        ],
      });
      const reply = (q) => (/Which topic/.test(q) ? "\u0003" : undefined);
      const term = answering({ reply });
      const stream = term.extra.prompt.output;
      const done = await mca(INIT, term, {
        terminal: { stream, env: {}, platform: "linux", timers: makeTimers() },
      });
      assert.equal(done.code, 1);
      assert.equal(done.err.trim(), "Stopped.");
      assert.match(done.out, /Add this to \.claude\/settings\.json by hand/);
      assert.match(
        done.out,
        /The kit is set up\. Add plugins later: mca plugin/,
      );
      assert.deepEqual(installed(), []);
    });
  });

  describe("nothing of a plugin starts before the yes", () => {
    const REFUSED = [
      ["stop at the summary", { lists: [PICK.stop] }],
      [
        "no to the install question",
        {
          pick: byScreen([
            [SETUP, PICK.parts],
            [/Install code-intel/, NO],
          ]),
        },
      ],
    ];
    for (const [name, options] of REFUSED) {
      test(`init: ${name}`, async () => {
        publish("tracker", { recommend: { tool: "nothere-tool" } });
        withSetup("code-intel", needs);
        const spawn = fakeSpawn(SIGNED_IN);
        await guided(options, INIT, { spawn });
        assert.deepEqual(spawn.calls, []);
        const locked = world.exists(".agents/kit.lock.json");
        assert.deepEqual(locked ? installed() : [], []);
      });
    }

    test("init: yes to all runs nothing until it is given", async () => {
      withSetup("code-intel", needs);
      const spawn = fakeSpawn(SIGNED_IN);
      const term = answering();
      const { write } = term.extra.prompt.output;
      let early = null;
      term.extra.prompt.output.write = (text) => {
        if (text.includes("Set this up?")) early ??= spawn.calls.length;
        return write(text);
      };
      await mca(INIT, term, { spawn });
      assert.equal(early, 0);
      assert.ok(spawn.calls.length > 0);
    });
  });
});

describe("one yes and the phone-view rules", posixOnly("tools"), () => {
  beforeEach(() => {
    setUpScene();
    publish("frame-trace");
  });

  afterEach(tearDownScene);

  test("the summary says it and counts the rules; the files list names them", async () => {
    const result = await guided({ lists: [PICK.show, PICK.all] });
    const out = oneLine(result.out);
    assert.match(out, /frame-trace \(MIT\): its viewing commands run without/);
    assert.match(out, /runs without asking: Bash\(adb devices\)/);
    const [, promised] = out.match(/(\d+) read and check commands run/);
    const held = world.json(".claude/settings.json").permissions.allow;
    assert.equal(held.length, Number(promised));
    assert.ok(held.includes("Bash(adb devices -l)"));
  });
});
