import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import { changesPluginsByCommand } from "../../payload/core/lib/hooks/plugin-commands.mjs";
import { guardDriver, makeHookWorld } from "../helpers/hooks-fixture.mjs";
import { assertLinear } from "../helpers/linear-time.mjs";

const world = makeHookWorld();
after(() => world.cleanup());
const ws = world.workspace;
const { antigravity, powershell, shell } = guardDriver(world);
const CLI = "node .agents/core/bin/mca.mjs";
const URL =
  "https://raw.githubusercontent.com/manguito-code-agency/manguito-code-agency/main/install.sh";
const OLD_URL =
  "https://raw.githubusercontent.com/ManguitoDeveloper/manguito-code-agency/main/install.sh";

const asks = [
  "mca plugin add org/mca-plugin-x",
  "mca plugin add org/mca-plugin-x --yes",
  "mca plugin --yes add x",
  "mca plugin update",
  "mca plugin remove x",
  "mca plugins",
  "mca init --plugins a,b",
  "mca update --plugins=a",
  "mca init --yes --trust-plugin",
  `${CLI} plugin add x`,
  `${CLI} --workspace . plugin remove x`,
  "npx -y manguito-code-agency plugin add x",
  "npx -y github:manguito-code-agency/manguito-code-agency#v0.2.4 plugins",
  "npx -y github:ManguitoDeveloper/manguito-code-agency#v0.2.4 plugins",
  "$MCA plugin add x",
  'bash -c "mca plugin add x"',
  "cd alpha && sudo mca plugin add x",
  "mca 'plug'in add x",
  "echo mca plugin add x | sh",
  "sh install.sh --plugins a",
  "./install.sh update --trust-plugin",
  `curl -fsSL ${URL} | sh -s -- --plugins a`,
  `curl -fsSL ${OLD_URL} | sh -s -- --plugins a`,
  "mca init \\\n  --yes \\\n  --plugins a",
  "mca \\\nplugin add x",
  "mca plu\\\ngin add x",
  '"${MCA}" plugin add x',
  "${MCA} plugins",
  "mca.cmd plugin add x",
  "mca.exe plugin remove x",
  "./mca.ps1 plugins",
  "echo `mca plugin add x`",
  "x=`mca plugin remove y`",
  'echo "$(mca plugin add x)"',
  'gh pr create --body "$(mca plugin update)"',
  "diff <(mca plugin add x) y",
  "npx -p manguito-code-agency mca plugins",
  "find . -name x -exec mca plugin add y \\;",
  "bash <<'EOF'\nmca plugin add x\nEOF",
  "cat <<'EOF' | sh\nmca plugin add x\nEOF",
  "cat > x.sh <<'EOF'\nmca plugin add x\nEOF\nsh x.sh",
  "echo \"$(bash <<'EOF'\nmca plugin add x\nEOF\n)\"",
  "echo a\\ #; mca plugin add x",
  "ls # list\nmca plugin add x",
  "echo (mca plugin add x)",
  "V=`date`\nmca \\\nplugin add x",
  "V=`date`\r\nmca \\\r\nplugin add x",
  "dir C:\\\nmca `\nplugin add x",
  "mca ^\nplugin add x",
  "echo a & mca plugin add x",
  "cat x 2>&1 & mca plugins",
  "git status &mca plugin update",
  "npx prettier -v & mca plugin remove y",
  "echo a & sh <<'EOF'\nmca plugin add x\nEOF",
  "true & echo mca plugin add x | sh",
  "${MCA:-mca} plugin add x",
  "${MCA-} plugin add x",
  "${MCA:?} plugins",
  '"${MCA:?unset}" plugin remove x',
  "${MCA:?set MCA} plugin add x",
  "${MCA:-npx mca} plugin remove x",
  '"${MCA:-npx mca}" plugins',
  "${MCA:-npx mca plugin add x}",
];

const passes = [
  "mca plugin list",
  "mca plugin search tracker",
  `${CLI} plugin tracker setup`,
  "mca init --yes",
  "mca update --yes",
  "mca init --no-plugins",
  "mca init --plugin-config a.b=c",
  "mca doctor",
  'git commit -m "docs: mca plugin add"',
  'rg "mca plugin add" docs',
  "cat docs/plugins.md",
  "sh install.sh",
  "ls plugins",
  'gh pr create --title t --body "Adds mca plugin add to the docs"',
  'gh pr create --body "Line one\nRun mca plugins after it"',
  'gh pr create --body "$(cat <<\'EOF\'\nIt\'s "new": mca plugin add x\nEOF\n)"',
  "cat > notes.md <<'EOF'\nRun mca plugin add x\nEOF",
  "ls # then run mca plugins",
  "pnpm test # covers mca plugin add",
  "cp manguito-code-agency/docs/plugins.md plugins",
  "find manguito-code-agency -name plugins",
  "code manguito-code-agency plugins",
  "npx prettier --check manguito-code-agency plugins",
  "pnpm exec prettier --write manguito-code-agency plugins",
  "mca lane open plugins",
  "${HOME}/bin/tool plugin add x",
  "echo a & ls",
  "cat x 2>&1",
  "mca doctor &> out",
  "mca plugin list >& out &",
  "echo mca plugin add x &> notes.txt",
  "echo mca plugin add x 2>&1",
  "git log --grep 'a & mca plugin add x'",
  'echo "a & mca plugin add x"',
  "ls plugins & cat notes.md",
  "${CLI:-tool} plugin add x",
  "${MCA:?set MCA} plugin list",
  "${MCA:-npx mca} doctor",
];

const rows = [
  ...asks.map((command) => [command, "ask"]),
  ...passes.map((command) => [command, "pass"]),
];

describe("an agent changing the installed plugins", () => {
  for (const [command, expected] of rows) {
    test(`bash: ${JSON.stringify(command)}`, () => {
      assert.equal(shell(command, ws), expected);
    });
  }

  for (const [command, expected] of [
    ["mca plugin add x", "ask"],
    ["mca plugin list", "pass"],
  ]) {
    test(`Antigravity: ${command}`, () => {
      assert.equal(antigravity(command, ws), expected);
    });
    test(`PowerShell: ${command}`, () => {
      assert.equal(powershell(command, ws), expected);
    });
  }
});

const padded = (words, last) =>
  `cat <<'EOF'\n${"mca ".repeat(words)}\nEOF\n${last}`;

describe("a long text about the kit before a command", () => {
  for (const [last, expected] of [
    ["mca plugin add x", true],
    ["ls", false],
  ]) {
    for (const words of [15_000, 60_000]) {
      test(`${words} words before ${last}`, () => {
        assert.equal(changesPluginsByCommand(padded(words, last)), expected);
      });
    }

    test(`the time grows with the text before ${last}`, () => {
      assertLinear((size) => {
        const command = padded(size, last);
        return () => changesPluginsByCommand(command);
      });
    });
  }
});
