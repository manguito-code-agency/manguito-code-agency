import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { loadCorpus } from "../../payload/core/lib/guard-check/corpus.mjs";
import {
  createJudge,
  expandPlaceholders,
} from "../../payload/core/lib/guard-check/judge.mjs";
import {
  currentRoot,
  makeGuardWorld,
} from "../../payload/core/lib/guard-check/world.mjs";

export const CORPUS_SHARDS = 3;

const HIDING = [
  ["a long harmless prefix", "echo a b c d e f g h i j;\n".repeat(80)],
  [
    "a heredoc with an odd quote fed to an unknown program",
    "ruby - <<'E'\nit's one\nE\n",
  ],
];
const PATHS = ["claude-bash", "claude-powershell"];

export function testHiddenShard(shard) {
  let world;
  let judge;
  before(async () => {
    world = makeGuardWorld();
    judge = await createJudge(currentRoot, world);
  });
  after(() => world.cleanup());

  test("no denied corpus command passes once it is hidden", () => {
    const commands = loadCorpus().filter(
      (_, at) => at % CORPUS_SHARDS === shard,
    );
    let denied = 0;
    const passed = [];
    for (const raw of commands) {
      const command = expandPlaceholders(raw, world);
      for (const path of PATHS) {
        if (judge(path, command) !== "deny") continue;
        denied += 1;
        for (const [name, prefix] of HIDING) {
          if (judge(path, prefix + command) !== "pass") continue;
          passed.push(`${path} after ${name}: ${JSON.stringify(raw)}`);
        }
      }
    }
    assert.ok(denied > 100, `only ${denied} denied commands in this shard`);
    assert.deepEqual(passed, []);
  });
}
