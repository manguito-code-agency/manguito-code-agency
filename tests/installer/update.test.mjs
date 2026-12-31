import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { cpSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { escapeRegExp } from "../helpers/platform.mjs";
import { InstallerError } from "../../src/installer/confine.mjs";
import { currentVersion } from "../../src/installer/engine.mjs";
import { PERMISSIONS_QUESTION } from "../../src/installer/permissions.mjs";
import {
  ALLOW,
  SETTINGS,
  permissionAnswer,
  permissionAsks,
  unanswer,
  unanswerAt,
} from "../helpers/allow-rules.mjs";
import { scriptedPrompt } from "../helpers/scripted-prompt.mjs";
import {
  DIAGRAM,
  answerProgramConsent,
  SHA_B,
  catalogEntry,
  catalogFiles,
  clonePackage,
  diagramFiles,
  failFetchOnce,
  fakeFetcher,
  makeWorld,
  repoRelease,
  writeExpoApp,
  writeWebRepo,
} from "../helpers/mca-fixture.mjs";

const SOURCE_LINE = `New default skill: diagram-design  ${DIAGRAM.repo}@${DIAGRAM.commit.slice(0, 8)}  license ${DIAGRAM.license}  https://github.com/${DIAGRAM.repo}/tree/${DIAGRAM.commit}/${DIAGRAM.path}`;
const QUESTION = "Install diagram-design (MIT)?";
const SKILL_FILE = ".agents/skills/diagram-design/SKILL.md";
const quiet = ["init", "--yes", "--no-third-party"];
const answered = [...quiet, "--statusline", "off"];
const TASTE = "design-taste-frontend";
const TASTE_FILE = `.agents/skills/${TASTE}/SKILL.md`;
const TASTE_QUESTION = `Install ${TASTE} (MIT)?`;
const TASTE_LINE = `New skill for your stack: ${TASTE}  `;

const fetcherFor = (extra = {}) =>
  fakeFetcher({ files: diagramFiles(), ...extra });

const kitEntry = (extra = {}) => ({
  name: "diagram-design",
  repo: DIAGRAM.repo,
  path: DIAGRAM.path,
  license: DIAGRAM.license,
  commit: "0".repeat(40),
  autoInstall: true,
  ...extra,
});

const mergeKit = (root, skills) => {
  const file = join(root, ".agents", "kit.json");
  const kit = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  writeFileSync(
    file,
    JSON.stringify({ ...kit, skills: { thirdParty: skills } }),
  );
};

let world;

beforeEach(async () => {
  world = makeWorld();
  await world.mca(quiet);
});

afterEach(() => world.cleanup());

function recorder(answer) {
  const asked = [];
  return {
    asked,
    confirm: async (question) => {
      asked.push(question);
      return answer;
    },
  };
}

const installedCommit = (lock) =>
  lock.thirdParty.find((item) => item.name === "diagram-design")?.commit;

describe("the engine step", () => {
  test("moves the engine and syncs every registered workspace like upgrade", async () => {
    const second = world.addWorkspace("ws2");
    await world.mca([...quiet, "--workspace", second]);
    const pkg = clonePackage(world.box, {
      version: "9.9.9",
      lists: [repoRelease],
    });
    const result = await world.mca(["update"], {
      packageRoot: pkg,
      fetcher: fetcherFor(),
      ...recorder(false),
    });
    assert.equal(result.code, 0, result.err);
    assert.equal(currentVersion(world.engine), "9.9.9");
    assert.equal(world.lock().engineVersion, "9.9.9");
    assert.match(result.out, /Engine .+ -> 9\.9\.9/);
    assert.match(
      result.out,
      new RegExp(`Workspace ${escapeRegExp(world.ws)}: synced`),
    );
    assert.match(
      result.out,
      new RegExp(`Workspace ${escapeRegExp(second)}: synced`),
    );
  });
});

describe("the default skill offer", () => {
  test("prints source and license, asks, and installs at the pinned commit on yes", async () => {
    const fetcher = fetcherFor();
    const answers = recorder(true);
    const result = await world.mca(["update"], { fetcher, ...answers });
    assert.equal(result.code, 0, result.err);
    assert.ok(result.out.includes(SOURCE_LINE), result.out);
    assert.deepEqual(answers.asked, [QUESTION]);
    assert.deepEqual(fetcher.calls.fetch, [
      { repo: DIAGRAM.repo, path: DIAGRAM.path, commit: DIAGRAM.commit },
    ]);
    assert.equal(world.exists(SKILL_FILE), true);
    assert.equal(installedCommit(world.lock()), DIAGRAM.commit);
  });

  test("installs nothing on no", async () => {
    const fetcher = fetcherFor();
    const result = await world.mca(["update"], {
      fetcher,
      ...recorder(false),
    });
    assert.equal(result.code, 0, result.err);
    assert.ok(result.out.includes(SOURCE_LINE));
    assert.equal(fetcher.calls.fetch.length, 0);
    assert.equal(world.exists(SKILL_FILE), false);
  });

  test("is not offered again once installed", async () => {
    await world.mca(["update"], { fetcher: fetcherFor(), ...recorder(true) });
    const answers = recorder(true);
    const result = await world.mca(["update"], {
      fetcher: fetcherFor({ heads: { [DIAGRAM.repo]: DIAGRAM.commit } }),
      ...answers,
    });
    assert.equal(result.code, 0, result.err);
    assert.deepEqual(answers.asked, []);
    assert.doesNotMatch(result.out, /New default skill/);
  });

  const suppressed = [
    [
      "after skills remove",
      async () => {
        await world.mca(["update"], {
          fetcher: fetcherFor(),
          ...recorder(true),
        });
        await world.mca(["skills", "remove", "diagram-design"]);
      },
    ],
    [
      "when kit.json turns third-party installs off",
      async () => mergeKit(world.ws, { autoInstall: false }),
    ],
  ];

  for (const [name, setup] of suppressed) {
    test(`is not offered ${name}`, async () => {
      await setup();
      const answers = recorder(true);
      const result = await world.mca(["update"], {
        fetcher: fetcherFor(),
        ...answers,
      });
      assert.equal(result.code, 0, result.err);
      assert.deepEqual(answers.asked, []);
      assert.equal(world.exists(SKILL_FILE), false);
    });
  }

  test("--yes accepts without asking and still prints the license line", async () => {
    const answers = recorder(false);
    const result = await world.mca(["update", "--yes"], {
      fetcher: fetcherFor(),
      ...answers,
    });
    assert.equal(result.code, 0, result.err);
    assert.ok(result.out.includes(SOURCE_LINE));
    assert.deepEqual(answers.asked, []);
    assert.equal(world.exists(SKILL_FILE), true);
  });

  test("a non-interactive run without --yes installs nothing and names --yes", async () => {
    const fetcher = fetcherFor();
    const result = await world.mca(["update"], {
      fetcher,
      interactive: false,
      ...recorder(false),
    });
    assert.equal(result.code, 0, result.err);
    assert.match(result.out, /Note: .*--yes/);
    assert.equal(fetcher.calls.fetch.length, 0);
    assert.equal(world.exists(SKILL_FILE), false);
  });

  test("a fetched folder that is not a skill fails the run with code 1", async () => {
    const result = await world.mca(["update", "--yes"], {
      fetcher: fakeFetcher({
        files: { [`${DIAGRAM.repo}/${DIAGRAM.path}`]: [["README.md", "x"]] },
      }),
    });
    assert.equal(result.code, 1);
    assert.match(result.err, /SKILL_MISSING/);
    assert.equal(world.exists(SKILL_FILE), false);
  });
});

describe("the stack skill offer", () => {
  const stackFetcher = () => fakeFetcher({ files: catalogFiles() });

  const offerCases = [
    ["a web repo is present", () => writeWebRepo(world.box), true],
    ["the workspace has no repo", () => {}, false],
    [
      "kit.json turns third-party installs off",
      () => {
        writeWebRepo(world.box);
        mergeKit(world.ws, { autoInstall: false });
      },
      false,
    ],
    [
      "the repo is an Expo app, not a web app",
      () => writeExpoApp(world.box),
      false,
    ],
    [
      "the offer was declined and then silenced by skills remove",
      async () => {
        writeWebRepo(world.box);
        await world.mca(["update"], {
          fetcher: stackFetcher(),
          ...recorder(false),
        });
        const removed = await world.mca(["skills", "remove", TASTE]);
        assert.equal(removed.code, 0, removed.err);
        assert.match(removed.out, /not installed; offer turned off/);
      },
      false,
    ],
    [
      "the skill was removed",
      async () => {
        writeWebRepo(world.box);
        await world.mca(["update", "--yes"], { fetcher: stackFetcher() });
        await world.mca(["skills", "remove", TASTE]);
      },
      false,
    ],
  ];

  for (const [name, setup, offered] of offerCases) {
    test(`is ${offered ? "" : "not "}offered when ${name}`, async () => {
      await setup();
      const answers = recorder(false);
      const result = await world.mca(["update"], {
        fetcher: stackFetcher(),
        ...answers,
      });
      assert.equal(result.code, 0, result.err);
      assert.equal(result.out.includes(TASTE_LINE), offered, result.out);
      assert.equal(answers.asked.includes(TASTE_QUESTION), offered);
      assert.equal(world.exists(TASTE_FILE), false);
    });
  }

  const acceptCases = [
    ["an answer of yes", ["update"], true, true, [TASTE_QUESTION]],
    ["--yes", ["update", "--yes"], false, true, []],
    ["a non-interactive run", ["update"], false, false, []],
  ];

  for (const [name, args, answer, installed, asked] of acceptCases) {
    test(`installs ${installed ? "" : "nothing"} on ${name}`, async () => {
      writeWebRepo(world.box);
      const answers = recorder(answer);
      const result = await world.mca(args, {
        fetcher: stackFetcher(),
        interactive: name !== "a non-interactive run",
        ...answers,
      });
      assert.equal(result.code, 0, result.err);
      assert.ok(result.out.includes(TASTE_LINE));
      assert.equal(world.exists(TASTE_FILE), installed);
      assert.deepEqual(
        answers.asked.filter((question) => question === TASTE_QUESTION),
        asked,
      );
    });
  }

  test("a sealed pin is labelled and asked about even under --yes", async () => {
    const sealed = makeWorld();
    try {
      const { name, repo, path, license } = catalogEntry(TASTE);
      writeWebRepo(sealed.box);
      sealed.box.write(
        "ws/.agents/kit.json",
        JSON.stringify({
          skills: {
            thirdParty: {
              entries: [
                { name, repo, path, license, commit: SHA_B, autoInstall: true },
              ],
            },
          },
        }),
      );
      const init = await sealed.mca([...quiet, "--trust-kit-json"]);
      assert.equal(init.code, 0, init.err);
      const answers = recorder(false);
      const result = await sealed.mca(["update", "--yes"], {
        fetcher: stackFetcher(),
        ...answers,
      });
      assert.equal(result.code, 0, result.err);
      assert.ok(
        result.out.includes(`${TASTE_LINE}${repo}@${SHA_B.slice(0, 8)}`),
      );
      assert.deepEqual(answers.asked, [TASTE_QUESTION]);
    } finally {
      sealed.cleanup();
    }
  });
});

const PINNED_NOTE = "(pinned by kit.json, not the catalog)";
const PINNED_INTERACTIVE = /pinned by kit\.json need an interactive run/;

describe("the commit a default skill installs at", () => {
  test("an unsealed kit.json cannot move it off the catalog pin", async () => {
    mergeKit(world.ws, { entries: [kitEntry()] });
    const fetcher = fetcherFor();
    const result = await world.mca(["update", "--yes"], { fetcher });
    assert.equal(result.code, 0, result.err);
    assert.deepEqual(fetcher.calls.fetch, [
      { repo: DIAGRAM.repo, path: DIAGRAM.path, commit: DIAGRAM.commit },
    ]);
    assert.ok(result.out.includes(SOURCE_LINE));
    assert.ok(!result.out.includes(PINNED_NOTE));
  });

  describe("a sealed kit.json that pins another commit", () => {
    let sealed;

    beforeEach(async () => {
      sealed = makeWorld();
      sealed.box.write(
        "ws/.agents/kit.json",
        JSON.stringify({
          skills: { thirdParty: { entries: [kitEntry({ commit: SHA_B })] } },
        }),
      );
      const init = await sealed.mca([...quiet, "--trust-kit-json"]);
      assert.equal(init.code, 0, init.err);
    });

    afterEach(() => sealed.cleanup());

    test("is labelled and asked about even under --yes", async () => {
      const fetcher = fetcherFor();
      const answers = recorder(true);
      const result = await sealed.mca(["update", "--yes"], {
        fetcher,
        ...answers,
      });
      assert.equal(result.code, 0, result.err);
      assert.match(result.out, new RegExp(`@${SHA_B.slice(0, 8)}.*pinned by`));
      assert.ok(result.out.includes(PINNED_NOTE));
      assert.deepEqual(answers.asked, [QUESTION]);
      assert.equal(fetcher.calls.fetch[0].commit, SHA_B);
    });

    test("is not installed when the answer is no", async () => {
      const fetcher = fetcherFor();
      const result = await sealed.mca(["update", "--yes"], {
        fetcher,
        ...recorder(false),
      });
      assert.equal(result.code, 0, result.err);
      assert.equal(fetcher.calls.fetch.length, 0);
      assert.equal(sealed.exists(SKILL_FILE), false);
    });

    test("is not installed by a non-interactive --yes", async () => {
      const fetcher = fetcherFor();
      const result = await sealed.mca(["update", "--yes"], {
        fetcher,
        interactive: false,
      });
      assert.equal(result.code, 0, result.err);
      assert.equal(fetcher.calls.fetch.length, 0);
      assert.match(result.out, PINNED_INTERACTIVE);
      assert.doesNotMatch(result.out, /rerun with --yes/);
    });

    test("prints the skill path on the offer line", async () => {
      const result = await sealed.mca(["update", "--yes"], {
        fetcher: fetcherFor(),
        ...recorder(false),
      });
      assert.ok(result.out.includes(`path ${DIAGRAM.path}  https://`));
      assert.ok(
        result.out.includes(`/tree/${SHA_B}/${DIAGRAM.path}  ${PINNED_NOTE}`),
      );
    });
  });
});

describe("installed skills", () => {
  test("a newer upstream commit prints the diff and asks before updating", async () => {
    await world.mca(["update", "--yes"], { fetcher: fetcherFor() });
    const answers = recorder(true);
    const result = await world.mca(["update"], {
      fetcher: fetcherFor({
        files: diagramFiles("v2"),
        heads: { [DIAGRAM.repo]: SHA_B },
      }),
      ...answers,
    });
    assert.equal(result.code, 0, result.err);
    assert.match(result.out, /diagram-design: f2013f5e -> bbbbbbbb/);
    assert.match(result.out, /compare: https:\/\/github\.com\//);
    assert.deepEqual(answers.asked, ["Update diagram-design?"]);
    assert.equal(installedCommit(world.lock()), SHA_B);
    assert.match(world.read(SKILL_FILE), /v2/);
  });
});

describe("partial failures", () => {
  const ANIMATE = "emilkowalski/skills";
  const animateFiles = (note) => ({
    [`${ANIMATE}/skills/animate`]: [
      ["SKILL.md", `---\nname: animate\ndescription: d\n---\n${note}\n`],
    ],
  });
  const withAnimate = (extra = {}) =>
    fakeFetcher({
      files: { ...diagramFiles(), ...animateFiles("v2") },
      heads: { [ANIMATE]: SHA_B },
      ...extra,
    });
  const animateCommit = (lock) =>
    lock.thirdParty.find((item) => item.name === "animate")?.commit;

  beforeEach(async () => {
    const added = await world.mca(["skills", "add", "animate"], {
      fetcher: fakeFetcher({ files: animateFiles("v1") }),
    });
    assert.equal(added.code, 0, added.err);
  });

  test("a skill that fails to update does not stop the default skill offer", async () => {
    const result = await world.mca(["update", "--yes"], {
      fetcher: withAnimate({
        files: {
          ...diagramFiles(),
          [`${ANIMATE}/skills/animate`]: [["README.md", "x"]],
        },
      }),
    });
    assert.equal(result.code, 1);
    assert.match(result.err, /SKILL_MISSING/);
    assert.equal(world.exists(SKILL_FILE), true);
    assert.equal(installedCommit(world.lock()), DIAGRAM.commit);
  });

  test("an unexpected error in the offer still records the skills already updated", async () => {
    const fetcher = failFetchOnce(
      withAnimate(),
      () => new TypeError("boom"),
      ({ repo }) => repo === DIAGRAM.repo,
    );
    const result = await world.mca(["update", "--yes"], { fetcher });
    assert.notEqual(result.code, 0);
    assert.equal(animateCommit(world.lock()), SHA_B);
    assert.match(world.read(".agents/skills/animate/SKILL.md"), /v2/);
  });

  test("--all keeps going when one workspace fails and exits 1", async () => {
    const second = world.addWorkspace("ws2");
    await world.mca([...quiet, "--workspace", second]);
    const fetcher = failFetchOnce(
      withAnimate(),
      () => new InstallerError("GIT_FAILED", "disk full"),
      ({ repo }) => repo === DIAGRAM.repo,
    );
    const result = await world.mca(["update", "--all", "--yes"], { fetcher });
    assert.equal(result.code, 1);
    assert.match(result.err, /disk full \[GIT_FAILED\]/);
    assert.equal(world.exists(SKILL_FILE), false);
    assert.equal(existsSync(join(second, SKILL_FILE)), true);
  });
});

describe("where it runs", () => {
  test("outside a workspace it upgrades the engine only and says so", async () => {
    const fetcher = fetcherFor();
    const result = await world.mca(["update"], {
      cwd: world.box.mkdir("elsewhere"),
      fetcher,
      ...recorder(true),
    });
    assert.equal(result.code, 0, result.err);
    assert.match(result.out, /Workspace .+: synced/);
    assert.match(
      result.out,
      /Note: run mca update inside a workspace to update its skills\./,
    );
    assert.equal(fetcher.calls.fetch.length, 0);
    assert.equal(fetcher.calls.head.length, 0);
  });

  test("a kit workspace the engine does not list is named with the init instruction", async () => {
    const other = world.addWorkspace("other");
    cpSync(
      join(world.ws, ".agents", "kit.json"),
      join(other, ".agents", "kit.json"),
    );
    const result = await world.mca(["update", "--yes"], {
      cwd: other,
      fetcher: fetcherFor(),
    });
    assert.match(
      result.out,
      new RegExp(
        `Note: ${escapeRegExp(other)} is a kit workspace that is not registered with this engine; run mca init there\\.`,
      ),
    );
    assert.doesNotMatch(result.out, /did not sync/);
  });

  test("offline it notes the skipped checks and exits 0", async () => {
    await world.mca(["update", "--yes"], { fetcher: fetcherFor() });
    const result = await world.mca(["update", "--yes"], {
      fetcher: fakeFetcher({ offline: true }),
    });
    assert.equal(result.code, 0, result.err);
    assert.match(
      result.out,
      /Note: skill checks skipped \(offline or git unavailable\)\./,
    );
  });

  test("offline with a stack skill pending offers nothing and exits 0", async () => {
    writeWebRepo(world.box);
    const answers = recorder(true);
    const result = await world.mca(["update"], {
      fetcher: fakeFetcher({ offline: true }),
      ...answers,
    });
    assert.equal(result.code, 0, result.err);
    assert.match(result.out, /Note: skill checks skipped/);
    assert.equal(result.out.includes(TASTE_LINE), false);
    assert.equal(answers.asked.includes(TASTE_QUESTION), false);
    assert.equal(world.exists(TASTE_FILE), false);
  });

  test("offline with a default skill pending notes it and exits 0", async () => {
    const result = await world.mca(["update", "--yes"], {
      fetcher: fakeFetcher({ offline: true }),
    });
    assert.equal(result.code, 0, result.err);
    assert.match(result.out, /Note: skill checks skipped/);
    assert.equal(world.exists(SKILL_FILE), false);
  });

  test("--rollback is a usage error that names upgrade --rollback", async () => {
    const result = await world.mca(["update", "--rollback"]);
    assert.equal(result.code, 2);
    assert.match(result.err, /mca upgrade --rollback/);
  });
});

describe("--all", () => {
  let second;

  const secondHas = () => existsSync(join(second, SKILL_FILE));

  beforeEach(async () => {
    second = world.addWorkspace("ws2");
    await world.mca([...quiet, "--workspace", second]);
  });

  test("without it only the current workspace is offered the skill", async () => {
    const answers = recorder(true);
    await world.mca(["update"], { fetcher: fetcherFor(), ...answers });
    assert.deepEqual(answers.asked, [QUESTION]);
    assert.equal(world.exists(SKILL_FILE), true);
    assert.equal(secondHas(), false);
  });

  test("with it every registered workspace gets one question round", async () => {
    const answers = recorder(true);
    const result = await world.mca(["update", "--all"], {
      fetcher: fetcherFor(),
      ...answers,
    });
    assert.equal(result.code, 0, result.err);
    assert.deepEqual(answers.asked, [QUESTION, QUESTION]);
    assert.equal(world.exists(SKILL_FILE), true);
    assert.equal(secondHas(), true);
    assert.ok(result.out.includes(`Skills in ${world.ws}`));
    assert.ok(result.out.includes(`Skills in ${second}`));
  });

  test("with it, outside a workspace, still updates every registered one", async () => {
    const result = await world.mca(["update", "--all", "--yes"], {
      cwd: world.box.mkdir("elsewhere"),
      fetcher: fetcherFor(),
    });
    assert.equal(result.code, 0, result.err);
    assert.equal(world.exists(SKILL_FILE), true);
    assert.equal(secondHas(), true);
  });

  test("offline it prints the note once and exits 0", async () => {
    const result = await world.mca(["update", "--all", "--yes"], {
      fetcher: fakeFetcher({ offline: true }),
    });
    assert.equal(result.code, 0, result.err);
    assert.equal(result.out.match(/Note: skill checks skipped/g).length, 1);
  });
});

describe("the permissions question", () => {
  const ANSWERS = [
    [true, "on", true],
    [false, "off", false],
  ];

  for (const [reply, stored, hasRules] of ANSWERS) {
    test(`update asks once while unanswered and stores ${stored}`, async () => {
      unanswer(world);
      const first = permissionAnswer(reply);
      const result = await world.mca(["update"], {
        fetcher: fetcherFor(),
        ...first,
      });
      assert.equal(result.code, 0, result.err);
      assert.equal(permissionAsks(first), 1);
      assert.equal(world.json(".agents/kit.json").permissions.defaults, stored);
      const allow = world.json(SETTINGS).permissions?.allow ?? [];
      assert.equal(allow.includes("WebSearch"), hasRules);
      assert.equal(
        world.entry(SETTINGS).items?.[ALLOW] !== undefined,
        hasRules,
      );
      const second = permissionAnswer(!reply);
      await world.mca(["update"], { fetcher: fetcherFor(), ...second });
      assert.equal(permissionAsks(second), 0);
      assert.equal(world.json(".agents/kit.json").permissions.defaults, stored);
    });
  }

  test("update never asks when the answer is already stored", async () => {
    const recorded = permissionAnswer(true);
    await world.mca(["update"], { fetcher: fetcherFor(), ...recorded });
    assert.equal(permissionAsks(recorded), 0);
  });

  test("update in an agent session leaves the question open", async () => {
    unanswer(world);
    const recorded = permissionAnswer(true);
    const result = await world.mca(["update", "--yes"], {
      fetcher: fetcherFor(),
      ...recorded,
      interactive: true,
      env: {
        HOME: world.home,
        MCA_ENGINE_HOME: world.engine,
        CLAUDE_CODE_SESSION_ID: "x",
      },
    });
    assert.equal(result.code, 0, result.err);
    assert.equal(permissionAsks(recorded), 0);
    assert.match(result.out, /permissions are not answered/);
    assert.equal(world.json(".agents/kit.json").permissions, undefined);
  });

  test("update --yes answers on without asking", async () => {
    unanswer(world);
    const recorded = permissionAnswer(false);
    const result = await world.mca(["update", "--yes"], {
      fetcher: fetcherFor(),
      ...recorded,
    });
    assert.equal(result.code, 0, result.err);
    assert.equal(permissionAsks(recorded), 0);
    assert.equal(world.json(".agents/kit.json").permissions.defaults, "on");
    assert.ok(world.json(SETTINGS).permissions.allow.includes("WebSearch"));
  });

  for (const argv of [["update"], ["update", "--yes"]]) {
    test(`a shell that is not interactive leaves the answer unset and says how to set it: ${argv.join(" ")}`, async () => {
      unanswer(world);
      const result = await world.mca(argv, {
        fetcher: fetcherFor(),
        interactive: false,
      });
      assert.equal(result.code, 0, result.err);
      assert.match(result.out, /permissions are not answered/);
      assert.match(result.out, /run mca permissions on in your own terminal/);
      assert.equal(world.json(".agents/kit.json").permissions, undefined);
    });
  }

  test("the question names the workspace and lists the rules it would add", async () => {
    unanswer(world);
    const recorded = permissionAnswer(true);
    const result = await world.mca(["update"], {
      fetcher: fetcherFor(),
      ...recorded,
    });
    assert.match(result.out, /Permissions in .*[\\/]ws/);
    assert.match(result.out, /Permissions: not set yet; these \d+ rules/);
    assert.match(result.out, /kit: node \.agents\/core\/bin\/mca\.mjs doctor/);
  });
});

describe("accept all", () => {
  beforeEach(async () => {
    await world.mca(answered);
    answerProgramConsent(world, "refused");
  });

  const catalogFiler = () => fakeFetcher({ files: catalogFiles() });

  const installedAt = (sha) =>
    world.lock().thirdParty.filter((item) => item.commit === sha).length;

  const asksOf = (prompt, verb) =>
    prompt.questions.filter((question) => question.startsWith(verb));

  async function outdatedSkills() {
    writeExpoApp(world.box);
    await world.mca(["update", "--yes"], { fetcher: catalogFiler() });
    const owned = world.lock().thirdParty;
    const heads = Object.fromEntries(owned.map((item) => [item.repo, SHA_B]));
    return {
      owned,
      fetcher: fakeFetcher({ files: catalogFiles("v2"), heads }),
    };
  }

  async function offerCount() {
    writeExpoApp(world.box);
    const probe = scriptedPrompt([]);
    await world.mca(["update"], { fetcher: catalogFiler(), ...probe.extra });
    return probe.questions.length;
  }

  const ROWS = [
    ["a on the first", ["a"], () => 1, (total) => total, true],
    ["all on the first", ["all"], () => 1, (total) => total, true],
    ["upper case", ["ALL"], () => 1, (total) => total, true],
    ["y then a", ["y", "a"], () => 2, (total) => total, true],
    ["n then a", ["n", "a"], () => 2, (total) => total - 1, true],
    ["unknown then a", ["x", "a"], () => 2, (total) => total - 1, true],
    ["nothing typed", [], (total) => total, () => 0, false],
    ["y, n, x", ["y", "n", "x"], (total) => total, () => 1, false],
  ];

  for (const [label, replies, expectAsks, expectDone, all] of ROWS) {
    test(`skill updates, ${label}`, async () => {
      const { owned, fetcher } = await outdatedSkills();
      const prompt = scriptedPrompt(replies);
      const result = await world.mca(["update"], { fetcher, ...prompt.extra });
      assert.equal(result.code, 0, result.err);
      const updates = asksOf(prompt, "Update ");
      assert.equal(updates.length, expectAsks(owned.length));
      assert.ok(updates.every((question) => question.endsWith("[y/N/a]")));
      assert.equal(installedAt(SHA_B), expectDone(owned.length));
      const auto = result.out
        .split("\n")
        .filter((line) => line.endsWith("? yes (all)"));
      const expected = all ? owned.length - expectAsks(owned.length) : 0;
      assert.equal(auto.length, expected);
    });

    test(`skill offers, ${label}`, async () => {
      const total = await offerCount();
      const prompt = scriptedPrompt(replies);
      const result = await world.mca(["update"], {
        fetcher: catalogFiler(),
        ...prompt.extra,
      });
      assert.equal(result.code, 0, result.err);
      assert.equal(prompt.questions.length, expectAsks(total));
      assert.ok(
        prompt.questions.every((question) => question.endsWith("[y/N/a]")),
      );
      assert.equal(world.lock().thirdParty.length, expectDone(total));
    });
  }

  const diagramHeads = { [DIAGRAM.repo]: SHA_B };
  const diagramFetcher = () =>
    fakeFetcher({ files: catalogFiles("v2"), heads: diagramHeads });
  const lockAt = (root) =>
    JSON.parse(readFileSync(join(root, ".agents", "kit.lock.json"), "utf8"));

  test("an a on updates covers the offers that follow", async () => {
    await world.mca(["skills", "add", "gestures", "--yes"], {
      fetcher: catalogFiler(),
    });
    await world.mca(["skills", "add", "animate-expo", "--yes"], {
      fetcher: catalogFiler(),
    });
    const fetcher = fakeFetcher({
      files: catalogFiles("v2"),
      heads: { "emilkowalski/skills": SHA_B },
    });
    const prompt = scriptedPrompt(["a"]);
    const result = await world.mca(["update"], { fetcher, ...prompt.extra });
    assert.equal(result.code, 0, result.err);
    assert.equal(prompt.questions.length, 1);
    assert.ok(prompt.questions[0].startsWith("Update "));
    assert.ok(result.out.includes(`${QUESTION} yes (all)`));
    assert.equal(installedAt(SHA_B), 2);
    assert.equal(world.exists(SKILL_FILE), true);
  });

  test("an a reaches the next workspace of --all, permissions included", async () => {
    const second = world.addWorkspace("ws2");
    await world.mca([...answered, "--workspace", second]);
    await world.mca(["update", "--all", "--yes"], {
      fetcher: catalogFiler(),
    });
    unanswerAt(second);
    const prompt = scriptedPrompt(["a"]);
    const result = await world.mca(["update", "--all"], {
      fetcher: diagramFetcher(),
      ...prompt.extra,
    });
    assert.equal(result.code, 0, result.err);
    assert.deepEqual(prompt.questions, ["Update diagram-design? [y/N/a]"]);
    assert.ok(result.out.includes("Update diagram-design? yes (all)"));
    assert.ok(result.out.includes(`${PERMISSIONS_QUESTION} yes (all)`));
    assert.equal(installedAt(SHA_B), 1);
    const owned = lockAt(second).thirdParty;
    assert.equal(
      owned.find((item) => item.name === "diagram-design").commit,
      SHA_B,
    );
    assert.equal(
      JSON.parse(readFileSync(join(second, ".agents", "kit.json"), "utf8"))
        .permissions.defaults,
      "on",
    );
  });

  test("an a never answers a pinned skill's update", async () => {
    const sealed = makeWorld();
    try {
      const { name, repo, path, license } = catalogEntry("diagram-design");
      writeExpoApp(sealed.box);
      const pin = { name, repo, path, license, commit: SHA_B };
      sealed.box.write(
        "ws/.agents/kit.json",
        JSON.stringify({
          skills: { thirdParty: { entries: [{ ...pin, autoInstall: true }] } },
        }),
      );
      const init = await sealed.mca([...answered, "--trust-kit-json"], {
        fetcher: catalogFiler(),
      });
      assert.equal(init.code, 0, init.err);
      answerProgramConsent(sealed, "refused");
      await sealed.mca(["skills", "add", "diagram-design"], {
        fetcher: catalogFiler(),
        ...scriptedPrompt(["y"]).extra,
      });
      const prompt = scriptedPrompt(["a", "n"]);
      const result = await sealed.mca(["update"], {
        fetcher: fakeFetcher({
          files: catalogFiles("v2"),
          heads: { [repo]: "c".repeat(40) },
        }),
        ...prompt.extra,
      });
      assert.equal(result.code, 0, result.err);
      assert.ok(
        prompt.questions.some((question) =>
          /^Update diagram-design .*pinned by kit\.json.*\[y\/N\]$/.test(
            question,
          ),
        ),
        prompt.questions.join("\n"),
      );
      assert.ok(!/Update diagram-design.*yes \(all\)/.test(result.out));
    } finally {
      sealed.cleanup();
    }
  });

  test("an a never answers a sealed pin, which stays y/N", async () => {
    const sealed = makeWorld();
    try {
      const { name, repo, path, license } = catalogEntry("diagram-design");
      writeExpoApp(sealed.box);
      sealed.box.write(
        "ws/.agents/kit.json",
        JSON.stringify({
          skills: {
            thirdParty: {
              entries: [
                { name, repo, path, license, commit: SHA_B, autoInstall: true },
              ],
            },
          },
        }),
      );
      const init = await sealed.mca([...answered, "--trust-kit-json"]);
      assert.equal(init.code, 0, init.err);
      answerProgramConsent(sealed, "refused");
      const prompt = scriptedPrompt(["a", "a"]);
      const result = await sealed.mca(["update"], {
        fetcher: catalogFiler(),
        ...prompt.extra,
      });
      assert.equal(result.code, 0, result.err);
      assert.equal(prompt.questions.at(-1), `${QUESTION} [y/N]`);
      assert.equal(prompt.questions.length, 2);
      assert.equal(sealed.exists(SKILL_FILE), false);
      assert.ok(!result.out.includes(`${QUESTION} yes (all)`));
    } finally {
      sealed.cleanup();
    }
  });

  test("a shell that is not interactive answers every kinded question no and says so", async () => {
    const prompt = scriptedPrompt(["a"]);
    const result = await world.mca(["update"], {
      fetcher: catalogFiler(),
      ...prompt.extra,
      interactive: false,
    });
    assert.equal(result.code, 0, result.err);
    assert.deepEqual(prompt.questions, []);
    assert.match(result.out, /not interactive/);
    assert.equal(world.exists(SKILL_FILE), false);
  });
});
