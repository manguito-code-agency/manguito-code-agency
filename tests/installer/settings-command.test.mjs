import { afterEach, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sha256 } from "../../payload/core/lib/digest.mjs";
import { reviewedConfig } from "../../src/installer/settings-store.mjs";
import { gitIn, putFile } from "../helpers/git-world.mjs";
import {
  catalogFetcher,
  makeWorld,
  readAnswer,
  snapshotTree,
  writeWebRepo,
} from "../helpers/mca-fixture.mjs";
import { DOWN, ENTER, screenTerminal } from "../helpers/screen-terminal.mjs";

const AGENT = { CLAUDE_CODE_SESSION_ID: "x" };
const KIT = ".agents/kit.json";
const UP = "\u001b[A";

let world;

const env = (extra = {}) => ({
  MCA_ENGINE_HOME: world.engine,
  MCA_HOOKS_DIR: world.box.path("hooks"),
  ...extra,
});
const settings = (argv, extra = {}) =>
  world.mca(["settings", ...argv], { env: env(), ...extra });
const kit = () => world.json(KIT);
const tree = () => snapshotTree(world.ws);

async function saved(argv, extra) {
  const done = await settings(argv, extra);
  assert.equal(done.code, 0, `${done.err}\n${done.out}`);
  return done;
}

function assertReviewed() {
  assert.equal(world.lock().inputs[KIT], sha256(world.read(KIT)));
}

function handEdit(edit) {
  const config = kit();
  edit(config);
  writeFileSync(join(world.ws, KIT), `${JSON.stringify(config, null, 2)}\n`);
}

function realRepo(name, branches = []) {
  const repo = join(world.ws, name);
  const remote = world.box.path(`${name}.git`);
  rmSync(repo, { recursive: true, force: true });
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  putFile(repo, "README.md", "hello\n");
  gitIn(repo, "add", "--", "README.md");
  gitIn(repo, "commit", "-q", "-m", "chore: init");
  gitIn(repo, "remote", "add", "origin", remote);
  gitIn(repo, "push", "-q", "origin", "main");
  for (const branch of branches) {
    gitIn(repo, "push", "-q", "origin", `main:${branch}`);
  }
  return { repo, remote };
}

function onScreen(screens, extra = {}) {
  const terminal = screenTerminal({ keys: ["q"], lists: screens, ...extra });
  return { terminal, options: terminal.extra };
}

const picks = (downs) => [...Array(downs).fill(DOWN), ENTER];

describe("mca settings", () => {
  beforeEach(async () => {
    world = makeWorld();
    const done = await world.mca(["init", "--yes", "--no-third-party"], {
      env: env(),
    });
    assert.equal(done.code, 0, done.err);
  });

  test("only the bytes that were checked are used", () => {
    const session = { ws: world.ws, manifest: { inputs: world.lock().inputs } };
    assert.deepEqual(reviewedConfig(session), kit());
    const swapped = () => Buffer.from(JSON.stringify({ permissions: {} }));
    assert.throws(() => reviewedConfig(session, swapped), {
      code: "SETTINGS_UNREVIEWED",
    });
  });

  afterEach(() => world.cleanup());

  const SCRIPTED = [
    [
      ["pr-base", "develop", "--repo", "alpha"],
      (config) => config.rules.git.pr.baseByRepo,
      { alpha: "develop" },
    ],
    [["pr-base", "develop"], (config) => config.rules.git.pr.base, "develop"],
    [
      ["reviewers", "ana, bo"],
      (config) => config.rules.git.pr.reviewers,
      ["ana", "bo"],
    ],
    [["labels", "none"], (config) => config.rules.git.pr.labels, []],
    [["notify", "on"], (config) => config.gates.notify.enabled, true],
    [["permissions", "off"], (config) => config.permissions.defaults, "off"],
    [["repos", "beta"], (config) => config.workspace.repos, ["beta"]],
    [["max-agents", "6"], (config) => config.rules.workflow.maxAgents, 6],
  ];
  for (const [argv, read, expected] of SCRIPTED) {
    test(`${argv.join(" ")} saves and keeps the folder reviewed`, async () => {
      const done = await saved(argv);
      assert.match(done.out, /Saved: /);
      assert.deepEqual(read(kit()), expected);
      assertReviewed();
    });
  }

  test("status line goes on and off", async () => {
    const line = () => world.json(".claude/settings.json").statusLine;
    await saved(["statusline", "on"]);
    assert.match(line().command, /statusline/);
    await saved(["statusline", "off"]);
    assert.equal(line(), undefined);
    assertReviewed();
  });

  async function withHelpers() {
    const fetcher = catalogFetcher();
    writeWebRepo(world.box);
    const done = await world.mca(["init", "--yes"], { env: env(), fetcher });
    assert.equal(done.code, 0, done.err);
    await saved(["helpers", "off", "--skill", "impeccable"], { fetcher });
    assert.equal(readAnswer(world, "impeccable"), "refused");
    assertReviewed();
    return fetcher;
  }

  const TURN_ON = /run `mca consent impeccable allow` in your own terminal/;
  const ON_FORMS = [
    ["with the skill named", ["helpers", "on", "--skill", "impeccable"], []],
    ["with no skill named", ["helpers", "on"], []],
    ["from the menu row", [], [picks(8), [UP, ENTER], ["q"]]],
  ];
  for (const [name, argv, screens] of ON_FORMS) {
    test(`helper scripts are never turned on ${name}`, async () => {
      const fetcher = await withHelpers();
      const before = tree();
      const { options } = onScreen(screens);
      const done = await saved(argv, {
        fetcher,
        ...(screens.length > 0 ? options : {}),
      });
      assert.match(done.out, TURN_ON);
      assert.doesNotMatch(done.out, /Saved: /);
      assert.equal(readAnswer(world, "impeccable"), "refused");
      assert.deepEqual(tree(), before);
    });
  }

  const BAD = [
    ["an unknown name", ["colour", "on"]],
    ["a word that is no switch", ["notify", "maybe"]],
    ["a bad branch", ["pr-base", "a..b"]],
    ["an unknown repo", ["pr-base", "main", "--repo", "gamma"]],
    ["a label that carries a flag", ["labels", "bug --body-file .env"]],
    ["a stray flag", ["notify", "on", "--repo", "alpha"]],
    ["a repo that is not there", ["repos", "gamma"]],
    ["one agent", ["max-agents", "1"]],
    ["too many agents", ["max-agents", "17"]],
    ["a word for a number", ["max-agents", "many"]],
  ];
  for (const [name, argv] of BAD) {
    test(`${name} is usage, exit 2, nothing written`, async () => {
      const before = tree();
      const done = await settings(argv);
      assert.equal(done.code, 2, done.out);
      assert.deepEqual(tree(), before);
    });
  }

  const NOT_A_PERSON = [
    ["an agent", AGENT, {}, /this session carries/],
    [
      "no terminal",
      {},
      { interactive: false, confirm: undefined },
      /run it in your own terminal/,
    ],
  ];
  for (const [name, marks, extra, why] of NOT_A_PERSON) {
    for (const argv of [[], ["notify", "on"]]) {
      test(`${name} changes nothing with "${argv.join(" ")}"`, async () => {
        const before = tree();
        const done = await settings(argv, { env: env(marks), ...extra });
        assert.equal(done.code, 2, done.out);
        assert.match(done.err, why);
        assert.match(done.err, /Usage: mca/);
        assert.deepEqual(tree(), before);
      });
    }
  }

  for (const argv of [["notify", "on"], ["permissions", "on"], []]) {
    test(`an edit by hand is never approved by "${argv.join(" ")}"`, async () => {
      handEdit((config) => {
        config.gates.notify.command = "say done";
      });
      const before = tree();
      const done = await settings(argv);
      assert.equal(done.code, 1);
      assert.match(done.err, /Run mca init in this folder first/);
      assert.deepEqual(tree(), before);
    });
  }

  test("the menu changes a switch and asks nothing else", async () => {
    const { terminal, options } = onScreen([picks(4), picks(1)]);
    const done = await saved([], options);
    assert.match(done.out, /Saved: Phone pings = on/);
    assert.match(done.out, /No ping plugin is installed yet/);
    assert.equal(kit().gates.notify.enabled, true);
    assert.equal(terminal.screens.length, 3);
    assertReviewed();
  });

  const TYPED_NAMES = [
    ["ana, bo", /Saved: Pull request reviewers = ana, bo/, ["ana", "bo"]],
    ["@ana", /separated by commas; nothing was changed\./, []],
    ["", /^$/, []],
  ];
  for (const [typed, said, reviewers] of TYPED_NAMES) {
    test(`typing "${typed}" for reviewers in a terminal`, async () => {
      const { options } = onScreen([], { replies: [typed] });
      const done = await saved(["reviewers"], options);
      assert.match(done.out, said);
      assert.deepEqual(kit().rules.git.pr.reviewers, reviewers);
      assertReviewed();
    });
  }

  test("the branch picker lists the remote's branches and saves one", async () => {
    realRepo("alpha", ["develop"]);
    const { terminal, options } = onScreen([picks(1)]);
    await saved(["pr-base", "--repo", "alpha"], options);
    assert.match(terminal.screens[0], /main.*the remote's default/);
    assert.match(terminal.screens[0], /develop/);
    assert.deepEqual(kit().rules.git.pr.baseByRepo, { alpha: "develop" });
    assertReviewed();
  });

  const NO_ANSWER = [
    [
      "no remote",
      (repo) => gitIn(repo, "remote", "remove", "origin"),
      /alpha: this repo has no remote\./,
    ],
    [
      "a remote that is gone",
      (repo, remote) => rmSync(remote, { recursive: true }),
      /alpha: the remote could not be reached/,
    ],
    [
      "a remote address that runs a program",
      (repo) => {
        const marker = world.box.path("ran");
        gitIn(repo, "config", "protocol.ext.allow", "always");
        gitIn(repo, "remote", "set-url", "origin", `ext::touch ${marker}`);
      },
      /alpha: the remote could not be reached/,
    ],
  ];
  for (const [name, breakIt, line] of NO_ANSWER) {
    test(`${name} gives a line and saves nothing on esc`, async () => {
      const { repo, remote } = realRepo("alpha");
      breakIt(repo, remote);
      const before = tree();
      const { options } = onScreen([["q"]]);
      const done = await saved(["pr-base", "--repo", "alpha"], options);
      assert.match(done.out, line);
      assert.deepEqual(tree(), before);
      assert.equal(existsSync(world.box.path("ran")), false);
    });
  }
});
