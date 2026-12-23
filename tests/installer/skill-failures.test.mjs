import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { InstallerError } from "../../src/installer/confine.mjs";
import {
  SHA_B,
  answerProgramConsent,
  catalogFetcher,
  catalogFiles,
  failFetchOnce,
  fakeFetcher,
  makeWorld,
  writeWebRepo,
} from "../helpers/mca-fixture.mjs";
import { screenTerminal } from "../helpers/screen-terminal.mjs";

const EMIL = "emilkowalski/skills";
const BROKEN = "animate-expo";
const NEXT = "gestures";
const INIT = ["init", "--yes", "--no-third-party", "--statusline", "off"];

let world;
let second;

beforeEach(async () => {
  world = makeWorld();
  second = world.addWorkspace("ws2");
  for (const workspace of [world.ws, second]) {
    await world.mca([...INIT, "--workspace", workspace]);
    for (const name of [BROKEN, NEXT]) {
      const added = await world.mca(
        ["skills", "add", name, "--yes", "--workspace", workspace],
        { fetcher: fakeFetcher({ files: catalogFiles() }) },
      );
      assert.equal(added.code, 0, added.err);
    }
  }
  answerProgramConsent(world, "refused");
});

afterEach(() => world.cleanup());

const newer = (files = catalogFiles("v2")) =>
  fakeFetcher({ files, heads: { [EMIL]: SHA_B } });

const failing = (code) =>
  failFetchOnce(
    newer(),
    () => new InstallerError(code, "upstream broke"),
    ({ path }) => path === `skills/${BROKEN}`,
  );

const installedText = (workspace, name) =>
  readFileSync(join(workspace, ".agents", "skills", name, "SKILL.md"), "utf8");

const WAYS = [
  ["update --yes", ["update", "--yes"], () => ({})],
  ["update on the list", ["update"], () => screenTerminal().extra],
  ["skills update --yes", ["skills", "update", "--yes"], () => ({})],
  [
    "skills update on the list",
    ["skills", "update"],
    () => screenTerminal().extra,
  ],
];

const SKIPPABLE = ["SKILL_TOO_LARGE", "SKILL_PATH_MISSING"];

describe("one skill that fails its upstream check", () => {
  for (const [label, argv, extra] of WAYS) {
    for (const code of SKIPPABLE) {
      test(`${label}: ${code} keeps it, updates the rest and exits 0`, async () => {
        const result = await world.mca(argv, {
          fetcher: failing(code),
          ...extra(),
        });
        assert.equal(result.code, 0, `${result.err}\n${result.out}`);
        assert.match(
          result.out,
          new RegExp(
            `Note: ${BROKEN}: upstream broke \\[${code}\\]; the installed version is kept`,
          ),
        );
        assert.match(installedText(world.ws, BROKEN), /v1/);
        assert.match(installedText(world.ws, NEXT), /v2/);
      });
    }
  }

  test("update --all goes on to the other workspaces", async () => {
    const result = await world.mca(["update", "--all", "--yes"], {
      fetcher: failing("FETCH_FAILED"),
    });
    assert.equal(result.code, 0, result.err);
    assert.match(installedText(world.ws, NEXT), /v2/);
    assert.match(installedText(second, BROKEN), /v2/);
  });

  test("skills update offline prints one line, not one per skill", async () => {
    const result = await world.mca(["skills", "update", "--yes"], {
      fetcher: fakeFetcher({ offline: true }),
    });
    assert.equal(result.code, 1, result.out);
    assert.equal(
      result.err.trim(),
      "mca: network unreachable [FETCH_FAILED] (offline? nothing changed)",
    );
  });

  test("skills update with its name exits 1", async () => {
    const result = await world.mca(["skills", "update", BROKEN, "--yes"], {
      fetcher: failing("SKILL_TOO_LARGE"),
    });
    assert.equal(result.code, 1, result.out);
    assert.match(result.err, /SKILL_TOO_LARGE/);
  });

  for (const [label, argv, extra] of WAYS) {
    test(`${label}: an unsafe path stays loud and the rest still updates`, async () => {
      const files = catalogFiles("v2");
      files[`${EMIL}/skills/${BROKEN}`].push(["../escape", "x"]);
      const result = await world.mca(argv, {
        fetcher: newer(files),
        ...extra(),
      });
      assert.equal(result.code, 1, result.out);
      assert.match(result.err, /Unsafe file path.*\[SKILL_INVALID\]/);
      assert.match(installedText(world.ws, BROKEN), /v1/);
      assert.match(installedText(world.ws, NEXT), /v2/);
    });
  }
});

const unreachable = ({ skill, heads = () => true }) => {
  const inner = catalogFetcher();
  const broken = () =>
    new InstallerError("FETCH_FAILED", "network unreachable");
  return {
    ...inner,
    async head(request) {
      if (!heads(request.repo)) throw broken();
      return inner.head(request);
    },
    async fetch(request) {
      if (request.path.endsWith(`/${skill}`)) throw broken();
      return inner.fetch(request);
    },
  };
};

const GATED = ["design-taste-frontend", "impeccable"];

const FAILING = [
  ["the first offer", "review-animations"],
  ["the last offer before the gated ones", "seo"],
];

describe("a new skill that fails to download", () => {
  beforeEach(() => writeWebRepo(world.box));

  const gatedThere = () =>
    GATED.map((name) => world.exists(`.agents/skills/${name}/SKILL.md`));

  for (const [label, skill] of FAILING) {
    test(`${label} is named and the gated skills still install`, async () => {
      const result = await world.mca(["update", "--yes"], {
        fetcher: unreachable({ skill }),
      });
      assert.equal(result.code, 0, result.err);
      assert.match(
        result.out,
        new RegExp(`Note: ${skill}: network unreachable`),
      );
      assert.deepEqual(gatedThere(), [true, true]);
    });
  }

  test("with no other repo answering it stops there but installs the script skill already accepted", async () => {
    const result = await world.mca(["update", "--yes"], {
      fetcher: unreachable({
        skill: "emil-design-eng",
        heads: (repo) => repo === EMIL,
      }),
    });
    assert.equal(result.code, 0, result.err);
    assert.match(result.out, /skill checks skipped/);
    assert.equal(world.exists(".agents/skills/seo"), false);
    assert.deepEqual(gatedThere(), [false, true]);
  });
});
