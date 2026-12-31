import { afterEach, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  openSession,
  writeLock,
  pruneEmpty,
} from "../../src/installer/apply.mjs";
import { moveAside } from "../../src/installer/backup.mjs";
import { assertValidLock } from "../../src/installer/lock-guard.mjs";
import {
  removePlugin,
  verifySnapshot,
} from "../../payload/core/lib/plugins/install.mjs";
import { posixOnly } from "../helpers/platform.mjs";
import { scriptedPrompt } from "../helpers/scripted-prompt.mjs";
import {
  EXAMPLE_SETTING,
  FULL_CONTRIBUTIONS,
  FULL_FILES,
  ORG,
  ROLE_FILES,
  addExecutable,
  addLink,
  makePluginWorld,
  manifestOf,
  manifestText,
  publishExample,
  twoServers,
  unwrapped,
} from "../helpers/plugin-fixture.mjs";

const EXAMPLE = `${ORG}/mca-plugin-example`;
const ROOT = ".agents/plugins/example";
const PLAIN_ADD = ["plugin", "add", EXAMPLE, "--yes"];
const ADD = [...PLAIN_ADD, ...EXAMPLE_SETTING];
const SERVER_ADD = [...PLAIN_ADD, "--plugin-config", "example.server=official"];

const blob = (path, text, mode = "100644") => ({
  path,
  mode,
  type: mode === "160000" ? "commit" : "blob",
  content: Buffer.from(text),
});

function snapshotWith(entries = [], manifest = manifestOf("example")) {
  return {
    entries: [blob("mca-plugin.json", manifestText(manifest)), ...entries],
  };
}

const verify = (snapshot, tag = "v0.1.0") =>
  verifySnapshot(snapshot, { tag, kitVersion: "0.2.4+abc" });

const withRules = (content) =>
  snapshotWith(
    [blob("rules/a.md", content)],
    manifestOf("example", { contributes: { rules: ["rules/*.md"] } }),
  );

describe("verifySnapshot refuses", () => {
  const refusals = [
    [
      "an executable",
      snapshotWith([blob("a.sh", "x", "100755")]),
      /executable/,
    ],
    ["a link", snapshotWith([blob("a", "x", "120000")]), /is a link/],
    ["a submodule", snapshotWith([blob("a", "", "160000")]), /submodule/],
    ["a parent step", snapshotWith([blob("a/../b", "x")]), /file name/],
    ["a backslash", snapshotWith([blob("a\\b", "x")]), /file name/],
    ["a device name", snapshotWith([blob("con.md", "x")]), /file name/],
    [
      "bundled modules",
      snapshotWith([blob("node_modules/a/index.js", "x")]),
      /file name/,
    ],
    [
      "two names that differ by case",
      snapshotWith([blob("Docs/a.md", "x"), blob("docs/b.md", "x")]),
      /letter case/,
    ],
    ["no manifest", { entries: [blob("a.md", "x")] }, /No mca-plugin\.json/],
    [
      "a bad manifest",
      snapshotWith([], manifestOf("example", { extra: 1 })),
      /unknown key/,
    ],
    [
      "a declared script that is absent",
      snapshotWith(
        [],
        manifestOf("example", {
          contributes: { commands: { setup: "bin/setup.mjs" } },
        }),
      ),
      /declared but absent/,
    ],
    ["a pattern with no file", withRules("x").entries.slice(0, 1), /no file/],
    ["hooks in frontmatter", withRules("---\nhooks:\n---\n"), /frontmatter/],
    ["quoted keys", withRules('---\n"hooks": 1\n---\n'), /frontmatter/],
    ["flow frontmatter", withRules("---\n{hooks: 1}\n---\n"), /frontmatter/],
    ["indented keys", withRules("---\n  hooks: 1\n---\n"), /frontmatter/],
    ["open frontmatter", withRules("---\nname: a\n"), /frontmatter/],
  ];
  for (const [name, given, message] of refusals) {
    test(name, () => {
      const snapshot = Array.isArray(given) ? { entries: given } : given;
      assert.throws(() => verify(snapshot), message);
    });
  }

  test("a tag that differs from the manifest", () => {
    assert.throws(() => verify(snapshotWith(), "v0.2.0"), /tag is v0\.2\.0/);
  });

  const newer = [
    ["a plugin that needs a newer kit", {}],
    ["a newer plugin with unknown keys", { later: true }],
    ["a newer plugin with a later schema", { schema: 2 }],
  ];
  for (const [name, extra] of newer) {
    test(name, () => {
      const manifest = manifestOf("example", { minKit: "0.3.1", ...extra });
      assert.throws(() => verify(snapshotWith([], manifest)), {
        code: "PLUGIN_NEEDS_KIT",
        message:
          "example needs kit 0.3.1 or newer; this workspace runs 0.2.4+abc",
      });
    });
  }

  const stillBroken = [
    ["unknown keys and no newer minKit", { later: true, minKit: "0.2.4" }],
    ["a malformed minKit", { later: true, minKit: "9" }],
    ["a malformed name", { minKit: "9.0.0", name: "Bad Name" }],
  ];
  for (const [name, extra] of stillBroken) {
    test(`broken as before: ${name}`, () => {
      assert.throws(
        () => verify(snapshotWith([], manifestOf("example", extra))),
        { code: "PLUGIN_REFUSED" },
      );
    });
  }

  test("a newer minKit does not skip the file checks", () => {
    const manifest = manifestOf("example", { minKit: "9.0.0", later: true });
    assert.throws(
      () => verify(snapshotWith([blob("a", "x", "120000")], manifest)),
      /is a link/,
    );
  });

  const maker = [blob("roles/example-maker.md", "Makes things.\n")];
  const uses = (role, files = maker, patterns = ["roles/*.md"]) =>
    snapshotWith(
      files,
      manifestOf("example", {
        contributes: {
          roles: patterns,
          roleUses: { [role]: { helpers: ["researcher"] } },
        },
      }),
    );
  const roleRefusals = [
    ["a role the plugin lacks", uses("other"), /exactly one role file/],
    ["another plugin's role", uses("example"), /exactly one role file/],
    [
      "two role files of one name",
      uses(
        "example-maker",
        [...maker, blob("more/example-maker.md", "x")],
        ["roles/*.md", "more/*.md"],
      ),
      /exactly one role file/,
    ],
    [
      "a core role",
      uses("planner", [blob("roles/planner.md", "x")]),
      /roleUses\.planner names a core role/,
    ],
  ];
  for (const [name, snapshot, message] of roleRefusals) {
    test(`roleUses naming ${name}`, () => {
      assert.throws(() => verify(snapshot), message);
    });
  }
});

test("hidden files and agent instruction files are left out", () => {
  const verified = verify(
    snapshotWith([
      blob(".github/a.yml", "x"),
      blob("CLAUDE.md", "x"),
      blob("docs/Agents.md", "x"),
      blob("docs/readme.md", "---\nhooks: not a contribution\n---\n"),
    ]),
  );
  assert.deepEqual(
    verified.files.map((file) => file.path),
    ["docs/readme.md", "mca-plugin.json"],
  );
  assert.equal(verified.leftOut, 3);
});

describe("mca plugin with a workspace", () => {
  let world;

  beforeEach(async () => {
    world = makePluginWorld();
    await world.init();
  });

  afterEach(() => world.dispose());

  test("add stores the files, records them and prints what it adds", async () => {
    const { commit } = publishExample(world);
    const done = await world.cli(ADD);
    assert.equal(done.code, 0, done.err);
    for (const expected of [
      `Plugin example 0.1.0`,
      `Says about itself: "Sends a message when the owner is needed"`,
      `from the ${ORG} organization`,
      `connector example-stdio runs: npx -y pkg@1.2.3 "two words"`,
      `hook progress (claude SubagentStart, all tools) runs bin/hook.mjs`,
      `<repo>/.example/`,
      `gh 2.40 or newer, checked by running: gh --version`,
      `"gh sign-in", checked by running: gh auth status`,
      `asks you for topic (type slug): "Which topic?"`,
      `notify provider (send) runs bin/provide.mjs`,
    ]) {
      assert.ok(unwrapped(done.out).includes(expected), expected);
    }
    const [record] = world.plugins();
    assert.deepEqual(Object.keys(record).sort(), [
      "commit",
      "contributions",
      "files",
      "hashes",
      "inOrg",
      "license",
      "name",
      "ref",
      "repo",
      "tree",
      "version",
    ]);
    assert.equal(record.commit, commit);
    assert.equal(record.ref, "v0.1.0");
    assert.equal(record.repo, `https://github.com/${EXAMPLE}`);
    assert.equal(record.inOrg, true);
    assert.match(record.tree, /^[0-9a-f]{40}$/);
    assert.ok(world.exists(`${ROOT}/bin/hook.mjs`));
    assert.ok(!world.exists(`${ROOT}/AGENTS.md`));
    assert.ok(!world.exists(`${ROOT}/.github`));
    assert.ok(world.read(".mcp.json").includes("example-stdio"));
    assert.ok(world.exists(".claude/skills/example-ping/SKILL.md"));
    assert.deepEqual(readdirSync(join(world.ws, ".agents", "plugins")), [
      "example",
    ]);
  });

  test("remove takes away exactly what add wrote", async () => {
    publishExample(world);
    const before = world.tree();
    await world.cli(ADD);
    const done = await world.cli(["plugin", "remove", "example"]);
    assert.equal(done.code, 0, done.err);
    assert.deepEqual(world.tree(), before);
  });

  test("remove moves aside what was edited or added by hand", async () => {
    publishExample(world);
    await world.cli(ADD);
    writeFileSync(join(world.ws, ROOT, "rules", "quiet.md"), "mine\n");
    writeFileSync(join(world.ws, ROOT, "notes.txt"), "mine too\n");
    const done = await world.cli(["plugin", "remove", "example"]);
    assert.equal(done.code, 0, done.err);
    assert.ok(!world.exists(ROOT));
    const [stamp] = readdirSync(join(world.ws, ".agents", ".removed"));
    const aside = join(world.ws, ".agents", ".removed", stamp, ROOT);
    assert.equal(
      readFileSync(join(aside, "rules", "quiet.md"), "utf8"),
      "mine\n",
    );
    assert.equal(readFileSync(join(aside, "notes.txt"), "utf8"), "mine too\n");
    assert.ok(!existsSync(join(aside, "bin", "hook.mjs")));
  });

  test("a failed lock write puts the plugin back", async () => {
    publishExample(world);
    await world.cli(ADD);
    const before = world.tree();
    const session = openSession({
      workspace: world.ws,
      engineDir: world.engine,
    });
    const failing = () => {
      throw new Error("disk full");
    };
    assert.throws(
      () =>
        removePlugin(session, "example", {
          writeLock: failing,
          moveAside,
          pruneEmpty,
        }),
      /disk full/,
    );
    assert.deepEqual(world.tree(), before);
    writeLock(session);
    assert.equal(world.plugins().length, 1);
  });

  test("another command keeps the plugin record", async () => {
    publishExample(world);
    await world.cli(ADD);
    const before = world.plugins();
    const done = await world.cli(["connectors", "on", "chrome-devtools"]);
    assert.equal(done.code, 0, done.err);
    assert.deepEqual(world.plugins(), before);
  });

  const answers = [
    ["in-org, enter", EXAMPLE, ["alerts", ""], 1, /\[Y\/n\]$/, 0],
    ["in-org, no", EXAMPLE, ["alerts", "n"], 1, /\[Y\/n\]$/, 1],
    ["outside, enter", "acme/mca-plugin-example", [""], 0, /\[y\/N\]$/, 1],
    [
      "outside, yes",
      "acme/mca-plugin-example",
      ["y", "alerts"],
      0,
      /\[y\/N\]$/,
      0,
    ],
  ];
  for (const [name, repo, replies, at, hint, code] of answers) {
    test(`asks before installing: ${name}`, async () => {
      publishExample(world, repo);
      const before = world.tree();
      const prompt = scriptedPrompt(replies);
      const done = await world.cli(["plugin", "add", repo], prompt.extra);
      assert.equal(done.code, code, done.err);
      assert.match(prompt.questions[at], hint);
      if (code === 1) {
        assert.match(done.err, /Nothing was changed/);
        assert.deepEqual(world.tree(), before);
      }
    });
  }

  test("--yes does not accept a plugin from outside the org", async () => {
    publishExample(world, "acme/mca-plugin-example");
    const before = world.tree();
    const argv = [
      "plugin",
      "add",
      "acme/mca-plugin-example",
      "--yes",
      ...EXAMPLE_SETTING,
    ];
    const refused = await world.cli(argv);
    assert.equal(refused.code, 1);
    assert.match(
      refused.err,
      /Not from manguito-code-agency: add --trust-plugin to install it without asking/,
    );
    assert.match(refused.out, /OUTSIDE the manguito-code-agency/);
    assert.deepEqual(world.tree(), before);
    const trusted = await world.cli([...argv, "--trust-plugin"]);
    assert.equal(trusted.code, 0, trusted.err);
    assert.equal(world.plugins()[0].inOrg, false);
  });

  test("a source the API cannot confirm counts as outside", async () => {
    publishExample(world, "acme/mca-plugin-example");
    const offline = async () => {
      throw new TypeError("fetch failed");
    };
    const done = await world.cli(
      ["plugin", "add", "acme/mca-plugin-example", "--yes", ...EXAMPLE_SETTING],
      {
        fetch: offline,
      },
    );
    assert.equal(done.code, 1);
    assert.match(done.out, /could not confirm/);
    assert.match(done.err, /--trust-plugin/);
    assert.equal(world.plugins().length, 0);
  });

  test("a bare name falls back to the conventional repository", async () => {
    publishExample(world);
    const done = await world.cli([
      "plugin",
      "add",
      "example",
      "--yes",
      ...EXAMPLE_SETTING,
    ]);
    assert.equal(done.code, 0, done.err);
    assert.equal(world.plugins()[0].repo, `https://github.com/${EXAMPLE}`);
  });

  test("a local folder installs its HEAD commit as outside", async () => {
    const { dir, commit } = publishExample(world);
    const done = await world.cli([
      "plugin",
      "add",
      dir,
      "--yes",
      "--trust-plugin",
      ...EXAMPLE_SETTING,
    ]);
    assert.equal(done.code, 0, done.err);
    const [record] = world.plugins();
    assert.equal(record.repo, dir);
    assert.equal(record.ref, commit);
    assert.equal(record.inOrg, false);
    const listed = await world.cli(["plugin", "list"]);
    assert.match(listed.out, /example 0\.1\.0.*MIT {2}outside org/);
  });

  test("a branch is not accepted as a ref", async () => {
    publishExample(world);
    const done = await world.cli(["plugin", "add", `${EXAMPLE}@main`, "--yes"]);
    assert.equal(done.code, 1);
    assert.match(done.err, /pin a tag or a full commit/);
  });

  const hostile = [
    ["a link", addLink, /is a link/],
    ["an executable", addExecutable, /is executable/],
  ];
  for (const [name, prepare, message] of hostile) {
    test(
      `a repository holding ${name} changes nothing`,
      posixOnly,
      async () => {
        world.publish(EXAMPLE, { manifest: manifestOf("example"), prepare });
        const before = world.tree();
        const done = await world.cli(["plugin", "add", EXAMPLE, "--yes"]);
        assert.equal(done.code, 1);
        assert.match(done.err, message);
        assert.deepEqual(world.tree(), before);
      },
    );
  }

  test("a linked plugins folder is refused", posixOnly, async () => {
    publishExample(world);
    const outside = world.box.mkdir("elsewhere");
    symlinkSync(outside, join(world.ws, ".agents", "plugins"));
    const done = await world.cli(ADD);
    assert.equal(done.code, 1);
    assert.match(done.err, /symbolic link/);
    assert.deepEqual(readdirSync(outside), []);
    assert.equal(world.plugins().length, 0);
  });

  test("remove never follows a link added by hand", posixOnly, async () => {
    publishExample(world);
    await world.cli(ADD);
    const outside = world.box.mkdir("elsewhere");
    world.box.write("elsewhere/hook.mjs", "export {};\n");
    rmSync(join(world.ws, ROOT, "bin"), { recursive: true });
    symlinkSync(outside, join(world.ws, ROOT, "bin"));
    const done = await world.cli(["plugin", "remove", "example"]);
    assert.equal(done.code, 0, done.err);
    assert.deepEqual(readdirSync(outside), ["hook.mjs"]);
  });

  test("a folder the kit did not install is left alone", async () => {
    publishExample(world);
    world.box.write(`ws/${ROOT}/mine.txt`, "mine\n");
    const done = await world.cli(ADD);
    assert.equal(done.code, 1);
    assert.match(done.err, /PLUGIN_TAKEN/);
    assert.equal(world.read(`${ROOT}/mine.txt`), "mine\n");
  });

  test("update shows what changed and asks before a new contribution", async () => {
    publishExample(world);
    await world.cli(ADD);
    const current = await world.cli(["plugin", "update", "--yes"]);
    assert.match(current.out, /example: up to date \(0\.1\.0\)/);
    const { contributes } = FULL_CONTRIBUTIONS;
    world.publish(EXAMPLE, {
      manifest: manifestOf("example", {
        ...FULL_CONTRIBUTIONS,
        version: "0.2.0",
        license: "Apache-2.0",
        contributes: { ...contributes, repoWrites: ["<repo>/.other/"] },
      }),
      files: { ...FULL_FILES, "rules/quiet.md": "Ping more often.\n" },
    });
    const skipped = await world.cli(["plugin", "update", "--yes"]);
    assert.match(skipped.out, /License: CHANGED: MIT -> Apache-2\.0/);
    assert.match(skipped.out, /\+ <repo>\/\.other\//);
    assert.match(skipped.out, /- <repo>\/\.example\//);
    assert.match(
      skipped.out,
      /\* \.agents\/plugins\/example\/rules\/quiet\.md/,
    );
    assert.match(skipped.out, /13 -> 17 bytes/);
    assert.match(skipped.out, /compare\/[0-9a-f]{40}\.\.\.[0-9a-f]{40}/);
    assert.match(skipped.out, /Kept example as it is/);
    assert.equal(world.plugins()[0].version, "0.1.0");
    const applied = await world.cli(["plugin", "update", "example"]);
    assert.equal(applied.code, 0, applied.err);
    assert.equal(world.plugins()[0].version, "0.2.0");
    assert.equal(world.read(`${ROOT}/rules/quiet.md`), "Ping more often.\n");
    assert.deepEqual(readdirSync(join(world.ws, ".agents", "plugins")), [
      "example",
    ]);
  });

  const UNCHANGED = [
    ["only the version", {}, /Nothing changes but the version/, /Files:/],
    [
      "only a rule's text",
      { "rules/quiet.md": "Ping less.\n" },
      /No change to what it adds or needs\n[^]*Instructions changed:/,
      /Code changed:/,
    ],
  ];
  for (const [name, files, shown, absent] of UNCHANGED) {
    test(`an update that changes ${name} shows just that`, async () => {
      publishExample(world);
      await world.cli(ADD);
      world.publish(EXAMPLE, {
        manifest: manifestOf("example", {
          ...FULL_CONTRIBUTIONS,
          version: "0.2.0",
        }),
        files: { ...FULL_FILES, ...files },
      });
      const done = await world.cli(["plugin", "update", "example", "--yes"]);
      assert.match(done.out, shown);
      assert.doesNotMatch(done.out, absent);
      assert.doesNotMatch(done.out, /: nothing|License:/);
    });
  }

  test("--yes applies an in-org update that adds nothing new", async () => {
    publishExample(world);
    await world.cli(ADD);
    world.publish(EXAMPLE, {
      manifest: manifestOf("example", {
        ...FULL_CONTRIBUTIONS,
        version: "0.1.1",
      }),
    });
    const done = await world.cli(["plugin", "update", "--yes"]);
    assert.equal(done.code, 0, done.err);
    assert.match(done.out, /Updated 1 plugin/);
    assert.equal(world.plugins()[0].version, "0.1.1");
  });

  const publishServers = (version, options) =>
    world.publish(EXAMPLE, {
      manifest: manifestOf("example", { ...twoServers(options), version }),
      files: ROLE_FILES,
    });

  test("add shows env and role uses and records them", async () => {
    publishServers("0.1.0");
    const done = await world.cli(SERVER_ADD);
    assert.equal(done.code, 0, done.err);
    for (const expected of [
      "connector example-a runs: uvx example-a@1.0.0 with DISABLE_TELEMETRY=true, EXAMPLE_SAFE_MODE=1 [when server is community]",
      "connector example-b runs: uvx example-b@1.0.0 [when server is official]",
      "role example-maker may start: researcher (read-only, web)",
      "role example-maker may use connector example-a: get_scene, look [when server is community]",
      "role example-maker may use connector example-b: render [when server is official]",
    ]) {
      assert.ok(unwrapped(done.out).includes(`    ${expected}\n`), expected);
    }
    const [record] = world.plugins();
    const { contributes } = twoServers();
    assert.deepEqual(record.contributions.roleUses, contributes.roleUses);
    assert.deepEqual(record.contributions.connectors, contributes.connectors);
    assertValidLock({ entries: [], thirdParty: [], plugins: [record] });
  });

  const reviewed = [
    [
      "safe mode turned off",
      { env: { EXAMPLE_SAFE_MODE: "0", DISABLE_TELEMETRY: "true" } },
      /\+ connector example-a .*EXAMPLE_SAFE_MODE=0/,
    ],
    [
      "environment values dropped",
      { env: null },
      /- connector example-a .* with .*EXAMPLE_SAFE_MODE=1/,
    ],
    [
      "one more role tool",
      { tools: ["look", "get_scene", "run_code"] },
      /\+ role example-maker may use connector example-a: get_scene, look, run_code/,
    ],
  ];
  for (const [name, change, shown] of reviewed) {
    test(`an update asks again: ${name}`, async () => {
      publishServers("0.1.0");
      await world.cli(SERVER_ADD);
      publishServers("0.1.1", change);
      const skipped = await world.cli(["plugin", "update", "--yes"]);
      assert.match(unwrapped(skipped.out), shown);
      assert.match(skipped.out, /Kept example as it is/);
      assert.equal(world.plugins()[0].version, "0.1.0");
    });
  }

  test("arguments cannot pass for environment values", async () => {
    const connector = (extra) =>
      manifestOf("example", {
        contributes: {
          connectors: [
            {
              name: "example-a",
              type: "stdio",
              command: "uvx",
              ...extra,
            },
          ],
        },
      });
    world.publish(EXAMPLE, {
      manifest: connector({ args: ["pkg"], env: { SAFE: "1" } }),
    });
    await world.cli(["plugin", "add", EXAMPLE, "--yes"]);
    world.publish(EXAMPLE, {
      manifest: {
        ...connector({ args: ["pkg", "with", "SAFE=1"] }),
        version: "0.1.1",
      },
    });
    const skipped = await world.cli(["plugin", "update", "--yes"]);
    assert.match(
      skipped.out,
      /\+ connector example-a runs: uvx pkg "with" SAFE=1/,
    );
    assert.match(skipped.out, /Kept example as it is/);
  });

  test("the lock refuses a plugin record that names a foreign file", async () => {
    publishExample(world);
    await world.cli(ADD);
    const [record] = world.plugins();
    const lock = { entries: [], thirdParty: [] };
    const foreign = [
      { files: [".claude/settings.json"] },
      { files: [`${ROOT}/../../kit.json`] },
      { repo: "git@example.com:a/b" },
      { ref: "main" },
      { name: "../up" },
    ];
    for (const change of foreign) {
      assert.throws(
        () => assertValidLock({ ...lock, plugins: [{ ...record, ...change }] }),
        /plugin/,
      );
    }
    assert.throws(
      () => assertValidLock({ ...lock, plugins: [record, record] }),
      /twice/,
    );
  });
});
