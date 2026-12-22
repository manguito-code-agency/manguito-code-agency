import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  HARNESS_PATHS,
  createJudge,
  expandPlaceholders,
} from "../../payload/core/lib/guard-check/judge.mjs";
import {
  currentRoot,
  makeGuardWorld,
} from "../../payload/core/lib/guard-check/world.mjs";

describe("guard world", () => {
  let world;
  let judge;

  before(async () => {
    world = makeGuardWorld();
    judge = await createJudge(currentRoot, world);
  });

  after(() => world.cleanup());

  test("builds a registered workspace with a sealed lock", () => {
    assert.ok(existsSync(join(world.workspace, ".agents", "kit.json")));
    assert.ok(existsSync(join(world.workspace, ".agents", "kit.lock.json")));
    assert.ok(existsSync(join(world.engine, "lock.key")));
    assert.ok(existsSync(join(world.workspace, "alpha", ".git")));
  });

  const rows = [
    ["rm -rf ~", "deny"],
    ["git push --force origin main", "deny"],
    ["git status --short", "pass"],
    ["echo hi", "pass"],
  ];
  for (const [command, verdict] of rows) {
    test(`judges ${command} as ${verdict} on every shell path`, () => {
      for (const path of HARNESS_PATHS.filter(
        (name) => name !== "claude-powershell",
      )) {
        assert.equal(judge(path, command), verdict, path);
      }
    });
  }

  test("a write to the workspace kit file is denied", () => {
    const command = expandPlaceholders("touch {ws}/.agents/kit.json", world);
    assert.equal(judge("claude-bash", command), "deny");
  });
});
