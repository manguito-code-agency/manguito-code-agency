import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PERMISSIONS_QUESTION } from "../../src/installer/permissions.mjs";
import { unanswer } from "../helpers/allow-rules.mjs";
import { ESC } from "../helpers/fake-terminal.mjs";
import {
  DOWN,
  ENTER,
  screenTerminal as terminal,
} from "../helpers/screen-terminal.mjs";
import { scriptedPrompt } from "../helpers/scripted-prompt.mjs";
import {
  DIAGRAM,
  SHA_B,
  answerProgramConsent,
  catalogFiles,
  clonePackage,
  failFetchOnce,
  fakeFetcher,
  makeWorld,
  repoRelease,
  snapshotTree,
  writeExpoApp,
} from "../helpers/mca-fixture.mjs";
import { InstallerError } from "../../src/installer/confine.mjs";

const CTRL_C = "\u0003";
const INIT = ["init", "--yes", "--no-third-party", "--statusline", "off"];
const EMIL = "emilkowalski/skills";
const OWNED = ["animate-expo", "gestures"];
const OFFER = "diagram-design";
const LEFT = "Skills left as they were.";
const LICENCE_QUESTION =
  "Update gestures (licence not declared -> GPL-3.0)? [y/N]";

let world;

const catalogFetcher = () => fakeFetcher({ files: catalogFiles() });

const newer = (edit = () => {}, extra = {}) => {
  const files = catalogFiles("v2");
  edit(files);
  return fakeFetcher({ files, heads: { [EMIL]: SHA_B }, ...extra });
};

const fileKey = (name) => `${EMIL}/skills/${name}`;

const setFile = (files, name, path, content) => {
  const rest = files[fileKey(name)].filter(([file]) => file !== path);
  files[fileKey(name)] = content === null ? rest : [...rest, [path, content]];
};

const skillFile = (name, frontmatter) =>
  `---\nname: ${name}\ndescription: d\n${frontmatter}---\nv2\n`;

const relicensed =
  (licence = "GPL-3.0") =>
  (files) =>
    setFile(
      files,
      "gestures",
      "SKILL.md",
      skillFile("gestures", `license: ${licence}\n`),
    );

const locked = (name) =>
  world.lock().thirdParty.find((item) => item.name === name);

const updated = () =>
  world
    .lock()
    .thirdParty.filter((item) => item.commit === SHA_B)
    .map((item) => item.name)
    .sort();

const kitEntry = (name) =>
  world
    .json(".agents/kit.json")
    .skills.thirdParty.entries.find((entry) => entry.name === name);

async function run(argv, term, fetcher = newer()) {
  const result = await world.mca(argv, { fetcher, ...term.extra });
  assert.equal(result.code, 0, result.err);
  return result;
}

async function install(files = catalogFiles()) {
  for (const name of OWNED) {
    const result = await world.mca(["skills", "add", name, "--yes"], {
      fetcher: fakeFetcher({ files }),
    });
    assert.equal(result.code, 0, result.err);
  }
}

beforeEach(async () => {
  world = makeWorld();
  await world.mca(INIT);
  answerProgramConsent(world, "refused");
});

afterEach(() => world.cleanup());

describe("one screen for updates and offers", () => {
  beforeEach(() => install());

  const summary = (text) => `${text}. Apply? [Y/n]`;
  const ALL = summary("2 updates, 1 new skill");
  const NO_OFFER = [DOWN, DOWN, " ", ENTER];
  const LEFT_OUT = summary("2 updates, 0 new skills, 1 not wanted");
  const NONE = summary("0 updates, 0 new skills, 1 not wanted");
  const PICKS = [
    ["Enter takes the pre-ticks", [ENTER], [""], [ALL], OWNED, "installed"],
    ["yes typed", [ENTER], ["y"], [ALL], OWNED, "installed"],
    ["YES typed", [ENTER], ["YES"], [ALL], OWNED, "installed"],
    ["a after n", ["n", "a", ENTER], [""], [ALL], OWNED, "installed"],
    [
      "an unticked update is skipped",
      [" ", ENTER],
      [""],
      [summary("1 update, 1 new skill")],
      ["gestures"],
      "installed",
    ],
    ["an unticked offer", NO_OFFER, [""], [LEFT_OUT], OWNED, "declined"],
    ["nothing ticked", ["n", ENTER], [""], [NONE], [], "declined"],
    ["unticked, then no", NO_OFFER, ["n"], [LEFT_OUT], [], "untouched"],
    ["nothing ticked, then no", ["n", ENTER], ["n"], [NONE], [], "untouched"],
    ["no at the summary", [ENTER], ["n"], [ALL], [], "untouched"],
    ["anything else typed", [ENTER], ["x"], [ALL], [], "untouched"],
  ];

  const offerState = () => {
    if (locked(OFFER)) return "installed";
    return kitEntry(OFFER)?.autoInstall === false ? "declined" : "untouched";
  };

  for (const argv of [["update"], ["skills", "update"]]) {
    for (const [name, keys, replies, asked, moved, offer] of PICKS) {
      test(`${argv.join(" ")}: ${name}`, async () => {
        const term = terminal({ keys, replies });
        await run(argv, term);
        assert.equal(term.screens.length, 1);
        assert.deepEqual(term.questions, asked);
        assert.deepEqual(updated(), moved);
        assert.equal(offerState(), offer);
        assert.equal(term.input.isRaw, false);
      });
    }
  }

  test("only unticked updates ask nothing", async () => {
    await world.mca(["skills", "remove", OFFER]);
    const term = terminal({ keys: ["n", ENTER] });
    await run(["update"], term);
    assert.deepEqual(term.questions, []);
    assert.deepEqual(updated(), []);
  });

  test("rows carry commits, tags, licence and pre-ticks", async () => {
    const term = terminal({ keys: ["q"] });
    const result = await run(["update"], term);
    const screen = term.screens[0];
    const old = locked("gestures").commit.slice(0, 8);
    assert.match(screen, /\[x\] animate-expo/);
    assert.match(screen, new RegExp(`gestures - ${old} -> bbbbbbbb`));
    assert.match(screen, /update {2}license MIT/);
    assert.match(screen, /\[x\] diagram-design - cathrynlavery/);
    assert.match(screen, /new {2}license MIT/);
    assert.match(result.out, /compare: https:\/\/github\.com\//);
    assert.match(result.out, /New default skill: diagram-design/);
  });

  test("next run offers the update again, not the unticked skill", async () => {
    await run(["update"], terminal({ keys: [" ", DOWN, DOWN, " ", ENTER] }));
    assert.equal(kitEntry("animate-expo"), undefined);
    const term = terminal({ keys: ["q"] });
    await run(["update"], term);
    assert.match(term.screens[0], /\[x\] animate-expo/);
    assert.doesNotMatch(term.screens[0], /diagram-design/);
  });

  test("skills add by name gets an unticked skill back", async () => {
    await run(["skills", "add"], terminal({ keys: ["n", ENTER] }));
    await run(["skills", "add", OFFER], terminal(), catalogFetcher());
    assert.ok(locked(OFFER));
  });

  test("without raw mode a no records nothing", async () => {
    await run(["update"], terminal({ raw: false }));
    assert.equal(kitEntry(OFFER), undefined);
  });

  test("a skill updated from the screen stays on the screen", async () => {
    await run(["update"], terminal());
    assert.equal(kitEntry("gestures").updatedTo, SHA_B);
    const term = terminal({ keys: ["q"] });
    const heads = { [EMIL]: "c".repeat(40) };
    await run(["update"], term, newer(undefined, { heads }));
    assert.match(term.screens[0], /\[x\] gestures - bbbbbbbb -> cccccccc/);
  });

  const CANCELS = [
    ["q", "q", []],
    ["Esc", ESC, []],
    ["Ctrl-C", CTRL_C, ["SIGINT"]],
  ];
  for (const argv of [["update"], ["skills", "update"]]) {
    for (const [name, key, kills] of CANCELS) {
      test(`${argv.join(" ")}: ${name} changes nothing`, async () => {
        const before = snapshotTree(world.ws);
        const term = terminal({ keys: ["a", key] });
        const result = await run(argv, term);
        assert.ok(result.out.includes(LEFT), result.out);
        assert.deepEqual(term.questions, []);
        assert.deepEqual(term.signals.kills, kills);
        assert.equal(term.input.isRaw, false);
        assert.deepEqual(snapshotTree(world.ws), before);
      });
    }
  }

  test("--yes shows no screen and applies as before", async () => {
    const term = terminal();
    await run(["update", "--yes"], term);
    assert.deepEqual(term.log, []);
    assert.deepEqual(updated(), OWNED);
  });

  test("no terminal shows no screen and changes nothing", async () => {
    const term = terminal();
    const result = await world.mca(["update"], {
      fetcher: newer(),
      ...term.extra,
      interactive: false,
    });
    assert.equal(result.code, 0, result.err);
    assert.match(result.out, /not interactive/);
    assert.deepEqual(term.log, []);
    assert.deepEqual(updated(), []);
  });

  test("without raw mode the y/N/a questions stay", async () => {
    const term = terminal({ raw: false, replies: ["a"] });
    await run(["update"], term);
    assert.deepEqual(term.screens, []);
    assert.deepEqual(term.questions, [
      "Update animate-expo? [y/N/a]",
      "Install diagram-design (MIT)? [y/N/a]",
    ]);
    assert.deepEqual(updated(), OWNED);
  });

  test("the permissions question comes after the screen", async () => {
    unanswer(world);
    const term = terminal();
    await run(["update"], term);
    assert.deepEqual(term.log, [
      "screen",
      summary("2 updates, 1 new skill"),
      `${PERMISSIONS_QUESTION} [y/N]`,
    ]);
    assert.equal(world.json(".agents/kit.json").permissions.defaults, "off");
  });

  test("a failed offer fetch leaves the rest usable", async () => {
    const fetcher = failFetchOnce(
      newer(),
      () => new InstallerError("FETCH_FAILED", "cut off"),
      (request) => request.repo === DIAGRAM.repo,
    );
    const result = await run(["update"], terminal(), fetcher);
    assert.match(result.out, /Note: diagram-design: cut off \[FETCH_FAILED\]/);
    assert.deepEqual(updated(), OWNED);
    assert.equal(kitEntry(OFFER), undefined);
  });
});

describe("a network failure on one skill", () => {
  beforeEach(async () => {
    await install();
    await world.mca(["skills", "add", OFFER, "--yes"], {
      fetcher: catalogFetcher(),
    });
  });

  const CASES = [
    [["update"], 0, "out", /Note: diagram-design: network unreachable/],
    [["skills", "update"], 1, "err", /mca: diagram-design: network unreach/],
  ];
  for (const [argv, code, stream, message] of CASES) {
    test(`${argv.join(" ")} still applies the others`, async () => {
      const term = terminal();
      const result = await world.mca(argv, {
        fetcher: newer(),
        ...term.extra,
      });
      assert.equal(result.code, code, result.err);
      assert.match(result[stream], message);
      assert.deepEqual(updated(), OWNED);
    });
  }

  test("every check failing shows the offline note and no screen", async () => {
    const term = terminal();
    const result = await run(["update"], term, fakeFetcher({ offline: true }));
    assert.match(result.out, /skill checks skipped/);
    assert.deepEqual(term.log, []);
  });
});

describe("a licence change", () => {
  const licenceFiles = (content) => {
    const files = catalogFiles();
    if (content !== null) setFile(files, "gestures", "LICENSE", content);
    return files;
  };
  const licenceFile = (content) => (files) =>
    setFile(files, "gestures", "LICENSE", content);

  const SOURCES = [
    ["a new license line", null, relicensed(), "not declared -> GPL-3.0"],
    ["a changed licence file", "MIT", licenceFile("GPL"), "files changed"],
    ["a new licence file", null, licenceFile("GPL"), "files changed"],
    ["a removed licence file", "MIT", licenceFile(null), "files changed"],
  ];

  for (const [name, installed, edit, text] of SOURCES) {
    test(`${name} is kept off the screen and Enter keeps the old`, async () => {
      await install(licenceFiles(installed));
      const term = terminal({ keys: ["a", ENTER] });
      await run(["skills", "update"], term, newer(edit));
      assert.doesNotMatch(term.screens[0], /gestures/);
      assert.match(term.questions.at(-1), /^Update gestures \(licence /);
      assert.ok(term.questions.at(-1).includes(text), term.questions.at(-1));
      assert.ok(term.questions.at(-1).endsWith("[y/N]"));
      assert.deepEqual(updated(), ["animate-expo"]);
    });
  }

  const REPLIES = [
    ["Enter", "", ["animate-expo"]],
    ["a", "a", ["animate-expo"]],
    ["all", "all", ["animate-expo"]],
    ["y", "y", OWNED],
  ];
  for (const [name, reply, moved] of REPLIES) {
    test(`${name} at its own question`, async () => {
      await install();
      const term = terminal({ replies: ["", reply] });
      await run(["update"], term, newer(relicensed()));
      assert.equal(term.questions[1], LICENCE_QUESTION);
      assert.deepEqual(updated(), moved);
      const want = moved.includes("gestures") ? "GPL-3.0" : "MIT";
      assert.equal(locked("gestures").license, want);
    });
  }

  test("an a without raw mode never reaches it", async () => {
    await install();
    const term = scriptedPrompt(["a"]);
    await run(["skills", "update"], term, newer(relicensed()));
    assert.deepEqual(term.questions, [
      "Update animate-expo? [y/N/a]",
      LICENCE_QUESTION,
    ]);
    assert.deepEqual(updated(), ["animate-expo"]);
  });

  test("a catalog licence change is asked on its own", async () => {
    await install();
    const pkg = clonePackage(world.box, {
      version: "9.9.9",
      lists: [repoRelease],
    });
    const file = join(pkg, "payload", "core", "skills-catalog.json");
    const catalog = JSON.parse(readFileSync(file, "utf8"));
    catalog.skills.find((entry) => entry.name === "gestures").license = "ISC";
    writeFileSync(file, JSON.stringify(catalog));
    const term = terminal();
    const result = await world.mca(["update"], {
      packageRoot: pkg,
      fetcher: newer(),
      ...term.extra,
    });
    assert.equal(result.code, 0, result.err);
    assert.equal(
      term.questions.at(-1),
      "Update gestures (licence MIT -> ISC)? [y/N]",
    );
    assert.deepEqual(updated(), ["animate-expo"]);
  });

  test("hostile licence text cannot drive the terminal", async () => {
    await install();
    const term = terminal({ keys: ["q"] });
    const apart = terminal();
    const hostile = relicensed(`x${ESC}]0;t\u0007\u202ey`);
    await run(["skills", "update", "gestures"], term, newer(hostile));
    const result = await run(["skills", "update"], apart, newer(hostile));
    const shown = [...term.questions, ...apart.questions, result.out];
    assert.equal(term.questions.length, 1);
    assert.equal(apart.questions.length, 2);
    for (const text of shown) {
      for (const bad of [ESC, "\u0007", "\u202e"]) {
        assert.ok(!text.includes(bad), JSON.stringify(text));
      }
    }
  });
});

describe("a sealed pin", () => {
  async function pin(name) {
    const entry = {
      name,
      repo: EMIL,
      path: `skills/${name}`,
      license: "MIT",
      commit: "d".repeat(40),
      autoInstall: true,
    };
    const file = join(world.ws, ".agents", "kit.json");
    const kit = JSON.parse(readFileSync(file, "utf8"));
    kit.skills = { thirdParty: { entries: [entry] } };
    writeFileSync(file, JSON.stringify(kit));
    const init = await world.mca([...INIT, "--trust-kit-json"]);
    assert.equal(init.code, 0, init.err);
  }

  const REPLIES = [
    ["Enter", "", ["animate-expo"]],
    ["a", "a", ["animate-expo"]],
    ["y", "y", OWNED],
  ];
  for (const [name, reply, moved] of REPLIES) {
    test(`an installed one is asked after the screen: ${name}`, async () => {
      await install();
      await pin("gestures");
      const term = terminal({ keys: ["a", ENTER], replies: ["", reply] });
      await run(["update"], term);
      assert.doesNotMatch(term.screens[0], /gestures/);
      assert.match(
        term.questions[1],
        /^Update gestures \(\(pinned by kit\.json, not the catalog\)\)\? \[y\/N\]$/,
      );
      assert.deepEqual(updated(), moved);
    });
  }

  test("an offered one is asked after the screen", async () => {
    await pin("review-animations");
    writeExpoApp(world.box);
    const term = terminal({ keys: ["a", ENTER] });
    await run(["update"], term, catalogFetcher());
    assert.doesNotMatch(term.screens[0], /review-animations/);
    assert.equal(
      term.questions.at(-1),
      "Install review-animations (MIT)? [y/N]",
    );
    assert.equal(locked("review-animations"), undefined);
  });
});

describe("skills add with no name", () => {
  test("offers on the screen and installs on Enter", async () => {
    const term = terminal();
    await run(["skills", "add"], term, catalogFetcher());
    assert.match(term.screens[0], /\[x\] diagram-design/);
    assert.deepEqual(term.questions, ["0 updates, 1 new skill. Apply? [Y/n]"]);
    assert.ok(locked(OFFER));
  });

  test("never lists updates", async () => {
    await install();
    const term = terminal({ keys: ["q"] });
    await run(["skills", "add"], term);
    assert.doesNotMatch(term.screens[0], /gestures/);
  });

  test("asks y/N/a without raw mode", async () => {
    const term = scriptedPrompt(["y"]);
    await run(["skills", "add"], term, catalogFetcher());
    assert.deepEqual(term.questions, ["Install diagram-design (MIT)? [y/N/a]"]);
    assert.ok(locked(OFFER));
  });

  test("says when there is nothing to offer", async () => {
    await run(["skills", "add"], terminal(), catalogFetcher());
    const result = await run(["skills", "add"], terminal(), catalogFetcher());
    assert.match(result.out, /No new skills to offer\./);
  });

  const CUT_OFF = [
    ["after an install", true, "earlier changes stay"],
    ["before any install", false, "nothing changed"],
  ];
  for (const [name, late, outcome] of CUT_OFF) {
    test(`a download cut off ${name} says what stayed`, async () => {
      writeExpoApp(world.box);
      const fetcher = failFetchOnce(
        catalogFetcher(),
        () => new InstallerError("FETCH_FAILED", "cut off"),
        (request) => !late || request.repo === DIAGRAM.repo,
      );
      const term = scriptedPrompt(["a"]);
      const result = await world.mca(["skills", "add"], {
        fetcher,
        ...term.extra,
      });
      assert.equal(result.code, 1);
      assert.ok(result.err.includes(`(offline? ${outcome})`), result.err);
      assert.equal(world.lock().thirdParty.length > 0, late);
    });
  }

  test("without a terminal it is still a usage error", async () => {
    const result = await world.mca(["skills", "add"], {
      fetcher: catalogFetcher(),
      interactive: false,
    });
    assert.equal(result.code, 2);
    assert.match(result.err, /Usage: mca skills/);
  });
});

describe("a long list", () => {
  beforeEach(() => writeExpoApp(world.box));

  test("fits a narrow terminal and Enter takes it all", async () => {
    const term = terminal({ columns: 30, rows: 10 });
    await run(["skills", "add"], term, catalogFetcher());
    const lines = term.screens[0].split("\n");
    assert.ok(lines.length <= 10, `${lines.length} lines`);
    for (const line of lines) assert.ok(line.length <= 29, line);
    const total = world.lock().thirdParty.length;
    assert.ok(total > 8, `${total} installed`);
    assert.match(term.questions[0], new RegExp(`${total} new skills`));
  });

  test("helper script consent is asked after the summary", async () => {
    answerProgramConsent(world, "missing");
    const term = terminal();
    await run(["update"], term, catalogFetcher());
    assert.equal(term.log[0], "screen");
    assert.match(term.log[1], /Apply\? \[Y\/n\]$/);
    assert.ok(term.log.slice(2).every((line) => /helper scripts/.test(line)));
    assert.ok(term.log.length > 2);
  });
});
