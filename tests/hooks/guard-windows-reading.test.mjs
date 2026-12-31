import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { createShellChecker } from "../../payload/core/lib/hooks/guard-shell.mjs";
import { canonicalPath } from "../../payload/core/lib/hooks/paths.mjs";
import { patternList } from "../../payload/core/lib/hooks/shell-patterns.mjs";

const HOME = "C:\\Users\\dan";
const WORKSPACE = resolve("/srv/ws");
const listed = patternList([{ root: WORKSPACE, glob: ".agents/kit.json" }]);
const protectedTail = /(?:\.agents[\\/]kit\.json|engine[\\/]workspaces\.json)$/;

const windows = createShellChecker(
  {
    config: {},
    workspace: WORKSPACE,
    homedir: HOME,
    repoDirs: () => [],
  },
  (path) => (protectedTail.test(path) ? "read-only" : null),
  () => null,
  {
    platform: "win32",
    patterns: {
      file: (path, options) =>
        listed(path, options) ? { action: "block", message: "listed" } : null,
      folder: () => null,
    },
  },
);
const verdict = (command) => windows(command, WORKSPACE)?.action ?? "pass";

describe("a character class is not read as a Windows stream", () => {
  for (const name of [
    "kit.jso[[:alpha:]]",
    "kit.jso[[:alnum:]]",
    "kit.jso[![:digit:]]",
    "kit.jso[[:digit:][:alpha:]]",
    "kit.jso[[=n=]]",
    "kit.jso[[.n.]]",
    "kit.jso[n:]",
    "kit.jso[:n]",
    "kit.js[[:alpha:]]n",
    "kit.[[:lower:]]son",
  ]) {
    test(`touch .agents/${name} is block`, () => {
      assert.equal(verdict(`touch .agents/${name}`), "block");
    });
  }

  test("a stream name is still cut", () => {
    for (const brackets of [false, true]) {
      assert.equal(
        canonicalPath("a\\kit.json:x", "win32", { brackets }),
        "a\\kit.json",
      );
      assert.equal(
        canonicalPath("a\\[id]:x", "win32", { brackets }),
        "a\\[id]",
      );
    }
    assert.equal(verdict("touch .agents/kit.json:stream"), "block");
  });
});

const BODY = Array.from({ length: 8 }, (_, at) => `line ${at} it's "x`).join(
  "\n",
);
const heredoc = (sink, body = BODY) => `${sink} <<'EOF'\n${body}\nEOF\n`;

describe("a long write under a drive home", () => {
  for (const [name, command, expected] of [
    ["a quoted home", heredoc('cat > "$HOME/f"'), "pass"],
    ["a braced home", heredoc('cat > "${HOME}/f"'), "pass"],
    ["a bare home", heredoc("cat > $HOME/f"), "pass"],
    ["a home value", `D=$HOME/notes\n${heredoc('cat > "$D/f"')}`, "pass"],
    ["an unset variable", heredoc('cat > "$D/f"'), "pass"],
    ["a previous folder", heredoc('cat > "$OLDPWD/f"'), "pass"],
    ["a home assignment", `HOME=/x\n${heredoc('cat > "$HOME/f"')}`, "pass"],
    [
      "a hard reset after",
      `${heredoc('cat > "$HOME/f"')}git reset --hard`,
      "ask",
    ],
    [
      "a protected file under the home",
      heredoc('cat > "$HOME/engine/workspaces.json"'),
      "block",
    ],
    [
      "a forced push after",
      `${heredoc('cat > "$HOME/f"')}git push -f origin main`,
      "block",
    ],
    [
      "a forced push in the body",
      heredoc('cat > "$HOME/f"', `git push -f origin main\n${BODY}`),
      "block",
    ],
  ]) {
    test(`${name} is ${expected}`, () => {
      assert.equal(verdict(command), expected);
    });
  }
});
