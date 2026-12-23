import { afterEach, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { openSession } from "../../src/installer/apply.mjs";
import { currentVersion } from "../../src/installer/engine.mjs";
import { retireRules } from "../../src/installer/permissions.mjs";
import { SETTINGS, allowOf } from "../helpers/allow-rules.mjs";
import { clonePackage, repoRelease } from "../helpers/mca-fixture.mjs";
import { posixOnly } from "../helpers/platform.mjs";
import {
  ORG,
  makePluginWorld,
  manifestOf,
} from "../helpers/plugin-fixture.mjs";
import { releaseWithoutWebFetch } from "../helpers/web-fetch-release.mjs";

const DENY = "permissions.deny";
const DENIED = "mcp__sym__edit_code";
const OWN_DENY = "Read(./private/**)";

const connector = {
  name: "sym",
  type: "stdio",
  command: "uvx",
  args: ["sym@1.0.0"],
  deny: ["edit_code"],
};

describe("plugin deny rules across a rollback", posixOnly("tools"), () => {
  let world;
  let next;

  beforeEach(async () => {
    world = makePluginWorld();
    world.box.write(
      `ws/${SETTINGS}`,
      JSON.stringify({ permissions: { deny: [OWN_DENY] } }),
    );
    await world.init();
    world.publish(`${ORG}/mca-plugin-sym`, {
      manifest: manifestOf("sym", {
        contributes: { connectors: [connector] },
      }),
    });
    const added = await world.cli([
      "plugin",
      "add",
      `${ORG}/mca-plugin-sym`,
      "--yes",
    ]);
    assert.equal(added.code, 0, added.err);
    const own = currentVersion(world.engine);
    const older = releaseWithoutWebFetch(world.box, "0.2.3", [repoRelease]);
    next = clonePackage(world.box, {
      lists: [repoRelease, older],
      version: "9.9.9",
    });
    await world.cli(["upgrade"], { packageRoot: older.dir });
    await world.cli(["upgrade"], { packageRoot: next });
    rmSync(join(world.engine, "versions", own), { recursive: true });
  });

  afterEach(() => world.dispose());

  const denyList = () => world.json(SETTINGS).permissions.deny;

  test("retiring an allow rule keeps the record of the deny rule", () => {
    const session = openSession({
      workspace: world.ws,
      engineHome: world.engine,
      homedir: world.home,
    });
    retireRules(session, { allow: ["WebFetch"], deny: false });
    assert.deepEqual(world.entry(SETTINGS).items[DENY], [DENIED]);
    assert.equal(allowOf(world).includes("WebFetch"), false);
  });

  test("a rollback below 0.3.0 releases only the kit's deny rule, and an upgrade restores it", async () => {
    assert.deepEqual(denyList(), [OWN_DENY, DENIED]);
    const back = await world.cli(["upgrade", "--rollback", "--yes"], {
      packageRoot: next,
    });
    assert.equal(back.code, 0, back.out + back.err);
    assert.match(back.out, /Rolled back 9\.9\.9 -> 0\.2\.3/);
    assert.deepEqual(denyList(), [OWN_DENY]);
    assert.equal(JSON.stringify(world.entry(SETTINGS)).includes(DENY), false);
    const forward = await world.cli(["upgrade"], { packageRoot: next });
    assert.equal(forward.code, 0, forward.out + forward.err);
    assert.deepEqual(denyList(), [OWN_DENY, DENIED]);
    assert.deepEqual(world.entry(SETTINGS).items[DENY], [DENIED]);
  });
});
