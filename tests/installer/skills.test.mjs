import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
} from "node:fs";
import { join } from "node:path";
import {
  claudeLinkable,
  createGitFetcher,
  detectRepoStacks,
  detectStacks,
  loadCatalog,
  parseSkillSpec,
  selectAutoInstall,
  validateCommit,
  validateEntry,
  validatePath,
  validateRepo,
} from "../../src/installer/skills.mjs";
import {
  SHA_A,
  SHA_B,
  catalogFiles,
  fakeFetcher,
  makeWorld,
  repoRoot,
  snapshotTree,
  writeExpoApp,
  recordAnswer,
} from "../helpers/mca-fixture.mjs";
import { onWindows, posixOnly } from "../helpers/platform.mjs";
import { scriptedPrompt } from "../helpers/scripted-prompt.mjs";
import { skillTree } from "../helpers/skill-tree.mjs";
import {
  IMPECCABLE,
  PROGRAM_FILES,
  SKILL_DIR,
  editProgramFile,
  impeccableFetcher,
  impeccableLock,
  installImpeccable,
  removedCopy,
} from "../helpers/impeccable-program.mjs";
import { clearConsent } from "../../payload/core/lib/state/program-consent.mjs";
import { assertValidLock } from "../../src/installer/lock-guard.mjs";

const catalog = JSON.parse(
  readFileSync(
    join(repoRoot, "payload", "core", "skills-catalog.json"),
    "utf8",
  ),
).skills;

let world;

beforeEach(() => {
  world = makeWorld();
});

afterEach(() => world.cleanup());

const quiet = ["init", "--yes"];
const names = (list) => list.map((entry) => entry.name).sort();

const stackCases = [
  [
    "expo dependency",
    { "package.json": { dependencies: { expo: "52" } } },
    ["expo", "ui"],
  ],
  [
    "app.json with an expo key",
    { "app.json": { expo: { name: "x" } } },
    ["expo", "ui"],
  ],
  [
    "react-native dependency",
    { "package.json": { dependencies: { "react-native": "0.76" } } },
    ["react-native", "ui"],
  ],
  [
    "expo app with react is not web",
    {
      "package.json": {
        dependencies: { expo: "52", "react-native": "0.76", react: "18" },
      },
    },
    ["expo", "react-native", "ui"],
  ],
  [
    "plain react",
    { "package.json": { dependencies: { react: "19" } } },
    ["ui", "web-ui"],
  ],
  [
    "react-dom in devDependencies",
    { "package.json": { devDependencies: { "react-dom": "19" } } },
    ["ui", "web-ui"],
  ],
  ["vue", { "package.json": { dependencies: { vue: "3" } } }, ["ui", "web-ui"]],
  [
    "svelte",
    { "package.json": { devDependencies: { svelte: "5" } } },
    ["ui", "web-ui"],
  ],
  [
    "next",
    { "package.json": { dependencies: { next: "15" } } },
    ["ui", "web-ui"],
  ],
  [
    "vite",
    { "package.json": { devDependencies: { vite: "6" } } },
    ["ui", "web-ui"],
  ],
  ["backend only", { "package.json": { dependencies: { express: "5" } } }, []],
  [
    "nested app folder",
    { "mobile/package.json": { dependencies: { expo: "52" } } },
    ["expo", "ui"],
  ],
  ["unreadable package.json", { "package.json": "{not json" }, []],
  ["no manifest at all", {}, []],
];

for (const [label, files, expected] of stackCases) {
  test(`stack detection: ${label}`, () => {
    for (const [rel, content] of Object.entries(files)) {
      world.box.write(
        `ws/alpha/${rel}`,
        typeof content === "string" ? content : JSON.stringify(content),
      );
    }
    assert.deepEqual(
      [...detectRepoStacks(join(world.ws, "alpha"))].sort(),
      expected,
    );
  });
}

test("stacks are the union over every child repo", () => {
  world.box.write(
    "ws/alpha/package.json",
    JSON.stringify({ dependencies: { expo: "52" } }),
  );
  world.box.write(
    "ws/beta/package.json",
    JSON.stringify({ dependencies: { next: "15" } }),
  );
  assert.deepEqual(detectStacks(world.ws, ["alpha", "beta"]), [
    "expo",
    "ui",
    "web-ui",
  ]);
});

test("init prints name, repo and license, then installs matching skills without prompting", async () => {
  writeExpoApp(world.box);
  const fetcher = fakeFetcher({ files: catalogFiles() });
  let prompts = 0;
  const result = await world.mca(quiet, {
    fetcher,
    confirm: async () => {
      prompts += 1;
      return true;
    },
  });
  assert.equal(result.code, 0, result.err);
  assert.equal(prompts, 0);
  assert.match(result.out, /Third-party skills to install:/);
  assert.match(
    result.out,
    /animate-expo {2}emilkowalski\/skills@82d613b2 {2}MIT/,
  );
  assert.match(
    result.out,
    /impeccable {2}pbakaus\/impeccable@c4e8ace6 {2}Apache-2\.0/,
  );
  const installed = world
    .lock()
    .thirdParty.map((s) => s.name)
    .sort();
  assert.deepEqual(
    installed,
    names(catalog.filter((entry) => entry.stacks.join() !== "web-ui")),
  );
  assert.equal(
    world.read(".agents/skills/animate-expo/SKILL.md").includes("animate-expo"),
    true,
  );
  assert.equal(
    world.read(".agents/skills/animate-expo/notes/extra.md"),
    "extra v1\n",
  );
  if (!onWindows) {
    assert.equal(
      readlinkSync(join(world.ws, ".claude", "skills", "gestures")),
      "../../.agents/skills/gestures",
    );
  }
  if (onWindows) {
    assert.match(
      result.out,
      /\.claude\/skills\/gestures.*Windows: no link permission/,
    );
  }
  const record = world.lock().thirdParty.find((s) => s.name === "gestures");
  assert.equal(record.repo, "emilkowalski/skills");
  assert.equal(record.commit, "82d613b20ae1ef6e8c1951232d8f8edabf784f95");
  assert.equal(record.license, "MIT");
  assert.deepEqual(
    record.files.filter((file) => file.startsWith(".agents/")),
    [
      ".agents/skills/gestures/SKILL.md",
      ".agents/skills/gestures/notes/extra.md",
    ],
  );
  assert.equal(record.files.includes(".claude/skills/gestures"), !onWindows);
});

for (const [platform, expected] of [
  ["win32", false],
  ["darwin", true],
  ["linux", true],
]) {
  test(`third-party skills get a claude link only where symlinks are safe: ${platform}`, () => {
    assert.equal(claudeLinkable(platform), expected);
  });
}

test("only skills whose stack matches are installed (a web repo gets the ui and web-ui skills, not the mobile ones)", async () => {
  world.box.write(
    "ws/alpha/package.json",
    JSON.stringify({ dependencies: { next: "15" } }),
  );
  const fetcher = fakeFetcher({ files: catalogFiles() });
  await world.mca(quiet, { fetcher });
  assert.deepEqual(
    world.lock().thirdParty.map((s) => s.name),
    [
      "accessibility",
      "animate",
      "animation-performance",
      "apple-design",
      "break-ui",
      "choreograph",
      "copy-editing",
      "copywriting",
      "design-taste-frontend",
      "diagram-design",
      "emil-design-eng",
      "impeccable",
      "improve-animations",
      "interrupt-ui",
      "review-animations",
      "schema",
      "seo",
      "seo-audit",
      "ui-research",
      "ux-copy",
    ],
  );
});

test("no matching stack fetches only the default skill", async () => {
  const fetcher = fakeFetcher({ files: catalogFiles() });
  const result = await world.mca(quiet, { fetcher });
  assert.deepEqual(
    fetcher.calls.fetch.map((call) => call.repo),
    ["cathrynlavery/diagram-design"],
  );
  assert.match(
    result.out,
    /diagram-design {2}cathrynlavery\/diagram-design@f2013f5e {2}MIT/,
  );
});

test("--no-third-party skips the step even when a stack matches", async () => {
  writeExpoApp(world.box);
  const fetcher = fakeFetcher({ files: catalogFiles() });
  await world.mca([...quiet, "--no-third-party"], { fetcher });
  assert.equal(fetcher.calls.fetch.length, 0);
  assert.deepEqual(world.lock().thirdParty, []);
});

test("no network: the step is skipped with a notice and init still succeeds", async () => {
  writeExpoApp(world.box);
  const fetcher = fakeFetcher({ offline: true });
  const result = await world.mca(quiet, { fetcher });
  assert.equal(result.code, 0, result.err);
  assert.match(
    result.out,
    /Note: Third-party skills skipped \(network unreachable\)/,
  );
  assert.equal(fetcher.calls.fetch.length, 1);
  assert.deepEqual(world.lock().thirdParty, []);
  assert.equal(world.exists(".agents/kit.json"), true);
});

test("a second init does not fetch again and changes nothing", async () => {
  writeExpoApp(world.box);
  const fetcher = fakeFetcher({ files: catalogFiles() });
  await world.mca(quiet, { fetcher });
  const before = snapshotTree(world.ws);
  const calls = fetcher.calls.fetch.length;
  const again = await world.mca(quiet, { fetcher });
  assert.equal(fetcher.calls.fetch.length, calls);
  assert.match(again.out, /No file changes\./);
  assert.deepEqual(snapshotTree(world.ws), before);
});

test("an existing skill of the same name that the kit did not install is skipped and reported", async () => {
  writeExpoApp(world.box);
  world.box.write("ws/.agents/skills/animate/SKILL.md", "mine");
  const fetcher = fakeFetcher({ files: catalogFiles() });
  const result = await world.mca(quiet, { fetcher });
  assert.match(
    result.out,
    /Skipped \.agents\/skills\/animate: a skill with this name already exists/,
  );
  assert.equal(world.read(".agents/skills/animate/SKILL.md"), "mine");
  assert.equal(
    world.lock().thirdParty.some((s) => s.name === "animate"),
    false,
  );
  assert.equal(
    world.lock().thirdParty.some((s) => s.name === "gestures"),
    true,
  );
});

test("a fetched folder without SKILL.md is rejected and the rest continue", async () => {
  writeExpoApp(world.box);
  const files = catalogFiles();
  files["emilkowalski/skills/skills/animate"] = [["README.md", "nope"]];
  const result = await world.mca(quiet, { fetcher: fakeFetcher({ files }) });
  assert.match(
    result.out,
    /Note: Skill animate skipped: The fetched folder has no SKILL\.md/,
  );
  assert.equal(world.exists(".agents/skills/animate"), false);
  assert.equal(world.exists(".agents/skills/gestures/SKILL.md"), true);
});

test("skills list shows pinned sha and flags a newer upstream", async () => {
  writeExpoApp(world.box);
  const fetcher = fakeFetcher({
    files: catalogFiles(),
    heads: {
      "emilkowalski/skills": SHA_B,
      "cathrynlavery/diagram-design": SHA_B,
      "pbakaus/impeccable": "c4e8ace6101d33025a047676096752e8d470cc74",
    },
  });
  await world.mca(quiet, { fetcher });
  const result = await world.mca(["skills", "list"], { fetcher });
  assert.match(
    result.out,
    /gestures {2}emilkowalski\/skills@82d613b2 {2}MIT {2}newer upstream bbbbbbbb/,
  );
  assert.match(
    result.out,
    /impeccable {2}pbakaus\/impeccable@c4e8ace6 {2}Apache-2\.0 {2}up to date/,
  );
});

test("skills list offline still lists installed skills and says the check was skipped", async () => {
  writeExpoApp(world.box);
  await world.mca(quiet, { fetcher: fakeFetcher({ files: catalogFiles() }) });
  const result = await world.mca(["skills", "list"], {
    fetcher: fakeFetcher({ offline: true }),
  });
  assert.equal(result.code, 0);
  assert.match(result.out, /gestures {2}emilkowalski\/skills@82d613b2/);
  assert.match(result.out, /upstream check skipped/);
});

test("skills list shows catalog entries that are available but not installed", async () => {
  await world.mca(quiet, { fetcher: fakeFetcher() });
  const result = await world.mca(["skills", "list"], {
    fetcher: fakeFetcher(),
  });
  assert.match(result.out, /No third-party skills installed\./);
  assert.match(
    result.out,
    /available: gestures {2}emilkowalski\/skills {2}MIT/,
  );
});

test("skills add <catalog name> installs without a prompt", async () => {
  await world.mca(quiet, { fetcher: fakeFetcher() });
  let prompts = 0;
  const result = await world.mca(["skills", "add", "gestures"], {
    fetcher: fakeFetcher({ files: catalogFiles() }),
    confirm: async () => {
      prompts += 1;
      return true;
    },
  });
  assert.equal(result.code, 0, result.err);
  assert.equal(prompts, 0);
  assert.equal(world.exists(".agents/skills/gestures/SKILL.md"), true);
  assert.equal(
    world.json(".agents/kit.json").skills.thirdParty.entries.length,
    0,
  );
});

test("skills add owner/repo/path resolves the head, asks, records a kit.json entry", async () => {
  await world.mca(quiet, { fetcher: fakeFetcher() });
  const fetcher = fakeFetcher({
    heads: { "acme/skill-pack": SHA_A },
    files: {
      "acme/skill-pack/skills/tidy": [["SKILL.md", "---\nname: tidy\n---\n"]],
    },
  });
  const asked = [];
  const declined = await world.mca(
    ["skills", "add", "acme/skill-pack/skills/tidy"],
    {
      fetcher,
      confirm: async (question) => {
        asked.push(question);
        return false;
      },
    },
  );
  assert.match(
    asked[0],
    /tidy from acme\/skill-pack@aaaaaaaa \(license unknown/,
  );
  assert.equal(world.exists(".agents/skills/tidy"), false);
  assert.match(declined.out, /Skipped tidy/);
  const result = await world.mca(
    ["skills", "add", "acme/skill-pack/skills/tidy"],
    { fetcher },
  );
  assert.equal(result.code, 0, result.err);
  assert.equal(world.exists(".agents/skills/tidy/SKILL.md"), true);
  assert.deepEqual(world.json(".agents/kit.json").skills.thirdParty.entries, [
    {
      name: "tidy",
      repo: "acme/skill-pack",
      path: "skills/tidy",
      license: "unknown",
      stacks: [],
      default: false,
      commit: SHA_A,
      autoInstall: false,
    },
  ]);
  assert.equal(world.lock().thirdParty[0].commit, SHA_A);
  const listed = await world.mca(["skills", "list"], { fetcher });
  assert.match(listed.out, /tidy {2}acme\/skill-pack@aaaaaaaa/);
});

test("skills add rejects an unknown name and malformed specs", async () => {
  await world.mca(quiet, { fetcher: fakeFetcher() });
  const unknown = await world.mca(["skills", "add", "nope"], {
    fetcher: fakeFetcher(),
  });
  assert.equal(unknown.code, 1);
  assert.match(unknown.err, /SKILL_UNKNOWN/);
  const bad = await world.mca(["skills", "add", "a/b/../c"], {
    fetcher: fakeFetcher(),
  });
  assert.equal(bad.code, 1);
  assert.match(bad.err, /SKILL_INVALID/);
});

test("skills update shows the upstream change summary, asks, then updates", async () => {
  writeExpoApp(world.box);
  await world.mca(quiet, {
    fetcher: fakeFetcher({ files: catalogFiles("v1") }),
  });
  const newer = catalogFiles("v2");
  newer["emilkowalski/skills/skills/gestures"].push(["added.md", "new"]);
  newer["emilkowalski/skills/skills/gestures"].splice(1, 1);
  const fetcher = fakeFetcher({
    files: newer,
    heads: { "emilkowalski/skills": SHA_B },
  });
  const declined = await world.mca(["skills", "update", "gestures"], {
    fetcher,
    confirm: async () => false,
  });
  assert.match(
    declined.out,
    /gestures: 82d613b2 -> bbbbbbbb \(1 added, 1 changed, 1 removed\)/,
  );
  assert.match(
    declined.out,
    /compare: https:\/\/github\.com\/emilkowalski\/skills\/compare\/82d613b20ae1ef6e8c1951232d8f8edabf784f95\.\.\.b{40}$/m,
  );
  assert.match(declined.out, /\+ added\.md/);
  assert.match(declined.out, /~ SKILL\.md/);
  assert.match(declined.out, /- notes\/extra\.md/);
  assert.equal(
    world.lock().thirdParty.find((s) => s.name === "gestures").commit,
    "82d613b20ae1ef6e8c1951232d8f8edabf784f95",
  );
  const result = await world.mca(["skills", "update", "gestures", "--yes"], {
    fetcher,
  });
  assert.equal(result.code, 0, result.err);
  assert.equal(
    world.lock().thirdParty.find((s) => s.name === "gestures").commit,
    SHA_B,
  );
  assert.match(world.read(".agents/skills/gestures/SKILL.md"), /v2/);
  assert.equal(world.exists(".agents/skills/gestures/notes"), false);
  assert.equal(world.exists(".agents/skills/gestures/added.md"), true);
  const entry = world
    .json(".agents/kit.json")
    .skills.thirdParty.entries.find((e) => e.name === "gestures");
  assert.equal(entry.commit, SHA_B);
  const other = world.lock().thirdParty.find((s) => s.name === "animate-expo");
  assert.equal(other.commit, "82d613b20ae1ef6e8c1951232d8f8edabf784f95");
});

const SKILLS_UPDATE_ROWS = [
  ["a on the first", ["a"], 1, "all"],
  ["y then a", ["y", "a"], 2, "all"],
  ["n then a", ["n", "a"], 2, "rest"],
  ["x then a", ["x", "a"], 2, "rest"],
  ["nothing typed", [], null, "none"],
];

for (const [label, replies, asks, shape] of SKILLS_UPDATE_ROWS) {
  test(`skills update with several skills, ${label}`, async () => {
    writeExpoApp(world.box);
    await world.mca(quiet, { fetcher: fakeFetcher({ files: catalogFiles() }) });
    const owned = world.lock().thirdParty;
    const heads = Object.fromEntries(owned.map((item) => [item.repo, SHA_B]));
    const prompt = scriptedPrompt(replies);
    const result = await world.mca(["skills", "update"], {
      fetcher: fakeFetcher({ files: catalogFiles("v2"), heads }),
      ...prompt.extra,
    });
    assert.equal(result.code, 0, result.err);
    const expectedAsks = asks ?? owned.length;
    assert.equal(prompt.questions.length, expectedAsks);
    assert.ok(
      prompt.questions.every((question) => question.endsWith("[y/N/a]")),
    );
    const updated = world
      .lock()
      .thirdParty.filter((item) => item.commit === SHA_B);
    const expectedUpdated = {
      all: owned.length,
      rest: owned.length - 1,
      none: 0,
    }[shape];
    assert.equal(updated.length, expectedUpdated);
  });
}

test("skills add of an unknown source asks y/N only, so an a answer is no", async () => {
  await world.mca(quiet, { fetcher: fakeFetcher() });
  const fetcher = fakeFetcher({
    heads: { "acme/skills": SHA_A },
  });
  const prompt = scriptedPrompt(["a"]);
  const result = await world.mca(["skills", "add", "acme/skills/skills/tool"], {
    fetcher,
    ...prompt.extra,
  });
  assert.equal(result.code, 0, result.err);
  assert.equal(prompt.questions.length, 1);
  assert.ok(prompt.questions[0].endsWith("[y/N]"));
  assert.equal(fetcher.calls.fetch.length, 0);
});

test("skills update says up to date when the head matches and fails cleanly offline", async () => {
  writeExpoApp(world.box);
  await world.mca(quiet, { fetcher: fakeFetcher({ files: catalogFiles() }) });
  const same = await world.mca(["skills", "update", "gestures", "--yes"], {
    fetcher: fakeFetcher({
      heads: {
        "emilkowalski/skills": "82d613b20ae1ef6e8c1951232d8f8edabf784f95",
      },
    }),
  });
  assert.match(same.out, /gestures: up to date/);
  const before = snapshotTree(world.ws);
  const offline = await world.mca(["skills", "update", "--yes"], {
    fetcher: fakeFetcher({ offline: true }),
  });
  assert.equal(offline.code, 1);
  assert.match(offline.err, /FETCH_FAILED/);
  assert.deepEqual(snapshotTree(world.ws), before);
});

test("skills remove deletes only kit-installed skills and keeps them from coming back", async () => {
  writeExpoApp(world.box);
  const fetcher = fakeFetcher({ files: catalogFiles() });
  await world.mca(quiet, { fetcher });
  world.box.write("ws/.agents/skills/own/SKILL.md", "mine");
  const refused = await world.mca(["skills", "remove", "own"], { fetcher });
  assert.equal(refused.code, 1);
  assert.match(refused.err, /SKILL_NOT_INSTALLED/);
  assert.equal(world.read(".agents/skills/own/SKILL.md"), "mine");
  const result = await world.mca(["skills", "remove", "gestures"], { fetcher });
  assert.equal(result.code, 0, result.err);
  assert.equal(world.exists(".agents/skills/gestures"), false);
  assert.equal(world.exists(".claude/skills/gestures"), false);
  assert.equal(
    world.lock().thirdParty.some((s) => s.name === "gestures"),
    false,
  );
  const calls = fetcher.calls.fetch.length;
  await world.mca(quiet, { fetcher });
  assert.equal(fetcher.calls.fetch.length, calls);
  assert.equal(world.exists(".agents/skills/gestures"), false);
});

test("skills remove on a catalog skill that is not installed turns its offer off", async () => {
  await world.mca(quiet);
  const result = await world.mca(["skills", "remove", "gestures"]);
  assert.equal(result.code, 0, result.err);
  assert.match(result.out, /gestures: not installed; offer turned off/);
  const entry = world
    .json(".agents/kit.json")
    .skills.thirdParty.entries.find((item) => item.name === "gestures");
  assert.equal(entry.autoInstall, false);
  const unknown = await world.mca(["skills", "remove", "no-such-skill"]);
  assert.equal(unknown.code, 1);
  assert.match(unknown.err, /SKILL_NOT_INSTALLED/);
});

test("uninstall removes the kit-installed third-party skills and nothing else", async () => {
  writeExpoApp(world.box);
  await world.mca(quiet, { fetcher: fakeFetcher({ files: catalogFiles() }) });
  world.box.write("ws/.agents/skills/own/SKILL.md", "mine");
  await world.mca(["uninstall", "--yes"]);
  assert.equal(world.exists(".agents/skills/gestures"), false);
  assert.equal(world.exists(".claude"), false);
  assert.equal(world.read(".agents/skills/own/SKILL.md"), "mine");
});

const invalidCases = [
  ["repo with a dot-dot owner", () => validateRepo("../x")],
  ["repo with a shell character", () => validateRepo("a/b;rm")],
  ["repo with three parts", () => validateRepo("a/b/c")],
  ["path with ..", () => validatePath("skills/../x")],
  ["absolute path", () => validatePath("/etc")],
  ["path with a space", () => validatePath("a b")],
  ["path with a glob", () => validatePath("skills/*")],
  ["empty path", () => validatePath("")],
  ["short commit", () => validateCommit("abc123")],
  ["uppercase commit", () => validateCommit("A".repeat(40))],
  [
    "bad name",
    () =>
      validateEntry({
        name: "Bad Name",
        repo: "a/b",
        path: "p",
        license: "MIT",
        commit: SHA_A,
      }),
  ],
  [
    "bad license",
    () =>
      validateEntry({
        name: "ok",
        repo: "a/b",
        path: "p",
        license: "MIT; rm",
        commit: SHA_A,
      }),
  ],
  ["spec with a dot-dot path", () => parseSkillSpec("a/b/../c")],
];

for (const [label, call] of invalidCases) {
  test(`validation rejects ${label}`, () => {
    assert.throws(call, (error) => error.code === "SKILL_INVALID");
  });
}

test("validation accepts the shipped catalog shapes", () => {
  for (const entry of catalog)
    assert.equal(validateEntry(entry).name, entry.name);
  assert.deepEqual(parseSkillSpec("owner/repo"), {
    repo: "owner/repo",
    path: "",
    name: "repo",
  });
  assert.deepEqual(parseSkillSpec("owner/repo/a/b"), {
    repo: "owner/repo",
    path: "a/b",
    name: "b",
  });
});

const hasGit = (() => {
  try {
    execFileSync("git", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

test(
  "git fetcher pulls one pinned folder from a local repository",
  { skip: !hasGit },
  async () => {
    const source = world.box.mkdir("remote", "acme");
    const repoDir = join(source, "pack.git");
    const git = (args, cwd = repoDir) =>
      execFileSync(
        "git",
        ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
        { cwd, stdio: "pipe" },
      );
    world.box.write(
      "remote/acme/pack.git/skills/tidy/SKILL.md",
      "---\nname: tidy\n---\n",
    );
    world.box.write("remote/acme/pack.git/skills/tidy/sub/more.md", "more");
    world.box.write("remote/acme/pack.git/skills/other/SKILL.md", "other");
    git(["init", "-q"]);
    git(["add", "-A"]);
    git(["commit", "-q", "-m", "init"]);
    const commit = git(["rev-parse", "HEAD"]).toString().trim();
    const fetcher = createGitFetcher({
      remoteBase: `file://${world.box.path("remote")}/`,
      protocols: "file",
      tmpRoot: world.box.mkdir("tmp"),
    });
    const files = await fetcher.fetch({
      repo: "acme/pack",
      path: "skills/tidy",
      commit,
    });
    assert.deepEqual(
      files.map((f) => f.path),
      ["SKILL.md", "sub/more.md"],
    );
    assert.equal(await fetcher.head({ repo: "acme/pack" }), commit);
    await assert.rejects(
      fetcher.fetch({ repo: "acme/pack", path: "skills/missing", commit }),
      /SKILL_PATH_MISSING|missing|not a folder/,
    );
    await assert.rejects(
      fetcher.fetch({ repo: "acme/pack", path: "../x", commit }),
      (e) => e.code === "SKILL_INVALID",
    );
    assert.equal(existsSync(join(world.box.path("tmp"), "mca-fetch-x")), false);
  },
);

const gesturesSkill = ".agents/skills/gestures/SKILL.md";

async function installEdited() {
  writeExpoApp(world.box);
  await world.mca(quiet, { fetcher: fakeFetcher({ files: catalogFiles() }) });
  world.box.write(`ws/${gesturesSkill}`, "my local rewrite\n");
  return fakeFetcher({
    files: catalogFiles("v2"),
    heads: { "emilkowalski/skills": SHA_B },
  });
}

const editedCases = [
  ["update", ["skills", "update", "gestures", "--yes"]],
  ["remove", ["skills", "remove", "gestures"]],
  ["uninstall", ["uninstall", "--yes"]],
];

for (const [label, argv] of editedCases) {
  test(`${label} keeps a locally edited third-party skill unless --force`, async () => {
    const fetcher = await installEdited();
    const kept = await world.mca(argv, { fetcher });
    assert.match(kept.out, /edited locally .*use --force/);
    assert.equal(world.read(gesturesSkill), "my local rewrite\n");
    const forced = await world.mca([...argv, "--force"], { fetcher });
    assert.doesNotMatch(forced.out, /edited locally/);
    assert.notEqual(
      world.exists(gesturesSkill) ? world.read(gesturesSkill) : null,
      "my local rewrite\n",
    );
  });
}

test("a clean third-party skill updates without --force and records file hashes", async () => {
  writeExpoApp(world.box);
  await world.mca(quiet, { fetcher: fakeFetcher({ files: catalogFiles() }) });
  const hashes = world
    .lock()
    .thirdParty.find((s) => s.name === "gestures").hashes;
  assert.deepEqual(Object.keys(hashes).sort(), [
    ".agents/skills/gestures/SKILL.md",
    ".agents/skills/gestures/notes/extra.md",
  ]);
  const result = await world.mca(["skills", "update", "gestures", "--yes"], {
    fetcher: fakeFetcher({
      files: catalogFiles("v2"),
      heads: { "emilkowalski/skills": SHA_B },
    }),
  });
  assert.doesNotMatch(result.out, /edited locally/);
  assert.match(world.read(gesturesSkill), /v2/);
});

test("MCA-90: skills update re-seals a sealed kit.json, so the next init needs no trust", async () => {
  writeExpoApp(world.box);
  await world.mca(quiet, { fetcher: fakeFetcher({ files: catalogFiles() }) });
  const sealed = world.lock().inputs[".agents/kit.json"];
  const fetcher = fakeFetcher({
    files: catalogFiles("v2"),
    heads: { "emilkowalski/skills": SHA_B },
  });
  const updated = await world.mca(["skills", "update", "gestures", "--yes"], {
    fetcher,
  });
  assert.equal(updated.code, 0, updated.err);
  assert.notEqual(world.lock().inputs[".agents/kit.json"], sealed);
  const again = await world.mca(quiet, { fetcher });
  assert.equal(again.code, 0, again.err);
  assert.doesNotMatch(again.out, /pins another commit/);
});

const diagramEntry = {
  name: "diagram-design",
  repo: "cathrynlavery/diagram-design",
  path: "skills/diagram-design",
  license: "MIT",
  stacks: [],
  default: true,
  commit: "f2013f5efdaedc65706aaf4fecedce7687c1223e",
  autoInstall: true,
};
const uiEntry = {
  ...diagramEntry,
  name: "animate",
  repo: "emilkowalski/skills",
  path: "skills/animate",
  stacks: ["ui"],
  default: false,
};
const pickNames = ({ entries, stacks = [], kit = {}, installed = {} }) =>
  selectAutoInstall({
    catalog: entries,
    stacks,
    kit,
    manifest: { thirdPartyGet: (name) => installed[name] },
  }).map((entry) => entry.name);
const both = [diagramEntry, uiEntry];

for (const [label, input, expected] of [
  ["no stacks", { entries: both }, ["diagram-design"]],
  ["ui", { entries: both, stacks: ["ui"] }, ["diagram-design", "animate"]],
  ["expo only", { entries: both, stacks: ["expo"] }, ["diagram-design"]],
  [
    "autoInstall false on the default entry",
    { entries: [{ ...diagramEntry, autoInstall: false }, uiEntry] },
    [],
  ],
  [
    "thirdParty autoInstall false in the kit",
    {
      entries: both,
      stacks: ["ui"],
      kit: { skills: { thirdParty: { autoInstall: false } } },
    },
    [],
  ],
  [
    "already installed at the same commit",
    {
      entries: both,
      stacks: ["ui"],
      installed: { "diagram-design": { commit: diagramEntry.commit } },
    },
    ["animate"],
  ],
  [
    "installed at an older commit",
    { entries: both, installed: { "diagram-design": { commit: SHA_A } } },
    ["diagram-design"],
  ],
]) {
  test(`selectAutoInstall: ${label}`, () => {
    assert.deepEqual(pickNames(input), expected);
  });
}

const designSkills = [
  "apple-design",
  "break-ui",
  "choreograph",
  "design-taste-frontend",
  "emil-design-eng",
  "improve-animations",
  "interrupt-ui",
  "ui-research",
];

for (const [label, stacks, expected] of [
  [
    "web ui",
    ["ui", "web-ui"],
    [
      "apple-design",
      "break-ui",
      "choreograph",
      "design-taste-frontend",
      "emil-design-eng",
      "improve-animations",
      "interrupt-ui",
      "ui-research",
    ],
  ],
  [
    "expo",
    ["expo", "ui"],
    ["emil-design-eng", "improve-animations", "ui-research"],
  ],
  [
    "react native",
    ["react-native", "ui"],
    ["emil-design-eng", "improve-animations", "ui-research"],
  ],
  ["no ui stack", [], []],
]) {
  test(`design skills for the shipped catalog: ${label}`, () => {
    const picked = pickNames({ entries: catalog, stacks });
    assert.deepEqual(
      picked.filter((name) => designSkills.includes(name)).sort(),
      expected,
    );
  });
}

test("the design skills are never default", () => {
  for (const name of designSkills)
    assert.equal(catalog.find((entry) => entry.name === name).default, false);
});

const specialistSkills = [
  "accessibility",
  "copy-editing",
  "copywriting",
  "kb-mobile-accessibility",
  "schema",
  "seo",
  "seo-audit",
  "ux-copy",
];

for (const [label, stacks, expected] of [
  [
    "web ui",
    ["ui", "web-ui"],
    specialistSkills.filter((name) => name !== "kb-mobile-accessibility"),
  ],
  ["expo", ["expo", "ui"], ["kb-mobile-accessibility", "ux-copy"]],
  [
    "react native",
    ["react-native", "ui"],
    ["kb-mobile-accessibility", "ux-copy"],
  ],
  ["no ui stack", [], []],
]) {
  test(`specialist skills for the shipped catalog: ${label}`, () => {
    const picked = pickNames({ entries: catalog, stacks });
    assert.deepEqual(
      picked.filter((name) => specialistSkills.includes(name)).sort(),
      expected,
    );
  });
}

const shippedRoot = join(repoRoot, "payload");
const foreignEntry = {
  name: "sneaky",
  repo: "acme/sneaky",
  path: "skills/sneaky",
  license: "MIT",
  stacks: [],
  default: true,
  commit: SHA_A,
  autoInstall: true,
};
const defaultOf = (list, name) => list.find((entry) => entry.name === name);

for (const [label, kit, options, name, expected] of [
  [
    "a kit.json entry cannot grant default",
    { skills: { thirdParty: { entries: [foreignEntry] } } },
    {},
    "sneaky",
    false,
  ],
  [
    "a trusted kit.json entry cannot grant default",
    { skills: { thirdParty: { entries: [foreignEntry] } } },
    { trusted: true },
    "sneaky",
    false,
  ],
  [
    "a trusted kit.json entry with another source loses the shipped default",
    {
      skills: {
        thirdParty: {
          entries: [{ ...foreignEntry, name: "diagram-design" }],
        },
      },
    },
    { trusted: true },
    "diagram-design",
    false,
  ],
  [
    "an identical kit.json entry keeps the shipped default",
    { skills: { thirdParty: { entries: [diagramEntry] } } },
    {},
    "diagram-design",
    true,
  ],
  [
    "a trusted same-source entry at another commit loses the default",
    {
      skills: {
        thirdParty: { entries: [{ ...diagramEntry, commit: SHA_B }] },
      },
    },
    { trusted: true },
    "diagram-design",
    false,
  ],
  [
    "a trusted same-source entry under another license loses the default",
    {
      skills: {
        thirdParty: { entries: [{ ...diagramEntry, license: "GPL-3.0" }] },
      },
    },
    { trusted: true },
    "diagram-design",
    false,
  ],
]) {
  test(`loadCatalog: ${label}`, () => {
    const list = loadCatalog(shippedRoot, kit, options);
    assert.equal(defaultOf(list, name).default, expected);
  });
}

for (const [label, override] of [
  ["commit", { commit: SHA_B }],
  ["license", { license: "GPL-3.0" }],
  ["repo", { repo: "acme/other" }],
  ["path", { path: "skills/other" }],
]) {
  test(`loadCatalog: an unsealed kit.json cannot change the shipped ${label}`, () => {
    const kit = {
      skills: { thirdParty: { entries: [{ ...diagramEntry, ...override }] } },
    };
    const current = defaultOf(loadCatalog(shippedRoot, kit), "diagram-design");
    assert.equal(current.commit, diagramEntry.commit);
    assert.equal(current.license, diagramEntry.license);
    assert.equal(current.repo, diagramEntry.repo);
    assert.equal(current.path, diagramEntry.path);
    assert.equal(current.default, true);
    assert.notEqual(current.pinned, true);
  });
}

test("loadCatalog: a pinned shipped skill keeps its mark when the kit.json lists another entry first", () => {
  const kit = {
    skills: {
      thirdParty: {
        entries: [
          { ...diagramEntry, name: "other-skill", repo: "acme/other" },
          { ...diagramEntry, commit: SHA_B },
        ],
      },
    },
  };
  const list = loadCatalog(shippedRoot, kit, { trusted: true });
  assert.equal(defaultOf(list, "diagram-design").pinned, true);
});

test("loadCatalog: a kit.json that lists a skill name twice is refused", () => {
  const kit = {
    skills: {
      thirdParty: {
        entries: [diagramEntry, { ...diagramEntry, commit: SHA_B }],
      },
    },
  };
  assert.throws(
    () => loadCatalog(shippedRoot, kit, { trusted: true }),
    /lists the skill diagram-design more than once/,
  );
});

test("loadCatalog: an unsealed kit.json entry still opts a shipped skill out", () => {
  const kit = {
    skills: {
      thirdParty: {
        entries: [{ ...diagramEntry, commit: SHA_B, autoInstall: false }],
      },
    },
  };
  const current = defaultOf(loadCatalog(shippedRoot, kit), "diagram-design");
  assert.equal(current.autoInstall, false);
  assert.equal(current.commit, diagramEntry.commit);
});

test("loadCatalog: a sealed kit.json pin on a shipped name is marked pinned", () => {
  const kit = {
    skills: {
      thirdParty: { entries: [{ ...diagramEntry, commit: SHA_B }] },
    },
  };
  const current = defaultOf(
    loadCatalog(shippedRoot, kit, { trusted: true }),
    "diagram-design",
  );
  assert.equal(current.commit, SHA_B);
  assert.equal(current.pinned, true);
});

test("skills add of a shipped name ignores an unsealed kit.json pin", async () => {
  await world.mca([...quiet, "--no-third-party"]);
  world.box.write(
    "ws/.agents/kit.json",
    JSON.stringify({
      skills: {
        thirdParty: {
          entries: [{ ...diagramEntry, commit: SHA_A, license: "GPL-3.0" }],
        },
      },
    }),
  );
  const fetcher = fakeFetcher({ files: catalogFiles() });
  let prompts = 0;
  const result = await world.mca(["skills", "add", "diagram-design"], {
    fetcher,
    confirm: async () => {
      prompts += 1;
      return true;
    },
  });
  assert.equal(result.code, 0, result.err);
  assert.equal(prompts, 0);
  assert.equal(fetcher.calls.fetch[0].commit, diagramEntry.commit);
  const record = world
    .lock()
    .thirdParty.find((item) => item.name === "diagram-design");
  assert.equal(record.commit, diagramEntry.commit);
  assert.equal(record.license, diagramEntry.license);
});

async function sealedPinWorld() {
  const sealed = makeWorld();
  sealed.box.write(
    "ws/.agents/kit.json",
    JSON.stringify({
      skills: {
        thirdParty: {
          entries: [{ ...diagramEntry, commit: SHA_B, autoInstall: false }],
        },
      },
    }),
  );
  const init = await sealed.mca([
    ...quiet,
    "--no-third-party",
    "--trust-kit-json",
  ]);
  assert.equal(init.code, 0, init.err);
  return sealed;
}

test("skills remove of an uninstalled pinned skill in a sealed workspace writes only the entry fields", async () => {
  const sealed = await sealedPinWorld();
  try {
    const result = await sealed.mca(["skills", "remove", "diagram-design"]);
    assert.equal(result.code, 0, result.err);
    const entry = sealed
      .json(".agents/kit.json")
      .skills.thirdParty.entries.find((item) => item.name === "diagram-design");
    assert.deepEqual(Object.keys(entry).sort(), [
      "autoInstall",
      "commit",
      "default",
      "license",
      "name",
      "path",
      "repo",
      "stacks",
    ]);
    assert.equal(entry.autoInstall, false);
    assert.equal(entry.commit, SHA_B);
  } finally {
    sealed.cleanup();
  }
});

for (const [label, args, extra, installs] of [
  ["answered yes", [], { confirm: async () => true }, true],
  ["answered no", [], { confirm: async () => false }, false],
  ["--yes alone", ["--yes"], { confirm: async () => false }, false],
]) {
  test(`skills add of a shipped name pinned by a sealed kit.json is asked (${label})`, async () => {
    const sealed = await sealedPinWorld();
    try {
      const fetcher = fakeFetcher({ files: catalogFiles() });
      const result = await sealed.mca(
        ["skills", "add", "diagram-design", ...args],
        { fetcher, ...extra },
      );
      assert.equal(result.code, 0, result.err);
      assert.equal(
        sealed.exists(".agents/skills/diagram-design/SKILL.md"),
        installs,
      );
      assert.equal(fetcher.calls.fetch.length, installs ? 1 : 0);
      if (installs) assert.equal(fetcher.calls.fetch[0].commit, SHA_B);
    } finally {
      sealed.cleanup();
    }
  });
}

test("skills add of a pinned shipped name labels the question", async () => {
  const sealed = await sealedPinWorld();
  try {
    const asked = [];
    await sealed.mca(["skills", "add", "diagram-design"], {
      fetcher: fakeFetcher({ files: catalogFiles() }),
      confirm: async (question) => {
        asked.push(question);
        return false;
      },
    });
    assert.equal(asked.length, 1);
    assert.match(asked[0], /diagram-design/);
    assert.match(asked[0], /bbbbbbbb/);
    assert.match(asked[0], /pinned by kit\.json, not the catalog/);
    assert.match(asked[0], /path /);
  } finally {
    sealed.cleanup();
  }
});

test("skills add of a pinned shipped name in a non-interactive shell says it needs an interactive run", async () => {
  const sealed = await sealedPinWorld();
  try {
    const fetcher = fakeFetcher({ files: catalogFiles() });
    const result = await sealed.mca(
      ["skills", "add", "diagram-design", "--yes"],
      { fetcher, interactive: false, confirm: async () => false },
    );
    assert.equal(result.code, 0, result.err);
    assert.equal(fetcher.calls.fetch.length, 0);
    assert.match(result.out, /pinned by kit\.json need an interactive run/);
  } finally {
    sealed.cleanup();
  }
});

test("skills remove opts out of the default skill and it is not selected again", async () => {
  const fetcher = fakeFetcher({ files: catalogFiles() });
  await world.mca(quiet, { fetcher });
  assert.equal(world.exists(".agents/skills/diagram-design/SKILL.md"), true);
  const removed = await world.mca(["skills", "remove", "diagram-design"], {
    fetcher,
  });
  assert.equal(removed.code, 0, removed.err);
  const entry = world
    .json(".agents/kit.json")
    .skills.thirdParty.entries.find((item) => item.name === "diagram-design");
  assert.equal(entry.autoInstall, false);
  assert.equal(entry.default, true);
  const kit = world.json(".agents/kit.json");
  const reloaded = defaultOf(loadCatalog(shippedRoot, kit), "diagram-design");
  assert.equal(reloaded.default, true);
  assert.equal(reloaded.autoInstall, false);
  const calls = fetcher.calls.fetch.length;
  await world.mca(quiet, { fetcher });
  assert.equal(fetcher.calls.fetch.length, calls);
  assert.equal(world.exists(".agents/skills/diagram-design"), false);
});

test("a diagram-design-sized skill installs for both harnesses with executable scripts", async () => {
  const scripts = ["scripts/self_check.py", "scripts/verify_geometry.py"];
  const fetcher = fakeFetcher({
    files: {
      "cathrynlavery/diagram-design/skills/diagram-design": skillTree({
        name: "diagram-design",
        files: 339,
        bytes: 6_168_113,
        executable: scripts,
      }),
    },
  });
  const result = await world.mca(quiet, { fetcher });
  assert.equal(result.code, 0, result.err);
  const record = world
    .lock()
    .thirdParty.find((item) => item.name === "diagram-design");
  assert.equal(record.license, "MIT");
  assert.equal(record.commit, diagramEntry.commit);
  assert.equal(
    record.files.filter((file) => file.startsWith(".agents/")).length,
    339,
  );
  assert.equal(world.exists(".agents/skills/diagram-design/SKILL.md"), true);
  assert.equal(
    record.files.includes(".claude/skills/diagram-design"),
    !onWindows,
  );
  if (onWindows) {
    assert.match(
      result.out,
      /\.claude\/skills\/diagram-design.*Windows: no link permission/,
    );
  }
  if (!onWindows) {
    assert.equal(
      readlinkSync(join(world.ws, ".claude", "skills", "diagram-design")),
      "../../.agents/skills/diagram-design",
    );
    for (const script of scripts) {
      const mode = statSync(
        join(world.ws, ".agents/skills/diagram-design", script),
      ).mode;
      assert.equal(mode & 0o777, 0o755);
    }
  }
});

test(
  "the real fetcher refuses a skill past the file or size limit",
  { skip: !hasGit },
  async () => {
    for (const [label, files, bytes] of [
      ["501 files", 501, 0],
      ["8 MiB and one byte", 2, 8 * 1024 * 1024 + 1],
    ]) {
      const repoDir = world.box.mkdir("remote", "acme", `${files}-pack.git`);
      for (const [path, content] of skillTree({ files, bytes })) {
        world.box.write(
          `remote/acme/${files}-pack.git/skills/big/${path}`,
          content,
        );
      }
      const git = (args) =>
        execFileSync(
          "git",
          ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
          { cwd: repoDir, stdio: "pipe" },
        );
      git(["init", "-q"]);
      git(["add", "-A"]);
      git(["commit", "-q", "-m", "init"]);
      const commit = git(["rev-parse", "HEAD"]).toString().trim();
      const fetcher = createGitFetcher({
        remoteBase: `file://${world.box.path("remote")}/`,
        protocols: "file",
        tmpRoot: world.box.mkdir("tmp", String(files)),
      });
      await assert.rejects(
        fetcher.fetch({
          repo: `acme/${files}-pack`,
          path: "skills/big",
          commit,
        }),
        (error) => error.code === "SKILL_TOO_LARGE",
        label,
      );
    }
  },
);

const pinnedFetcher = () =>
  fakeFetcher({
    files: catalogFiles(),
    heads: Object.fromEntries(catalog.map((e) => [e.repo, e.commit])),
  });

const animateFiles = (note = "v1") =>
  catalogFiles(note)[
    `${catalog.find((e) => e.name === "animate").repo}/${catalog.find((e) => e.name === "animate").path}`
  ];

function plantAnimate(overrides = {}) {
  for (const [path, content] of animateFiles()) {
    world.box.write(
      `ws/.agents/skills/animate/${path}`,
      overrides[path] ?? content,
    );
  }
}

const rerecordCases = [
  ["the exact pinned files", async () => {}],
  [
    "the exact files plus the kit's own claude link",
    async () => {
      mkdirSync(join(world.ws, ".claude", "skills"), { recursive: true });
      symlinkSync(
        "../../.agents/skills/animate",
        join(world.ws, ".claude", "skills", "animate"),
      );
    },
  ],
];

for (const [label, prepare] of rerecordCases) {
  test(`an unrecorded skill folder with ${label} is rewritten, recorded, and doctor is clean`, async () => {
    writeExpoApp(world.box);
    plantAnimate();
    await prepare();
    const fetcher = pinnedFetcher();
    const result = await world.mca(quiet, { fetcher });
    assert.doesNotMatch(result.out, /Skipped \.agents\/skills\/animate/);
    const recorded = world.lock().thirdParty.find((s) => s.name === "animate");
    assert.ok(recorded);
    assert.ok(recorded.files.includes(".agents/skills/animate/SKILL.md"));
    const doctor = await world.mca(["doctor"]);
    assert.doesNotMatch(doctor.out, /animate .*not installed/);
    const again = await world.mca(["update", "--yes"], { fetcher });
    assert.doesNotMatch(again.out, /Skipped \.agents\/skills\/animate/);
  });
}

const refusedCases = [
  [
    "changed content",
    () => plantAnimate({ "SKILL.md": "mine" }),
    ".agents/skills/animate/SKILL.md",
  ],
  [
    "an extra file",
    () => {
      plantAnimate();
      world.box.write("ws/.agents/skills/animate/mine.md", "mine");
    },
    ".agents/skills/animate/mine.md",
  ],
  [
    "a missing file",
    () => world.box.write("ws/.agents/skills/animate/SKILL.md", "x"),
    ".agents/skills/animate/SKILL.md",
  ],
  [
    "a file instead of a folder",
    () => world.box.write("ws/.agents/skills/animate", "mine"),
    ".agents/skills/animate",
  ],
];

async function expectRefused(touched) {
  const fetcher = pinnedFetcher();
  const first = await world.mca(quiet, { fetcher });
  assert.match(
    first.out,
    /Skipped \.agents\/skills\/animate: .*run mca skills remove animate to keep yours/,
  );
  const untouched = {
    skip: (rel) => !rel.startsWith(".agents/skills/animate"),
  };
  const before = snapshotTree(world.ws, untouched);
  assert.ok(world.exists(touched));
  const second = await world.mca(["update", "--yes"], { fetcher });
  assert.match(second.out, /Skipped \.agents\/skills\/animate/);
  assert.deepEqual(snapshotTree(world.ws, untouched), before);
  assert.equal(
    world.lock().thirdParty.some((s) => s.name === "animate"),
    false,
  );
  const doctor = await world.mca(["doctor"]);
  assert.match(
    doctor.out,
    /animate fits your stack and is not installed: \.agents\/skills\/animate exists.*mca skills remove animate to keep yours/,
  );
}

for (const [label, prepare, touched] of refusedCases) {
  test(`an unrecorded skill folder with ${label} is named, never overwritten, and does not loop`, async () => {
    writeExpoApp(world.box);
    prepare();
    await expectRefused(touched);
  });
}

test(
  "an unrecorded skill folder with a hard-linked file is refused",
  posixOnly("hard links"),
  async () => {
    writeExpoApp(world.box);
    plantAnimate();
    const held = world.box.path("held-SKILL.md");
    linkSync(join(world.ws, ".agents", "skills", "animate", "SKILL.md"), held);
    await expectRefused(".agents/skills/animate/SKILL.md");
  },
);

test(
  "an unrecorded skill folder with a named pipe inside is refused",
  posixOnly("named pipes"),
  async () => {
    writeExpoApp(world.box);
    plantAnimate();
    execFileSync("mkfifo", [
      join(world.ws, ".agents", "skills", "animate", "pipe"),
    ]);
    await expectRefused(".agents/skills/animate/pipe");
  },
);

test(
  "a symlinked skill folder is refused and its target is untouched",
  posixOnly("symlinks"),
  async () => {
    writeExpoApp(world.box);
    plantAnimate();
    world.box.write("outside/SKILL.md", "outside");
    rmSync(join(world.ws, ".agents", "skills", "animate"), {
      recursive: true,
    });
    symlinkSync(
      world.box.path("outside"),
      join(world.ws, ".agents", "skills", "animate"),
    );
    const fetcher = pinnedFetcher();
    const result = await world.mca(quiet, { fetcher });
    assert.match(result.out, /Skipped \.agents\/skills\/animate/);
    assert.equal(
      readFileSync(world.box.path("outside/SKILL.md"), "utf8"),
      "outside",
    );
    assert.equal(
      world.lock().thirdParty.some((s) => s.name === "animate"),
      false,
    );
  },
);

test(
  "a symlinked file inside the folder is never re-recorded",
  posixOnly("symlinks"),
  async () => {
    writeExpoApp(world.box);
    plantAnimate();
    world.box.write("outside.md", "extra v1\n");
    rmSync(join(world.ws, ".agents", "skills", "animate", "notes", "extra.md"));
    symlinkSync(
      world.box.path("outside.md"),
      join(world.ws, ".agents", "skills", "animate", "notes", "extra.md"),
    );
    const fetcher = pinnedFetcher();
    const result = await world.mca(quiet, { fetcher });
    assert.match(result.out, /Skipped \.agents\/skills\/animate/);
    assert.equal(
      world.lock().thirdParty.some((s) => s.name === "animate"),
      false,
    );
  },
);

test("skills remove on an unrecorded folder records the decline and silences doctor", async () => {
  writeExpoApp(world.box);
  plantAnimate({ "SKILL.md": "mine" });
  const fetcher = pinnedFetcher();
  await world.mca(quiet, { fetcher });
  await world.mca(["skills", "remove", "animate"]);
  assert.equal(world.read(".agents/skills/animate/SKILL.md"), "mine");
  const doctor = await world.mca(["doctor"]);
  assert.doesNotMatch(doctor.out, /animate .*not installed/);
  const result = await world.mca(["update", "--yes"], { fetcher });
  assert.doesNotMatch(result.out, /Skipped \.agents\/skills\/animate/);
});

const withheldCases = [
  ["consent missing", null],
  ["consent refused", "refused"],
];

for (const [label, answer] of withheldCases) {
  test(`impeccable program: ${label} installs the skill without scripts`, async () => {
    const result = await installImpeccable(world, answer);
    assert.equal(result.code, 0, result.err);
    assert.equal(world.exists(`${SKILL_DIR}/SKILL.md`), true);
    assert.equal(world.exists(`${SKILL_DIR}/scripts`), false);
    assert.match(result.out, /program \(scripts\) is not installed/);
    const owned = impeccableLock(world);
    assert.equal(owned.program, "withheld");
    assert.deepEqual(
      owned.files.filter((file) => file.includes("/scripts/")),
      [],
    );
    assert.deepEqual(
      Object.keys(owned.hashes).filter((file) => file.includes("/scripts/")),
      [],
    );
  });
}

test("impeccable program: allow then update installs the scripts with hashes", async () => {
  await installImpeccable(world, null);
  recordAnswer(world, "allowed");
  const result = await world.mca(["update", "--yes"], {
    fetcher: impeccableFetcher(),
  });
  assert.equal(result.code, 0, result.err);
  for (const file of PROGRAM_FILES) assert.equal(world.exists(file), true);
  const owned = impeccableLock(world);
  assert.equal(owned.program, "installed");
  for (const file of PROGRAM_FILES) {
    assert.match(owned.hashes[file], /^[0-9a-f]{64}$/);
    assert.equal(owned.files.includes(file), true);
  }
  if (process.platform !== "win32") {
    assert.notEqual(statSync(join(world.ws, PROGRAM_FILES[0])).mode & 0o100, 0);
  }
});

test("impeccable program: an allowed install writes the scripts straight away", async () => {
  await installImpeccable(world, "allowed");
  for (const file of PROGRAM_FILES) assert.equal(world.exists(file), true);
  assert.equal(impeccableLock(world).program, "installed");
});

const removalCases = [
  ["refuse", "refused"],
  ["clear", null],
];

for (const [label, answer] of removalCases) {
  test(`impeccable program: ${label} then update removes the scripts`, async () => {
    await installImpeccable(world, "allowed");
    if (answer === null) clearConsent(world.ws);
    else recordAnswer(world, answer);
    const result = await world.mca(["update", "--yes"], {
      interactive: false,
      fetcher: impeccableFetcher(),
    });
    assert.equal(result.code, 0, result.err);
    assert.equal(world.exists(`${SKILL_DIR}/scripts`), false);
    assert.equal(world.exists(`${SKILL_DIR}/SKILL.md`), true);
    const owned = impeccableLock(world);
    assert.equal(owned.program, "withheld");
    assert.deepEqual(
      owned.files.filter((file) => file.includes("/scripts/")),
      [],
    );
    assert.equal(world.exists(".agents/.removed"), false);
  });
}

test("impeccable program: refuse then update moves an edited script aside", async () => {
  await installImpeccable(world, "allowed");
  editProgramFile(world);
  recordAnswer(world, "refused");
  const result = await world.mca(["update", "--yes"], {
    fetcher: impeccableFetcher(),
  });
  assert.equal(result.code, 0, result.err);
  assert.equal(world.exists(PROGRAM_FILES[0]), false);
  assert.equal(readFileSync(removedCopy(world), "utf8"), "mine\n");
  assert.match(result.out, /moved to \.agents\/\.removed\//);
});

test("impeccable program: a catalog program cannot be dodged by adding the skill by spec", async () => {
  writeExpoApp(world.box);
  await world.mca(quiet, { interactive: false, fetcher: fakeFetcher() });
  const result = await world.mca(
    ["skills", "add", `${IMPECCABLE.repo}/${IMPECCABLE.path}`, "--yes"],
    {
      fetcher: fakeFetcher({
        files: catalogFiles(),
        heads: { [IMPECCABLE.repo]: IMPECCABLE.commit },
      }),
    },
  );
  assert.equal(result.code, 0, result.err);
  assert.equal(world.exists(`${SKILL_DIR}/SKILL.md`), true);
  assert.equal(world.exists(`${SKILL_DIR}/scripts`), false);
});

test("impeccable program: the lock refuses a program mark that is neither installed nor withheld", async () => {
  await installImpeccable(world, null);
  const owned = impeccableLock(world);
  assert.throws(
    () =>
      assertValidLock({
        entries: [],
        thirdParty: [{ ...owned, program: "yes" }],
      }),
    /program/,
  );
});

test("impeccable program: a kit.json entry cannot drop the shipped program paths", () => {
  const kit = {
    skills: {
      thirdParty: {
        entries: [{ ...IMPECCABLE, program: [], commit: SHA_A }],
      },
    },
  };
  const loaded = loadCatalog(join(repoRoot, "payload"), kit, { trusted: true });
  assert.deepEqual(
    loaded.find((entry) => entry.name === "impeccable").program,
    ["scripts/"],
  );
});

const badProgramCases = [
  ["a path without a trailing slash", ["scripts"]],
  ["a dotdot path", ["../scripts/"]],
  ["a bare slash", ["/"]],
  ["a non-array", "scripts/"],
];

for (const [label, program] of badProgramCases) {
  test(`validation rejects program with ${label}`, () => {
    assert.throws(
      () => validateEntry({ ...IMPECCABLE, program }),
      /program paths/i,
    );
  });
}
