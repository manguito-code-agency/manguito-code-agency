import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  chmodSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { currentVersion, versionFolders } from "../../src/installer/engine.mjs";
import {
  catalogFiles,
  diagramFiles,
  fakeFetcher,
  makeWorld,
  stackSkillNames,
  writeWebRepo,
  recordAnswer,
} from "../helpers/mca-fixture.mjs";
import { installImpeccable } from "../helpers/impeccable-program.mjs";
import { unanswer, writePnpmRepo } from "../helpers/allow-rules.mjs";
import { escapeRegExp, onWindows, posixOnly } from "../helpers/platform.mjs";

let world;

beforeEach(async () => {
  world = makeWorld();
  await world.mca(["init", "--yes", "--no-third-party"]);
});

afterEach(() => {
  chmodSync(world.engine, 0o700);
  world.cleanup();
});

function statusOf(out, id) {
  const line = out.split("\n").find((l) => l.slice(5).startsWith(`${id}:`));
  return { status: line?.slice(0, 4).trim(), line };
}

async function doctor(extra = []) {
  const result = await world.mca(["doctor", ...extra]);
  return { ...result, check: (id) => statusOf(result.out, id) };
}

test("a fresh install is healthy", async () => {
  const result = await doctor();
  assert.equal(result.code, 0, result.out);
  assert.doesNotMatch(result.out, /^FAIL/m);
  for (const id of [
    "engine",
    "engine-permissions",
    "engine-drift",
    "links",
    "git",
    "budget",
    "claude-import",
    "auto-memory",
    "connectors",
    "registry",
    "workspace-version",
    "report-pdf",
  ]) {
    assert.equal(result.check(id).status, "OK", id);
  }
  assert.match(result.out, /harnesses: claude: /);
});

test("status summarizes engine, version, harnesses, connectors, links and skills", async () => {
  const result = await world.mca(["status"]);
  assert.equal(result.code, 0);
  assert.match(result.out, new RegExp(`Engine: ${escapeRegExp(world.engine)}`));
  assert.match(result.out, /\(up to date\)/);
  assert.match(result.out, /Apps: claude, antigravity/);
  assert.match(result.out, /Connectors: chrome-devtools: off/);
  assert.match(result.out, /Links and copies: 69/);
  assert.match(result.out, /Extra skills: none/);
  assert.match(result.out, /Registered: yes/);
});

test("hand edits inside the engine are reported as drift", async () => {
  const id = currentVersion(world.engine);
  const file = join(
    world.engine,
    "versions",
    id,
    "payload",
    "core",
    "rules",
    "git.md",
  );
  chmodSync(file, 0o644);
  writeFileSync(file, "tampered");
  chmodSync(file, 0o444);
  const result = await doctor();
  assert.equal(result.code, 1);
  assert.equal(result.check("engine-drift").status, "FAIL");
  assert.match(result.out, /modified payload\/core\/rules\/git\.md/);
});

test("a missing link is reported", async () => {
  rmSync(join(world.ws, ".claude", "skills", "mca-plan"), {
    recursive: true,
  });
  const result = await doctor();
  assert.equal(result.code, 1);
  assert.match(
    result.check("links").line,
    /\.claude\/skills\/mca-plan \((?:broken or )?missing\)/,
  );
});

test("a workspace that became a git work tree fails", async () => {
  world.box.mkdir("ws", ".git");
  const result = await doctor(["--workspace", world.ws]);
  assert.equal(result.code, 1);
  assert.equal(result.check("git").status, "FAIL");
});

test("auto-memory switched on in settings is flagged", async () => {
  const settings = world.json(".claude/settings.json");
  settings.autoMemoryEnabled = true;
  world.box.write("ws/.claude/settings.json", JSON.stringify(settings));
  const result = await doctor();
  assert.equal(result.check("auto-memory").status, "WARN");
});

test("a workspace behind the engine is flagged", async () => {
  const lock = world.lock();
  lock.engineVersion = "0.0.1";
  world.box.write("ws/.agents/kit.lock.json", JSON.stringify(lock));
  const result = await doctor();
  assert.equal(result.check("workspace-version").status, "WARN");
  assert.match(result.out, /run mca upgrade/);
});

test("a block over the budget fails", async () => {
  const kit = world.json(".agents/kit.json");
  kit.budget = { alwaysOnBytes: 100, hardCeilingBytes: 20000 };
  world.box.write("ws/.agents/kit.json", JSON.stringify(kit));
  const result = await doctor();
  assert.equal(result.code, 1);
  assert.match(result.check("budget").line, /over 100/);
});

test("AGENTS.md plus a large GEMINI.md warns against the 24 KB cap", async () => {
  world.box.write("ws/GEMINI.md", "x".repeat(20000));
  const result = await doctor();
  assert.equal(result.check("gemini-size").status, "WARN");
});

test("a missing @AGENTS.md import fails", async () => {
  world.box.write("ws/CLAUDE.md", "nothing here\n");
  const result = await doctor();
  assert.equal(result.check("claude-import").status, "FAIL");
});

test("a connector enabled in kit.json but not wired is flagged", async () => {
  const kit = world.json(".agents/kit.json");
  kit.connectors[0].enabled = true;
  world.box.write("ws/.agents/kit.json", JSON.stringify(kit));
  const result = await doctor();
  assert.equal(result.check("connectors").status, "WARN");
  assert.match(result.out, /enabled but not wired: chrome-devtools/);
});

test("user-level connectors are reported, never changed", async () => {
  const user = `${JSON.stringify({ mcpServers: { elsewhere: {} } })}\n`;
  world.box.write("home/.claude.json", user);
  const result = await doctor();
  assert.match(result.check("connectors-outside").line, /elsewhere/);
  assert.equal(readFileSync(join(world.home, ".claude.json"), "utf8"), user);
});

test(
  "a group-writable engine is reported with its code",
  posixOnly("mode bits"),
  async () => {
    chmodSync(world.engine, 0o770);
    const result = await doctor();
    assert.equal(result.code, 1);
    assert.match(result.check("engine").line, /ENGINE_WRITABLE/);
  },
);

test("an unregistered workspace is flagged", async () => {
  rmSync(join(world.engine, "workspaces.json"));
  const result = await doctor();
  assert.equal(result.check("registry").status, "WARN");
});

test(
  "engine versions stay private to the user under umask 002 and doctor checks them",
  posixOnly("umask and mode bits"),
  async () => {
    const previous = process.umask(0o002);
    const loose = makeWorld();
    try {
      await loose.mca(["init", "--yes", "--no-third-party"]);
      const folders = versionFolders(loose.engine);
      assert.equal(folders.length, 2);
      for (const folder of folders) {
        assert.equal(statSync(folder).mode & 0o022, 0, folder);
      }
      assert.equal((await loose.mca(["doctor"])).code, 0);
      chmodSync(folders[1], 0o775);
      const broken = await loose.mca(["doctor"]);
      assert.equal(broken.code, 1);
      assert.match(broken.out, /^FAIL engine-permissions:.*ENGINE_WRITABLE/m);
    } finally {
      process.umask(previous);
      chmodSync(loose.engine, 0o700);
      loose.cleanup();
    }
  },
);

test("MCA-63: a fresh install reports its core as the engine's", async () => {
  const result = await doctor();
  assert.equal(result.check("core").status, "OK");
});

test(
  "MCA-57: a linked workspace needs no environment variable for its hooks",
  posixOnly("Windows copies the core, so hooks need MCA_ENGINE_HOME"),
  async () => {
    const result = await doctor();
    assert.equal(result.check("hook-trust").line, undefined);
  },
);

test("MCA-57: a copy-mode workspace on a custom engine warns that hooks run guard-only", async () => {
  await world.mca(["init", "--yes", "--no-third-party", "--copy"]);
  const result = await doctor();
  assert.equal(result.check("hook-trust").status, "WARN");
  assert.match(
    result.check("hook-trust").line,
    /hooks run guard-only here; set MCA_ENGINE_HOME where your app starts/,
  );
});

test("MCA-57: init --copy with a non-default engine warns before applying", async () => {
  const result = await world.mca([
    "init",
    "--yes",
    "--no-third-party",
    "--copy",
    "--dry-run",
  ]);
  assert.match(
    result.out,
    /Warning: with copies and a custom kit folder, only the guard runs/,
  );
});

function editKit(edit) {
  const kit = world.json(".agents/kit.json");
  edit(kit);
  world.box.write("ws/.agents/kit.json", JSON.stringify(kit));
}

const antigravityCases = [
  [
    "antigravity-models ok",
    () => {},
    "antigravity-models",
    "OK",
    /deep inherit, standard inherit, fast flash/,
  ],
  [
    "antigravity-models fail on a model id",
    (kit) => {
      kit.tiers.antigravity.deep = "gemini-4-neon-high";
    },
    "antigravity-models",
    "FAIL",
    /tiers\.antigravity\.deep "gemini-4-neon-high".*inherit, flash_lite, flash, pro/,
  ],
  [
    "antigravity-models warn on the 0.1.x default",
    (kit) => {
      kit.tiers.antigravity = {
        deep: "pro",
        standard: "flash",
        fast: "flash_lite",
      };
    },
    "antigravity-models",
    "WARN",
    /0\.1\.x default.*mca upgrade/,
  ],
  [
    "antigravity-models warn on the 0.1.x default in another key order",
    (kit) => {
      kit.tiers.antigravity = {
        fast: "flash_lite",
        deep: "pro",
        standard: "flash",
      };
    },
    "antigravity-models",
    "WARN",
    /0\.1\.x default.*mca upgrade/,
  ],
  [
    "antigravity-tools warn on a misspelled name",
    (kit) => {
      kit.tools.antigravity.search = ["grep_serach"];
    },
    "antigravity-tools",
    "WARN",
    /grep_serach/,
  ],
  [
    "antigravity-tools silent on a legacy name",
    (kit) => {
      kit.tools.antigravity.search = ["grep_search"];
    },
    "antigravity-tools",
    "OK",
    /recognised/,
  ],
];

for (const [name, edit, id, status, pattern] of antigravityCases) {
  test(`doctor: ${name}`, async () => {
    editKit(edit);
    const result = await doctor();
    assert.equal(result.check(id).status, status, result.out);
    assert.match(result.check(id).line, pattern);
  });
}

test("doctor: antigravity-role-names fails for a reserved overlay role", async () => {
  world.box.write(
    "ws/.agents/overlay/roles/research.md",
    "---\nname: research\ndescription: d\ntier: fast\neffort: low\ntools: [read]\n---\n\nx\n",
  );
  const result = await doctor();
  assert.equal(result.check("antigravity-role-names").status, "FAIL");
  assert.match(
    result.check("antigravity-role-names").line,
    /\.agents\/overlay\/roles\/research\.md/,
  );
});

test("doctor: antigravity checks are silent when the harness is off", async () => {
  editKit((kit) => {
    kit.harnesses.antigravity.enabled = false;
  });
  const result = await doctor();
  assert.doesNotMatch(result.out, /antigravity-(models|role-names|tools)/);
});

const defaultSkillCases = [
  [
    "warns when a default skill is missing",
    async () => {},
    "WARN",
    /diagram-design is a default skill and not installed; run mca update/,
  ],
  [
    "names an unrecorded folder with both options",
    async () =>
      world.box.write("ws/.agents/skills/diagram-design/SKILL.md", "mine"),
    "WARN",
    /diagram-design is a default skill and not installed: \.agents\/skills\/diagram-design exists and the kit did not install it; run mca update to re-record it when it matches the pinned files, otherwise move it aside, or run mca skills remove diagram-design to keep yours/,
  ],
  [
    "ok after skills remove of an unrecorded folder",
    async () => {
      world.box.write("ws/.agents/skills/diagram-design/SKILL.md", "mine");
      await world.mca(["skills", "remove", "diagram-design"]);
    },
    "OK",
    /every default skill is installed or turned off/,
  ],
  [
    "ok when installed",
    async () => {
      await world.mca(["update", "--yes"], {
        fetcher: fakeFetcher({ files: diagramFiles() }),
      });
    },
    "OK",
    /every default skill is installed or turned off/,
  ],
  [
    "ok when turned off in kit.json",
    async () => {
      editKit((kit) => {
        kit.skills = { thirdParty: { autoInstall: false } };
      });
    },
    "OK",
    /every default skill is installed or turned off/,
  ],
  [
    "ok after skills remove",
    async () => {
      await world.mca(["update", "--yes"], {
        fetcher: fakeFetcher({ files: diagramFiles() }),
      });
      await world.mca(["skills", "remove", "diagram-design"]);
    },
    "OK",
    /every default skill is installed or turned off/,
  ],
];

for (const [name, prepare, status, pattern] of defaultSkillCases) {
  test(`doctor: default-skills ${name}`, async () => {
    await prepare();
    const result = await doctor();
    assert.equal(result.check("default-skills").status, status, result.out);
    assert.match(result.check("default-skills").line, pattern);
  });
}

const WEB_SKILLS = stackSkillNames("ui", "web-ui");

const stackSkillCases = [
  [
    "ok without a repo",
    async () => {},
    "OK",
    /every skill for your stack is installed or turned off/,
  ],
  [
    "warns with a web repo and nothing installed",
    async () => writeWebRepo(world.box),
    "WARN",
    new RegExp(
      `(${WEB_SKILLS.join("|")}) fits your stack and is not installed; run mca update`,
    ),
  ],
  [
    "names an unrecorded folder with both options",
    async () => {
      writeWebRepo(world.box);
      for (const name of WEB_SKILLS) {
        world.box.write(`ws/.agents/skills/${name}/SKILL.md`, "mine");
      }
    },
    "WARN",
    new RegExp(
      `(${WEB_SKILLS.join("|")}) fits your stack and is not installed: \\.agents/skills/\\1 exists and the kit did not install it; run mca update to re-record it .*mca skills remove \\1 to keep yours`,
    ),
  ],
  [
    "ok after skills remove of an offer that was never installed",
    async () => {
      writeWebRepo(world.box);
      for (const name of WEB_SKILLS) {
        await world.mca(["skills", "remove", name]);
      }
    },
    "OK",
    /every skill for your stack is installed or turned off/,
  ],
  [
    "ok when every offer is installed",
    async () => {
      writeWebRepo(world.box);
      await world.mca(["update", "--yes"], {
        fetcher: fakeFetcher({ files: catalogFiles() }),
      });
    },
    "OK",
    /every skill for your stack is installed or turned off/,
  ],
  [
    "ok when turned off in kit.json",
    async () => {
      writeWebRepo(world.box);
      editKit((kit) => {
        kit.skills = { thirdParty: { autoInstall: false } };
      });
    },
    "OK",
    /every skill for your stack is installed or turned off/,
  ],
];

for (const [name, prepare, status, pattern] of stackSkillCases) {
  test(`doctor: stack-skills ${name}`, async () => {
    await prepare();
    const result = await doctor();
    assert.equal(result.check("stack-skills").status, status, result.out);
    assert.match(result.check("stack-skills").line, pattern);
  });
}

const programCases = [
  [
    "ok when consent is allowed and the program is installed",
    async () => installImpeccable(world, "allowed"),
    "OK",
    /consent is allowed and its program is installed/,
  ],
  [
    "ok when consent is missing and the program is withheld",
    async () => installImpeccable(world, null),
    "OK",
    /consent is not allowed and its program is withheld/,
  ],
  [
    "warns when the program is present without consent",
    async () => {
      await installImpeccable(world, "allowed");
      recordAnswer(world, "refused");
    },
    "WARN",
    onWindows
      ? /holds scripts\/ while consent is not allowed.*; run mca update/
      : /installed but consent is not allowed; run mca update to remove it/,
  ],
  [
    "warns when consent is allowed and the program is missing",
    async () => {
      await installImpeccable(world, null);
      recordAnswer(world, "allowed");
    },
    "WARN",
    /allowed but its program is not installed; run mca update/,
  ],
];

for (const [name, prepare, status, pattern] of programCases) {
  test(`doctor: impeccable-program ${name}`, async () => {
    await prepare();
    const result = await doctor();
    assert.equal(result.check("impeccable-program").status, status, result.out);
    assert.match(result.check("impeccable-program").line, pattern);
  });
}

test("doctor: impeccable-program is silent when impeccable is not installed", async () => {
  const result = await doctor();
  assert.doesNotMatch(result.out, /impeccable-program/);
});

const PERMISSION_STATES = [
  ["on", () => {}, "OK", /^on; \d+ rules active \(kit, web-search\)$/],
  [
    "off",
    () => world.mca(["permissions", "off"]),
    "OK",
    /^off; the kit adds no allow rules$/,
  ],
  [
    "unanswered",
    () => unanswer(world),
    "WARN",
    /not answered yet; run mca update/,
  ],
  [
    "a value that is neither on nor off",
    () => {
      const kit = world.json(".agents/kit.json");
      kit.permissions.defaults = "maybe";
      world.box.write("ws/.agents/kit.json", JSON.stringify(kit));
    },
    "WARN",
    /must be "on" or "off"/,
  ],
  [
    "a repo found after the rules were written",
    () => writePnpmRepo(world, "alpha", { lint: "eslint ." }),
    "WARN",
    /kit allow rules? (is|are) not in \.claude\/settings\.json yet; run mca update/,
  ],
];

for (const [label, change, status, message] of PERMISSION_STATES) {
  test(`doctor permissions: ${label}`, async () => {
    await change();
    const result = await doctor();
    const check = result.check("permissions");
    assert.equal(check.status, status, check.line);
    assert.match(check.line.replace(/^\S+\s+permissions: /, ""), message);
  });
}

test("doctor permissions: a script that grew a screened word names its repo and the fix", async () => {
  writePnpmRepo(world, "alpha", { lint: "eslint ." });
  await world.mca(["update", "--yes"], { fetcher: fakeFetcher() });
  writePnpmRepo(world, "alpha", { lint: "eslint . && git push" });
  const result = await doctor();
  const check = result.check("permissions");
  assert.equal(check.status, "WARN", check.line);
  assert.match(
    check.line,
    /alpha: script lint contains "push"; run mca update to drop its rule/,
  );
});
