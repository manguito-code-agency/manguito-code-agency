import { afterEach, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { openSession } from "../../src/installer/apply.mjs";
import { syncAllowRules } from "../../src/installer/permissions.mjs";
import {
  readPermissionsCatalog,
  validateCatalog,
} from "../../src/installer/stacks.mjs";
import { repoRoot } from "../helpers/mca-fixture.mjs";
import { posixOnly } from "../helpers/platform.mjs";
import {
  ORG,
  makePluginWorld,
  manifestOf,
} from "../helpers/plugin-fixture.mjs";
import { setting } from "../helpers/requirement-world.mjs";

const NAME = "frame-trace";
const REPO = `${ORG}/mca-plugin-${NAME}`;
const OUTSIDE = `acme/mca-plugin-${NAME}`;
const TOOL = "node .agents/plugins/frame-trace/bin/frame-trace.mjs";
const RULES = [
  "adb devices",
  "adb devices -l",
  ...[
    "record",
    "framediff",
    "sheet",
    "vcrops",
    "strip",
    "thumbtrace",
    "boxes",
    "prog",
  ].map((tool) => `${TOOL} ${tool} *`),
].map((rule) => `Bash(${rule})`);
const LINE =
  /Permissions: its viewing commands run without asking \(frame-trace\)\./;
const INIT = ["init", "--yes", "--no-third-party", "--statusline", "off"];
const TERMINAL = { interactive: true, ownTerminal: true };

let world;

function publish(fullName = REPO, extra = {}) {
  world.publish(fullName, { manifest: manifestOf(NAME, extra) });
}

async function ok(argv, extra = {}) {
  const result = await world.cli(argv, { fetch: world.listing, ...extra });
  assert.equal(result.code, 0, `${result.err}\n${result.out}`);
  return result;
}

const allowed = () =>
  world.json(".claude/settings.json").permissions?.allow ?? [];
const phoneRules = () => allowed().filter((rule) => RULES.includes(rule));
const add = (...more) => ok(["plugin", "add", REPO, "--yes", ...more]);
const remove = () => ok(["plugin", "remove", NAME, "--yes"]);
const permissions = (state) => ok(["permissions", state], TERMINAL);

async function assertHealthy() {
  const { out } = await world.cli(["doctor"]);
  assert.doesNotMatch(out, /allow rules? (is|are|no longer)/);
}

describe("phone-view allow rules", posixOnly("tools"), () => {
  beforeEach(async () => {
    world = makePluginWorld();
    await ok([...INIT, "--no-plugins"], { interactive: false });
    publish();
  });

  afterEach(() => world.dispose());

  test("they come and go with the plugin, and the person is told", async () => {
    await permissions("on");
    const before = allowed();
    assert.deepEqual(phoneRules(), []);

    assert.match((await add()).out, LINE);
    assert.deepEqual(phoneRules(), RULES);
    await assertHealthy();
    for (const flags of [[], ["--antigravity"]]) {
      const shown = await ok(["permissions", "show", ...flags]);
      assert.match(
        shown.out,
        /Group phone-view, from the frame-trace plugin: adb devices, /,
      );
    }

    await ok(["update", "--yes"]);
    assert.deepEqual(phoneRules(), RULES);
    await assertHealthy();

    await remove();
    assert.deepEqual(allowed(), before);
    await assertHealthy();
  });

  test("an update that brings them to an installed plugin says so", async () => {
    await permissions("on");
    await add();
    const said = () => {
      const session = openSession({
        workspace: world.ws,
        engineHome: world.engine,
        homedir: world.home,
      });
      const entry = session.manifest.get(".claude/settings.json");
      return (held) => {
        session.manifest.upsert({ ...entry, items: held(entry.items) });
        syncAllowRules(session);
        return session.report.notices;
      };
    };
    assert.deepEqual(
      said()((items) => items),
      [],
    );
    assert.deepEqual(
      said()(() => ({})),
      ["frame-trace: its viewing commands run without asking."],
    );
  });

  test("permissions on and off carry them; adding never turns it on", async () => {
    const unanswered = await add();
    assert.doesNotMatch(unanswered.out, LINE);
    assert.deepEqual(phoneRules(), []);

    for (const [state, want] of [
      ["on", RULES],
      ["off", []],
      ["on", RULES],
    ]) {
      await permissions(state);
      assert.deepEqual(phoneRules(), want, state);
      await assertHealthy();
    }
  });

  test("a rule the person deleted stays deleted", async () => {
    await permissions("on");
    await add();
    const settings = world.json(".claude/settings.json");
    settings.permissions.allow = allowed().filter((rule) => rule !== RULES[0]);
    writeFileSync(
      join(world.ws, ".claude", "settings.json"),
      JSON.stringify(settings),
    );
    await ok(["update", "--yes"]);
    assert.deepEqual(phoneRules(), RULES.slice(1));
  });

  test("they go with the plugin in a folder that is not reviewed", async () => {
    await permissions("on");
    await add();
    const kit = world.json(".agents/kit.json");
    kit.rules = { ...kit.rules, unreviewed: true };
    writeFileSync(
      join(world.ws, ".agents", "kit.json"),
      JSON.stringify(kit, null, 2),
    );
    const result = await remove();
    assert.match(result.out, /Not active yet/);
    assert.deepEqual(phoneRules(), []);
  });

  test("a plugin of that name from outside gets none", async () => {
    publish(OUTSIDE);
    await permissions("on");
    const result = await ok([
      "plugin",
      "add",
      OUTSIDE,
      "--yes",
      "--trust-plugin",
    ]);
    assert.doesNotMatch(result.out, LINE);
    assert.deepEqual(phoneRules(), []);
    await assertHealthy();
  });

  test("a plugin that was left out gets none", async () => {
    publish(REPO, { version: "0.2.0", requires: [setting("topic", "slug")] });
    await permissions("on");
    await world.cli(["update", "--yes", "--plugins", NAME], {
      fetch: world.listing,
    });
    assert.deepEqual(world.plugins(), []);
    assert.deepEqual(phoneRules(), []);
  });

  test("init adds them when the plugin is picked in the same run", async () => {
    await permissions("on");
    await ok([...INIT, "--plugins", NAME]);
    assert.deepEqual(phoneRules(), RULES);
    await assertHealthy();
    await ok([...INIT, "--no-plugins"]);
    assert.deepEqual(phoneRules(), RULES);
  });
});

test("a plugin group has to name its plugin", () => {
  const catalog = readPermissionsCatalog(join(repoRoot, "payload"));
  const group = catalog.groups.find((item) => item.id === "phone-view");
  delete group.plugin;
  assert.throws(() => validateCatalog(catalog), /phone-view needs a plugin/);
});
