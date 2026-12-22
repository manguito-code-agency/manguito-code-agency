import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createShellChecker } from "../../payload/core/lib/hooks/guard-shell.mjs";
import { guardDriver, makeHookWorld } from "../helpers/hooks-fixture.mjs";

const world = makeHookWorld();
after(() => world.cleanup());
const { antigravity, shell } = guardDriver(world);
writeFileSync(
  join(world.workspace, "alpha", ".git", "HEAD"),
  "ref: refs/heads/main\n",
);

const RUN = [
  "cat <(rm -rf ~)",
  'echo $((1<<"2"))\ncat $(rm -rf ~)\n2',
  '((\nx = 1<<"2"\n))\ncat $(rm -rf ~)\n2',
  'echo $[1<<"2"]\ncat $(rm -rf ~)\n2',
  'a[1<<"2"]=3\ncat $(rm -rf ~)\n2',
  'echo ${x:1<<"2"}\ncat $(rm -rf ~)\n2',
  "cat <<'E'F\nx\nEF\ncat $(rm -rf ~)",
  "tee >(rm -rf ~)",
  "cat <(git push -f origin main)",
  "diff <(echo x > .mcp.json) b",
  "cat $(rm -rf ~)",
  "x=$(rm -rf ~)",
  'echo "$(rm -rf ~)"',
  "echo `rm -rf ~`",
  'echo "`rm -rf ~`"',
  "echo ${y:-$(rm -rf ~)}",
  "echo $(( $(rm -rf ~) ))",
  "echo $(echo $(rm -rf ~))",
  "echo $(echo ')' ; rm -rf ~)",
  "cd alpha && cat <(rm -rf ..)",
  "if true; then echo $(rm -rf ~); fi",
  "f(){ cat <(rm -rf ~); }; f",
  "cat <<EOF | bash\n$(rm -rf ~)\nEOF",
  "bash -c 'cat <(rm -rf ~)'",
];

const DATA = [
  "diff <(sort a) <(sort b)",
  "tee >(grep x > out.txt)",
  "comm <(sort a) <(sort b)",
  "paste <(cut -f1 a) <(cut -f2 b)",
  "echo '$(rm -rf ~)'",
  "echo \\$(rm -rf ~)",
  "echo hi # $(rm -rf ~)",
  "git commit -m \"$(cat <<'EOF'\nfix: never run $(rm -rf ~)\nEOF\n)\"",
  "python3 - <<'EOF'\nx = \"$(rm -rf ~)\"\nEOF",
  "echo $((1+2)); cat <<'EOF'\ncat $(rm -rf ~)\nEOF",
  "if [[ -f a ]]; then cat <<'EOF' > n.md\nuse $(rm -rf ~)\nEOF\nfi",
  "x=${y:-1}; (cat <<'EOF'\ncat $(rm -rf ~)\nEOF\n)",
  'cd "$(git rev-parse --show-toplevel)" && ls',
  'rm -rf "$(mktemp -d)"',
  "echo $(date +%F) $(pwd) $(< VERSION) $((1 + 2))",
  "kill $(lsof -t -i:3000)",
];

describe("a command inside a substitution is judged", () => {
  for (const [commands, verdict] of [
    [RUN, "deny"],
    [DATA, "pass"],
  ]) {
    for (const command of commands) {
      test(`${JSON.stringify(command)} is ${verdict}`, () => {
        assert.equal(shell(command), verdict);
        assert.equal(antigravity(command), verdict);
      });
    }
  }

  test("calls nested past the depth limit ask", () => {
    const command = `echo ${"$(echo ".repeat(6)}x${")".repeat(6)}`;
    assert.equal(shell(command), "ask");
  });
});

const STARTS = Array.from({ length: 190 }, (_, at) => `s${at}`);
const PUSH = `find ${STARTS.join(" ")} -exec git -C {} push -f o HEAD \\;`;
for (const start of STARTS) {
  mkdirSync(join(world.workspace, "alpha", start), { recursive: true });
}

describe("cheap checks run before the find pairs", () => {
  function judged(command) {
    let lookups = 0;
    const check = createShellChecker(
      {
        config: {},
        workspace: world.workspace,
        homedir: world.home,
        repoDirs: () => [],
      },
      () => null,
      () => null,
      {
        readHead: () => {
          lookups += 1;
          return { settled: true, name: "topic" };
        },
      },
    );
    const verdict = check(command, join(world.workspace, "alpha"));
    return [verdict?.action ?? "pass", lookups];
  }

  for (const [tail, expected] of [
    ["if true; then rm -rf ~; fi", ["block", 0]],
    ["{ rm -rf ~; }", ["block", 0]],
    ["echo $(rm -rf ~)", ["block", 0]],
    ["ls", ["pass", 1]],
  ]) {
    test(`190 starts before \`${tail}\`: ${expected.join(", lookups ")}`, () => {
      assert.deepEqual(judged(`${PUSH} ; ${tail}`), expected);
    });
  }
});
