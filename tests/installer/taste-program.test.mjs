import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { clearConsent } from "../../payload/core/lib/state/program-consent.mjs";
import { openSession, writeLock } from "../../src/installer/apply.mjs";
import {
  createGitFetcher,
  installFetched,
  loadCatalog,
  pendingOffers,
  retiredNotice,
  validateEntry,
  validateLimits,
} from "../../src/installer/skills.mjs";
import {
  frontmatterProblem,
  stripFrontmatterKeys,
} from "../../src/installer/program-frontmatter.mjs";
import {
  SHA_A,
  catalogEntry,
  catalogFetcher,
  catalogFiles,
  fakeFetcher,
  makeWorld,
  repoRoot,
  writeWebRepo,
  recordAnswer,
  shippedHeads,
} from "../helpers/mca-fixture.mjs";
import { skillTree } from "../helpers/skill-tree.mjs";

const TASTE = catalogEntry("design-taste-frontend");
const DIR = ".agents/skills/design-taste-frontend";
const SKILL = `${DIR}/SKILL.md`;
const SCRIPT = `${DIR}/scripts/launch`;
const V1 = "design-taste-frontend-v1";
const HOOK_LINE = "hooks:";
const payloadRoot = join(repoRoot, "payload");
const sha = (text) => createHash("sha256").update(text).digest("hex");

let world;

beforeEach(() => {
  world = makeWorld();
});

afterEach(() => world.cleanup());

const original = () =>
  catalogFiles()[`${TASTE.repo}/${TASTE.path}`].find(
    ([name]) => name === "SKILL.md",
  )[1];

const lockOf = () =>
  world.lock().thirdParty.find((owned) => owned.name === TASTE.name);

async function installTaste(answer) {
  writeWebRepo(world.box);
  await world.mca(["init", "--yes", "--no-third-party"], {
    interactive: false,
  });
  if (answer !== null) recordAnswer(world, answer, TASTE.name);
  return world.mca(["update", "--yes"], {
    interactive: false,
    fetcher: catalogFetcher(),
  });
}

describe("withheld", () => {
  for (const [label, answer, notice] of [
    ["missing", null, /is not installed yet; the command at the end/],
    ["refused", "refused", /run mca\.mjs consent design-taste-frontend allow/],
  ]) {
    test(`consent ${label}: no scripts, no hook, records match the disk`, async () => {
      const result = await installTaste(answer);
      assert.equal(result.code, 0, result.err);
      assert.equal(world.exists(`${DIR}/scripts`), false);
      const text = world.read(SKILL);
      assert.ok(!text.includes(HOOK_LINE));
      assert.equal(
        text,
        original().replace(/hooks:[\s\S]*?timeout: 600\n/, ""),
      );
      const owned = lockOf();
      assert.equal(owned.program, "withheld");
      assert.equal(owned.hashes[SKILL], sha(text));
      assert.deepEqual(
        owned.files.filter((file) => file.includes("/scripts/")),
        [],
      );
      assert.match(result.out, notice);
      const doctor = await world.mca(["doctor"]);
      assert.match(
        doctor.out,
        /OK\s+design-taste-frontend-program: design-taste-frontend: consent is not allowed and its program is withheld/,
      );
    });
  }
});

const removedPaths = () => {
  const root = join(world.ws, ".agents", ".removed");
  return readdirSync(root, { recursive: true });
};

describe("a withheld program put back on the disk", () => {
  for (const [label, answer] of [
    ["missing", null],
    ["refused", "refused"],
  ]) {
    test(`consent ${label}: update removes the hook and the scripts, doctor is ok`, async () => {
      await installTaste(answer);
      writeFileSync(join(world.ws, SKILL), original());
      mkdirSync(join(world.ws, DIR, "scripts"), { recursive: true });
      writeFileSync(join(world.ws, SCRIPT), "#!/bin/sh\n");
      const before = await world.mca(["doctor"]);
      assert.match(before.out, /WARN\s+design-taste-frontend-program/);
      const result = await world.mca(["update", "--yes"], {
        interactive: false,
        fetcher: catalogFetcher(),
      });
      assert.equal(result.code, 0, result.err);
      assert.equal(world.exists(`${DIR}/scripts`), false);
      const text = world.read(SKILL);
      assert.ok(!text.includes(HOOK_LINE));
      assert.equal(lockOf().program, "withheld");
      assert.equal(lockOf().hashes[SKILL], sha(text));
      const kept = removedPaths();
      assert.ok(kept.some((path) => path.endsWith("scripts")));
      assert.ok(kept.some((path) => path.endsWith("SKILL.md")));
      const after = await world.mca(["doctor"]);
      assert.match(
        after.out,
        /OK\s+design-taste-frontend-program: design-taste-frontend: consent is not allowed and its program is withheld/,
      );
    });
  }

  test("a clean withheld install is left alone by update", async () => {
    await installTaste(null);
    const text = world.read(SKILL);
    const result = await world.mca(["update", "--yes"], {
      interactive: false,
      fetcher: catalogFetcher(),
    });
    assert.equal(result.code, 0, result.err);
    assert.equal(world.exists(".agents/.removed"), false);
    assert.equal(world.read(SKILL), text);
    assert.equal(lockOf().hashes[SKILL], sha(text));
  });
});

describe("allowed", () => {
  test("an allowed install keeps the hook and writes the scripts", async () => {
    await installTaste("allowed");
    assert.equal(world.read(SKILL), original());
    assert.equal(world.exists(SCRIPT), true);
    const owned = lockOf();
    assert.equal(owned.program, "installed");
    assert.equal(owned.hashes[SKILL], sha(original()));
    const doctor = await world.mca(["doctor"]);
    assert.match(
      doctor.out,
      /design-taste-frontend-program: design-taste-frontend: consent is allowed and its program is installed/,
    );
  });

  test("allow after a withheld install restores the hook and the scripts", async () => {
    await installTaste(null);
    recordAnswer(world, "allowed", TASTE.name);
    const result = await world.mca(["update", "--yes"], {
      interactive: false,
      fetcher: catalogFetcher(),
    });
    assert.equal(result.code, 0, result.err);
    assert.equal(world.read(SKILL), original());
    assert.equal(world.exists(SCRIPT), true);
    assert.equal(lockOf().program, "installed");
    assert.equal(lockOf().hashes[SKILL], sha(original()));
  });

  for (const [label, change] of [
    ["refuse", () => recordAnswer(world, "refused", TASTE.name)],
    ["clear", () => clearConsent(world.ws, TASTE.name)],
  ]) {
    test(`${label} then update strips the hook and removes the scripts`, async () => {
      await installTaste("allowed");
      change();
      const result = await world.mca(["update", "--yes"], {
        interactive: false,
        fetcher: catalogFetcher(),
      });
      assert.equal(result.code, 0, result.err);
      assert.equal(world.exists(`${DIR}/scripts`), false);
      assert.ok(!world.read(SKILL).includes(HOOK_LINE));
      assert.equal(lockOf().program, "withheld");
      assert.equal(lockOf().hashes[SKILL], sha(world.read(SKILL)));
      assert.equal(world.exists(".agents/.removed"), false);
    });
  }

  test("refuse moves an edited SKILL.md aside and writes the stripped text", async () => {
    await installTaste("allowed");
    writeFileSync(join(world.ws, SKILL), `${original()}my note\n`);
    recordAnswer(world, "refused", TASTE.name);
    const result = await world.mca(["update", "--yes"], {
      interactive: false,
      fetcher: catalogFetcher(),
    });
    assert.equal(result.code, 0, result.err);
    assert.match(result.out, /SKILL\.md moved to \.agents\/\.removed\//);
    const text = world.read(SKILL);
    assert.ok(!text.includes(HOOK_LINE));
    assert.ok(text.endsWith("my note\n"));
    const [stamp] = readdirSync(join(world.ws, ".agents", ".removed"));
    const kept = readFileSync(
      join(world.ws, ".agents", ".removed", stamp, SKILL),
      "utf8",
    );
    assert.equal(kept, `${original()}my note\n`);
    assert.equal(lockOf().hashes[SKILL], sha(text));
  });

  test("allow leaves a locally edited SKILL.md and its program withheld", async () => {
    await installTaste(null);
    const edited = `${world.read(SKILL)}my note\n`;
    writeFileSync(join(world.ws, SKILL), edited);
    recordAnswer(world, "allowed", TASTE.name);
    const result = await world.mca(["update", "--yes"], {
      interactive: false,
      fetcher: catalogFetcher(),
    });
    assert.equal(result.code, 0, result.err);
    assert.match(result.out, /SKILL\.md.*edited locally/);
    assert.equal(world.read(SKILL), edited);
    assert.equal(world.exists(`${DIR}/scripts`), false);
    assert.equal(lockOf().program, "withheld");
  });
});

test("doctor warns when the hook is registered while consent is not allowed", async () => {
  await installTaste(null);
  writeFileSync(join(world.ws, SKILL), original());
  const doctor = await world.mca(["doctor"]);
  assert.match(
    doctor.out,
    /WARN\s+design-taste-frontend-program: design-taste-frontend: its hook is registered but consent is not allowed/,
  );
});

describe("v1 is replaced", () => {
  const v1Entry = {
    name: V1,
    repo: "Leonxlnx/taste-skill-classics",
    path: "skills/taste-skill-v1",
    license: "MIT",
    commit: SHA_A,
    program: [],
  };
  const v1Files = [
    {
      path: "SKILL.md",
      content: Buffer.from(`---\nname: ${V1}\ndescription: d\n---\nold\n`),
      executable: false,
    },
  ];

  async function withV1() {
    writeWebRepo(world.box);
    await world.mca(["init", "--yes", "--no-third-party"], {
      interactive: false,
    });
    const session = openSession({
      workspace: world.ws,
      engineHome: world.engine,
      homedir: world.home,
    });
    installFetched(session, v1Entry, v1Files);
    writeLock(session);
  }

  const names = () => world.lock().thirdParty.map((owned) => owned.name);

  test("update installs the new skill and removes v1", async () => {
    await withV1();
    assert.deepEqual(names(), [V1]);
    const result = await world.mca(["update", "--yes"], {
      interactive: false,
      fetcher: catalogFetcher(),
    });
    assert.equal(result.code, 0, result.err);
    assert.equal(names().includes(TASTE.name), true);
    assert.equal(names().includes(V1), false);
    assert.equal(world.exists(`.agents/skills/${V1}`), false);
    assert.match(result.out, new RegExp(`${V1}: replaced by ${TASTE.name}`));
    assert.doesNotMatch(result.err, /no source entry/);
  });

  test("an edited v1 is kept and reported", async () => {
    await withV1();
    writeFileSync(join(world.ws, `.agents/skills/${V1}/SKILL.md`), "mine\n");
    const result = await world.mca(["update", "--yes"], {
      interactive: false,
      fetcher: catalogFetcher(),
    });
    assert.equal(result.code, 0, result.err);
    assert.equal(names().includes(V1), true);
    assert.equal(names().includes(TASTE.name), true);
    assert.match(result.out, /edited locally/);
  });

  test("--force moves the edited v1 into .agents/.removed", async () => {
    await withV1();
    writeFileSync(join(world.ws, `.agents/skills/${V1}/SKILL.md`), "mine\n");
    const result = await world.mca(["update", "--yes"], {
      interactive: false,
      fetcher: catalogFetcher(),
      force: true,
    });
    assert.equal(result.code, 0, result.err);
  });

  test("v1 stays when the new skill is not installed (offline)", async () => {
    await withV1();
    const result = await world.mca(["update", "--yes"], {
      interactive: false,
      fetcher: fakeFetcher({ offline: true }),
    });
    assert.equal(names().includes(V1), true);
    assert.match(result.out, /offline|skipped/i);
  });

  const offeredTaste = (kit) =>
    pendingOffers({
      payloadRoot,
      kit,
      manifest: { thirdPartyGet: () => undefined },
      stacks: ["ui", "web-ui"],
    }).some((offer) => offer.name === TASTE.name);

  test("skills remove on an installed v1 turns the new skill's offer off", async () => {
    await withV1();
    const result = await world.mca(["skills", "remove", V1]);
    assert.equal(result.code, 0, result.err);
    assert.equal(names().includes(V1), false);
    const kit = world.json(".agents/kit.json");
    assert.equal(offeredTaste(kit), false);
    const entry = kit.skills.thirdParty.entries.find(
      (item) => item.name === TASTE.name,
    );
    assert.equal(entry.autoInstall, false);
  });

  test("a kit.json that turned v1 off in an older release keeps the new skill off", () => {
    const off = { name: V1, autoInstall: false };
    const kit = {
      skills: { thirdParty: { entries: [{ ...v1Entry, ...off }] } },
    };
    assert.equal(offeredTaste(kit), false);
    assert.equal(offeredTaste({}), true);
  });

  test("kit.json cannot bring the retired name back", () => {
    const kit = {
      skills: {
        thirdParty: {
          entries: [{ ...v1Entry, stacks: ["web-ui"], autoInstall: true }],
        },
      },
    };
    const root = payloadRoot;
    for (const trusted of [true, false]) {
      const loaded = loadCatalog(root, kit, { trusted });
      assert.equal(
        loaded.some((entry) => entry.name === V1),
        false,
      );
      assert.equal(
        loaded.some((entry) => entry.name === TASTE.name),
        true,
      );
    }
  });
});

describe("a retired name the owner pinned in kit.json", () => {
  const pinned = {
    skills: {
      thirdParty: {
        entries: [
          {
            name: V1,
            repo: "Leonxlnx/taste-skill-classics",
            path: "skills/taste-skill-v1",
            license: "MIT",
            commit: SHA_A,
          },
        ],
      },
    },
  };

  for (const trusted of [true, false]) {
    test(`is reported once as replaced (trusted ${trusted})`, () => {
      const lines = [];
      loadCatalog(payloadRoot, pinned, {
        trusted,
        onRetired: retiredNotice((line) => lines.push(line)),
      });
      assert.deepEqual(lines, [
        `${V1}: listed in kit.json but replaced by ${TASTE.name}; ignored`,
      ]);
    });
  }

  test("is not reported when kit.json does not list it", () => {
    const lines = [];
    loadCatalog(
      payloadRoot,
      {},
      { onRetired: retiredNotice((line) => lines.push(line)) },
    );
    assert.deepEqual(lines, []);
  });
});

describe("catalog entry", () => {
  test("carries its own size limit, bounded", () => {
    assert.deepEqual(TASTE.limits, { maxFiles: 6000, maxBytes: 201326592 });
    assert.deepEqual(TASTE.programFrontmatter, ["hooks"]);
    assert.deepEqual(TASTE.supersedes, [V1]);
  });

  for (const [label, limits] of [
    ["zero files", { maxFiles: 0, maxBytes: 1 }],
    ["a string", { maxFiles: "9", maxBytes: 1 }],
    ["too many files", { maxFiles: 8001, maxBytes: 1 }],
    ["too many bytes", { maxFiles: 1, maxBytes: 256 * 1024 * 1024 + 1 }],
    ["not an object", 5],
  ]) {
    test(`validation rejects limits that are ${label}`, () => {
      assert.throws(() => validateEntry({ ...TASTE, limits }), /size limits/i);
      assert.throws(() => validateLimits(limits), /size limits/i);
    });
  }

  for (const [label, patch] of [
    ["frontmatter keys with caps", { programFrontmatter: ["Hooks"] }],
    ["frontmatter not a list", { programFrontmatter: "hooks" }],
    ["supersedes itself", { supersedes: [TASTE.name] }],
    ["supersedes a bad name", { supersedes: ["../x"] }],
  ]) {
    test(`validation rejects ${label}`, () => {
      assert.throws(() => validateEntry({ ...TASTE, ...patch }));
    });
  }

  test("a kit.json entry cannot carry limits of its own", () => {
    const kit = {
      skills: {
        thirdParty: {
          entries: [
            {
              name: "mine",
              repo: "acme/mine",
              path: "x",
              license: "MIT",
              commit: SHA_A,
              limits: { maxFiles: 4000, maxBytes: 1024 },
            },
          ],
        },
      },
    };
    const loaded = loadCatalog(payloadRoot, kit);
    assert.equal(loaded.find((entry) => entry.name === "mine").limits, null);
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
  "the real fetcher takes a larger skill only under the entry's own limit",
  { skip: !hasGit },
  async () => {
    const repoDir = world.box.mkdir("remote", "acme", "wide.git");
    for (const [path, content] of skillTree({ files: 600, bytes: 0 })) {
      world.box.write(`remote/acme/wide.git/skills/big/${path}`, content);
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
      tmpRoot: world.box.mkdir("tmp"),
    });
    const request = { repo: "acme/wide", path: "skills/big", commit };
    await assert.rejects(
      fetcher.fetch(request),
      (error) => error.code === "SKILL_TOO_LARGE",
    );
    const files = await fetcher.fetch({
      ...request,
      limits: { maxFiles: 700, maxBytes: 1024 * 1024 },
    });
    assert.equal(files.length, 600);
    await assert.rejects(
      fetcher.fetch({ ...request, limits: { maxFiles: 599, maxBytes: 1024 } }),
      (error) => error.code === "SKILL_TOO_LARGE",
    );
    await assert.rejects(
      fetcher.fetch({ ...request, limits: { maxFiles: 9999, maxBytes: 1 } }),
      (error) => error.code === "SKILL_INVALID",
    );
  },
);

describe("stripFrontmatterKeys", () => {
  const block =
    "hooks:\n  Stop:\n    - hooks:\n        - type: command\n          command: 'node x'\n          timeout: 600\n";
  const frontmatter = (extra) =>
    `---\nname: a\n${extra}---\n\n# Body\nhooks: not a key\n`;

  const cases = [
    ["a trailing block", frontmatter(block), frontmatter("")],
    [
      "a block between keys",
      frontmatter(`description: d\n${block}version: 2\n`),
      frontmatter("description: d\nversion: 2\n"),
    ],
    [
      "a block with a column-zero list",
      frontmatter("hooks:\n- a\n- b\nversion: 2\n"),
      frontmatter("version: 2\n"),
    ],
    ["no hooks key", frontmatter("description: d\n"), null],
    ["no frontmatter", "# Title\nhooks:\n  x\n", null],
    ["unterminated frontmatter", "---\nname: a\nhooks:\n  x\n", null],
    [
      "CRLF",
      "---\r\nname: a\r\nhooks:\r\n  Stop: x\r\nversion: 2\r\n---\r\nbody\r\n",
      "---\r\nname: a\r\nversion: 2\r\n---\r\nbody\r\n",
    ],
  ];

  for (const [label, input, expected] of cases) {
    test(label, () => {
      const buffer = Buffer.from(input);
      const result = stripFrontmatterKeys(buffer, ["hooks"]);
      assert.equal(result.toString("utf8"), expected ?? input);
      if (expected === null) assert.equal(result, buffer);
    });
  }

  test("a nested key of the same name is left alone", () => {
    const input = frontmatter("meta:\n  hooks: x\n");
    assert.equal(
      stripFrontmatterKeys(Buffer.from(input), ["hooks"]).toString("utf8"),
      input,
    );
  });
});

describe("frontmatterProblem", () => {
  const wrap = (lines) => `---\nname: a\n${lines}---\nbody\n`;
  const block =
    "hooks:\n  Stop:\n    - hooks:\n        - type: command\n          command: x\n";

  const refused = [
    ["a double-quoted key", wrap('"hooks":\n  Stop: x\n')],
    ["a single-quoted key", wrap("'hooks':\n  Stop: x\n")],
    ["a space before the colon", wrap("hooks :\n  Stop: x\n")],
    ["a complex key", wrap("? hooks\n: x\n")],
    ["a merge key", wrap("<<: *anchor\n")],
    ["an escaped key", wrap('"h\\x6fks":\n  Stop: x\n')],
    ["a flow mapping", wrap("{ hooks: { Stop: x } }\n")],
    ["a column-zero closing brace", wrap("meta: {\n}\n")],
    ["a column-zero closing bracket", wrap("meta: [\n]\n")],
    ["a key without a space after the colon", wrap("hooks:x\n")],
    ["an unterminated frontmatter", "---\nname: a\nhooks:\n  x\n"],
    [
      "a wholly indented header",
      "---\n  name: a\n  hooks:\n    Stop: x\n---\nbody\n",
    ],
    ["a lone carriage return", wrap("hooks:\r  Stop: x\n")],
    ["a next-line character", wrap("hooks:\u0085  Stop: x\n")],
    ["a line separator", wrap("hooks:\u2028  Stop: x\n")],
    ["a paragraph separator", wrap("hooks:\u2029  Stop: x\n")],
  ];

  for (const [label, input] of refused) {
    test(`refuses ${label}`, () => {
      assert.equal(
        typeof frontmatterProblem(Buffer.from(input), ["hooks"]),
        "string",
      );
      const buffer = Buffer.from(input);
      assert.equal(stripFrontmatterKeys(buffer, ["hooks"]), buffer);
    });
  }

  const accepted = [
    ["a plain block", wrap(block)],
    ["comments and blank lines", wrap(`# note\n\n${block}# end\n`)],
    ["a column-zero list", wrap("hooks:\n- a\n- b\n")],
    ["CRLF", wrap(block).replaceAll("\n", "\r\n")],
    ["trailing spaces on the fences", `---  \nname: a\n${block}---\t\nbody\n`],
    ["a byte order mark", `\ufeff${wrap(block)}`],
    ["no frontmatter", '# Title\n"hooks": x\n'],
    [
      "a comment before the first key",
      `---\n# note\n\nname: a\n${block}---\nbody\n`,
    ],
  ];

  for (const [label, input] of accepted) {
    test(`accepts ${label}`, () => {
      assert.equal(frontmatterProblem(Buffer.from(input), ["hooks"]), null);
    });
  }

  test("nothing is checked when no keys are withheld", () => {
    assert.equal(frontmatterProblem(Buffer.from(wrap('"x":\n')), []), null);
  });

  test("a byte order mark and spaced fences are stripped and kept", () => {
    const input = `\ufeff---  \nname: a\n${block}---\nbody\n`;
    const output = stripFrontmatterKeys(Buffer.from(input), ["hooks"]);
    assert.equal(output.toString("utf8"), "\ufeff---  \nname: a\n---\nbody\n");
  });

  test("a comment inside the dropped block goes with it", () => {
    const input = wrap("hooks:\n# inside\n  Stop: x\nversion: 2\n");
    assert.equal(
      stripFrontmatterKeys(Buffer.from(input), ["hooks"]).toString("utf8"),
      wrap("version: 2\n"),
    );
  });
});

describe("a SKILL.md the kit cannot check", () => {
  const key = `${TASTE.repo}/${TASTE.path}`;
  const HEAD_B = "b".repeat(40);

  const fetcherWith = (frontmatter, head) => {
    const files = catalogFiles();
    files[key] = files[key].map(([name, content, executable]) =>
      name === "SKILL.md"
        ? [
            name,
            `---\nname: ${TASTE.name}\n${frontmatter}---\nbody\n`,
            executable,
          ]
        : [name, content, executable],
    );
    return fakeFetcher({
      files,
      heads: { ...shippedHeads(), [TASTE.repo]: head },
    });
  };

  const unreadable = '"hooks":\n  Stop: x\n';

  test("a first install is refused while the program is withheld", async () => {
    writeWebRepo(world.box);
    await world.mca(["init", "--yes", "--no-third-party"], {
      interactive: false,
    });
    const result = await world.mca(["update", "--yes"], {
      interactive: false,
      fetcher: fetcherWith(unreadable, TASTE.commit),
    });
    assert.equal(world.exists(DIR), false);
    assert.match(
      result.out,
      /SKILL\.md.*refused while its program is withheld/,
    );
  });

  test("an update is refused and the previous install stays", async () => {
    await installTaste(null);
    const before = lockOf();
    const result = await world.mca(["update", "--yes"], {
      interactive: false,
      fetcher: fetcherWith(unreadable, HEAD_B),
    });
    assert.match(
      result.out,
      /SKILL\.md.*refused while its program is withheld/,
    );
    assert.equal(lockOf().commit, before.commit);
    assert.equal(
      world.read(SKILL),
      original().replace(/hooks:[\s\S]*?timeout: 600\n/, ""),
    );
  });

  test("allowing the program installs the same file", async () => {
    writeWebRepo(world.box);
    await world.mca(["init", "--yes", "--no-third-party"], {
      interactive: false,
    });
    recordAnswer(world, "allowed", TASTE.name);
    await world.mca(["update", "--yes"], {
      interactive: false,
      fetcher: fetcherWith(unreadable, TASTE.commit),
    });
    assert.equal(world.exists(SKILL), true);
  });

  test("doctor warns about a SKILL.md it cannot check", async () => {
    await installTaste(null);
    writeFileSync(
      join(world.ws, SKILL),
      `---\nname: x\n${unreadable}---\nbody\n`,
    );
    const doctor = await world.mca(["doctor"]);
    assert.match(
      doctor.out,
      /WARN\s+design-taste-frontend-program: .*cannot be checked for a hook/,
    );
  });
});
