import { after, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { combine } from "../../payload/core/lib/hooks/run.mjs";
import { loadCorpus } from "../../payload/core/lib/guard-check/corpus.mjs";
import { expandPlaceholders } from "../../payload/core/lib/guard-check/judge.mjs";
import { BASH_PATHS, commitWorld } from "../helpers/commit-gate.mjs";
import { plantHook } from "../helpers/commit-repo.mjs";
import { nativePath, posixOnly, slashPath } from "../helpers/platform.mjs";

const w = commitWorld();
after(() => w.world.cleanup());
const ws = w.world.workspace;
const typedWs = slashPath(ws);
const LONG = "x".repeat(120);

w.put("alpha/good.txt", "feat: add x\n");
w.put("alpha/bad.txt", "Update stuff.\n");
w.put("alpha/warn.txt", "feat: add x\nbody right after\n");
w.put("alpha/long.txt", `feat: add x\n\n${LONG}\n`);
w.put(
  "beta/.commitlintrc.json",
  JSON.stringify({ rules: { "type-enum": [2, "always", ["feat"]] } }),
);
w.put("gamma/commitlint.config.js", "module.exports = {};");

const heredoc = (body, word = "'EOF'", end = "EOF") =>
  `git commit -m "$(cat <<${word}\n${body}\n${end}\n)"`;

const passRows = [
  ["a plain -m", 'git commit -m "feat: add x"'],
  ["a header and a body", 'git commit -m "feat: add x" -m "body text"'],
  ["-am", 'git commit -am "feat: add x"'],
  ["-qam", 'git commit -qam "feat: add x"'],
  ["-sm", 'git commit -sm "feat: add x"'],
  ["--message=", 'git commit --message="feat: add x"'],
  ["--message", 'git commit --message "feat: add x"'],
  ["an abbreviated --mess", 'git commit --mess "feat: add x"'],
  ["--amend --no-edit", "git commit --amend --no-edit"],
  ["--fixup HEAD", "git commit --fixup HEAD"],
  ["--fixup=HEAD", "git commit --fixup=HEAD"],
  ["--dry-run", "git commit --dry-run"],
  ["--amend with a good -m", 'git commit --amend -m "fix: x"'],
  ["a merge header", `git commit -m "Merge branch 'x' into y"`],
  ["a revert header", `git commit -m 'Revert "feat: x"'`],
  ["a fixup header", 'git commit -m "fixup! feat: x"'],
  ["no commit at all", "git status"],
  ["git log with the word", "git log --grep commit"],
  ["an unrelated command", "echo hello"],
  [
    "the kit's own message check",
    `node ${typedWs}/.agents/core/bin/mca.mjs git check alpha --for commit --message-file good.txt`,
  ],
  [
    "the kit's own message check before a good commit",
    `node ${typedWs}/.agents/core/bin/mca.mjs git check alpha --for commit --message-file good.txt && git commit -F good.txt`,
  ],
  ["a chain", 'git add . && git commit -m "feat: x"'],
  [
    "a glued subshell with a good message",
    'if true;then(git commit -m "feat: x");fi',
  ],
  [
    "a line break inside the word commit with a good message",
    'git com\\\nmit -m "feat: x"',
  ],
  [
    "a backslash line break with a good message",
    'git \\\n  commit -m "feat: x"',
  ],
  [
    "a subshell behind if with a good message",
    'if true; then (git commit -m "feat: x"); fi',
  ],
  ["sudo -u", 'sudo -u me git commit -m "feat: y"'],
  ["env", 'env A=1 git commit -m "feat: y"'],
  ["-C", `git -C ${typedWs}/alpha commit -m "feat: y"`],
  ["a heredoc body", heredoc("feat: x\n\nbody text")],
  ["a double-quoted heredoc word", heredoc("feat: x\n\nbody text", '"EOF"')],
  [
    "an unquoted heredoc with no expansion",
    heredoc("feat: x\n\nbody text", "EOF"),
  ],
  ["a heredoc body with a lone double quote", heredoc('feat: the " quote')],
  ["a heredoc body with an apostrophe", heredoc("feat: don't stop")],
  [
    "--message= with a heredoc",
    "git commit --message=\"$(cat <<'EOF'\nfeat: x\nEOF\n)\"",
  ],
  [
    "a heredoc as the second -m",
    `git commit -m "feat: x" -m "$(cat <<'EOF'\nbody text\nEOF\n)"`,
  ],
  ["-F", "git commit -F good.txt"],
  ["-Ffile", "git commit -Fgood.txt"],
  ["--file", "git commit --file good.txt"],
  ["--file=", "git commit --file=good.txt"],
  [
    "a human co-author trailer",
    'git commit -m "feat: x" --trailer "Co-authored-by: Sam <sam@example.com>"',
  ],
  [
    "--cleanup=strip dropping a long comment",
    `git commit --cleanup=strip -m "feat: x\n\n# ${LONG}"`,
  ],
  [
    "core.commentChar respected",
    `git -c core.commentChar=';' commit --cleanup=strip -m "feat: x\n\n;${LONG}"`,
  ],
];

const blockRows = [
  [
    "type-case and subject-full-stop",
    'git commit -m "Feat: add x."',
    [/type-case/, /subject-full-stop/, /Fixed example: feat: add x\b/],
  ],
  [
    "no type",
    'git commit -m "update stuff"',
    [/type-/, /<one of: feat, fix/, /: update stuff/],
  ],
  [
    "a long body line from a second -m",
    `git commit -m "feat: x" -m "${LONG}"`,
    [/body-max-line-length/, /Body lines wrapped at 100\./],
  ],
  ["-F with a bad message", "git commit -F bad.txt", [/type-/]],
  [
    "-F with a long body line",
    "git commit -F long.txt",
    [/body-max-line-length/],
  ],
  [
    "--amend with a bad -m",
    'git commit --amend -m "fix: x."',
    [/subject-full-stop/],
  ],
  [
    "an AI co-author trailer",
    'git commit -m "feat: x" --trailer "Co-authored-by: Claude <noreply@anthropic.com>"',
    [/no-ai-attribution/, /Remove the line "Co-authored-by: Claude/],
  ],
  ["a bad heredoc body", heredoc("Update stuff."), [/type-/]],
  ["a bad heredoc body with a quote", heredoc('Say "hi".'), [/type-/]],
  [
    "another repo's own config",
    `git -C ${typedWs}/beta commit -m "fix: x"`,
    [/type-enum/, /beta\/\.commitlintrc\.json/],
  ],
  [
    "cd into another repo",
    `cd ${typedWs}/beta && git commit -m "fix: x"`,
    [/beta\/\.commitlintrc\.json/],
  ],
  [
    "a nested subshell cd",
    `(cd ${typedWs}/beta && git commit -m "fix: x")`,
    [/beta\/\.commitlintrc\.json/],
  ],
  [
    "a header over the limit",
    `git commit -m "feat: ${LONG}"`,
    [/header-max-length/],
  ],
  [
    "a backslash line break inside the command",
    'git \\\n  commit -m "Bad."',
    [/type-/],
  ],
  [
    "a backslash line break before the message",
    'git commit \\\n  -m "Bad."',
    [/type-/],
  ],
  [
    "a backslash CRLF break inside the command",
    'git \\\r\n  commit -m "Bad."',
    [/type-/],
  ],
  [
    "a subshell behind if",
    'if true; then (git commit -m "Bad."); fi',
    [/type-/],
  ],
  ["a subshell behind a negation", '! (git commit -m "Bad.")', [/type-/]],
  [
    "a subshell glued to then",
    'if true;then(git commit -m "Bad.");fi',
    [/type-/],
  ],
  ["a subshell glued to a negation", '!(git commit -m "Bad.")', [/type-/]],
  ["a subshell glued to time", 'time(git commit -m "Bad.")', [/type-/]],
  [
    "a subshell glued to time with a flag",
    'time -p(git commit -m "Bad.")',
    [/type-/],
  ],
  [
    "a subshell glued to time with a double dash",
    'time --(git commit -m "Bad.")',
    [/type-/],
  ],
  [
    "a subshell glued to time with a flag and a double dash",
    'time -p --(git commit -m "Bad.")',
    [/type-/],
  ],
  [
    "a subshell glued to a named coproc",
    'coproc foo(git commit -m "Bad.")',
    [/type-/],
  ],
  [
    "a subshell glued to a coproc named by a variable",
    'coproc $x(git commit -m "Bad.")',
    [/type-/],
  ],
  [
    "a subshell glued to a coproc named by a default value",
    'coproc ${y:-a}(git commit -m "Bad.")',
    [/type-/],
  ],
  [
    "a line break before a glued subshell",
    'if true; then\\\n(git commit -m "Bad."); fi',
    [/type-/],
  ],
  [
    "a line break inside the word commit",
    'git com\\\nmit -m "Bad."',
    [/type-/],
  ],
  ["a line break inside the word git", 'g\\\nit commit -m "Bad."', [/type-/]],
  [
    "a subshell with a redirect",
    '(git commit -m "Bad.") > /dev/null',
    [/type-/],
  ],
  [
    "a comment that ends in a backslash",
    'echo hi # \\\ngit commit -m "Bad."',
    [/type-/],
  ],
  [
    "a comment with an apostrophe",
    `echo hi # it's\ngit commit -m "Bad."`,
    [/type-/],
  ],
  [
    "a comment and a line break in the commit",
    'ls # \\\n git \\\n commit -m "Bad."',
    [/type-/],
  ],
];

const askRows = [
  [
    "-F with a missing file",
    "git commit -F missing.txt",
    /missing, not a plain file/,
  ],
  ["-F from stdin", "git commit -F -", /standard input/],
  [
    "a file written in the same command",
    "printf 'feat: x' > m.txt && git commit -F m.txt",
    /same command/,
  ],
  [
    "a heredoc fed to -F -",
    "git commit -F - <<'EOF'\nfeat: x\nEOF",
    /standard input/,
  ],
  [
    "an unquoted heredoc with $X",
    heredoc("feat: $X", "EOF"),
    /\$ or a backtick/,
  ],
  [
    "a heredoc with no terminator",
    `git commit -m "$(cat <<'EOF'\nfeat: x\n)"`,
    /\$ or a backtick/,
  ],
  [
    "a heredoc with text after the closing quote",
    `git commit -m "$(cat <<'EOF'\nfeat: x\nEOF\n)x"`,
    /\$ or a backtick/,
  ],
  ["a variable", 'git commit -m "$MSG"', /\$ or a backtick/],
  ["a backtick", 'git commit -m "`x`"', /\$ or a backtick/],
  ["a single-quoted dollar", "git commit -m 'cost $5'", /\$ or a backtick/],
  ["bash -c", `bash -c "git commit -m 'bad'"`, /nested inside another command/],
  ["sh -c", `sh -c 'git commit -m bad'`, /nested inside another command/],
  ["xargs", "echo x | xargs git commit -m", /nested inside another command/],
  [
    "a bash -c behind the kit's message check",
    `node .agents/core/bin/mca.mjs git check alpha --for commit && bash -c "git commit -m 'bad'"`,
    /nested inside another command/,
  ],
  [
    "a message file rewritten beside the kit's message check",
    `node ${typedWs}/.agents/core/bin/mca.mjs git check alpha --for commit --message-file good.txt $(cp bad.txt good.txt) && git commit -F good.txt`,
    /written in the same command/,
  ],
  [
    "a commit handed to another kit command",
    "node .agents/core/bin/mca.mjs test-slot -- git commit -m bad",
    /nested inside another command/,
  ],
  [
    "xargs with a readable message",
    'echo x | xargs git commit -m "feat: x"',
    /nested inside another command/,
  ],
  [
    "xargs behind nice with a readable message",
    'echo x | xargs nice -n 5 git commit -m "feat: x"',
    /nested inside another command/,
  ],
  ["cmd /c", 'cmd /c "git commit -m bad"', /nested inside another command/],
  [
    "a command substitution",
    'echo $(git commit -m "feat: x")',
    /nested inside another command/,
  ],
  [
    "a good message after a comment that ends in a backslash",
    'echo hi # \\\ngit commit -m "feat: x"',
    /nested inside another command/,
  ],
  ["no message", "git commit", /editor would open/],
  ["--amend alone", "git commit --amend", /editor would open/],
  ["-c HEAD", "git commit -c HEAD", /reuses or re-edits/],
  ["-C HEAD", "git commit -C HEAD", /reuses or re-edits/],
  ["-e", 'git commit -e -m "feat: x"', /editor will open/],
  ["-t", "git commit -t tpl.txt", /editor would open/],
  [
    "--cleanup=auto",
    'git commit --cleanup=auto -m "feat: x"',
    /cannot be applied here/,
  ],
  ["-m and -F together", 'git commit -m "feat: x" -F good.txt', /both given/],
  [
    "a multi-character commentChar",
    `git -c core.commentChar=ab commit -m "feat: x"`,
    /single character/,
  ],
  ["an unknown option", 'git commit --nope -m "feat: x"', /does not know/],
  [
    "a folder built at run time",
    'git -C "$D" commit -m "feat: x"',
    /folder of this commit/,
  ],
  [
    "nine commits",
    Array.from({ length: 9 }, (_, at) => `git commit -m "feat: n${at}"`).join(
      "\n",
    ),
    /more than 8 commits/,
  ],
  [
    "a code config in a quoted native path",
    `git -C "${nativePath(`${ws}/gamma`)}" commit -m "anything"`,
    /commitlint config is code/,
  ],
  [
    "a code config with no hook",
    `git -C ${typedWs}/gamma commit -m "anything"`,
    /commitlint config is code \(commitlint\.config\.js\) and no commit-msg hook[\s\S]*git check gamma --for commit --message-file/,
  ],
];

for (const path of BASH_PATHS) {
  for (const [label, command] of passRows) {
    test(`${path}: ${label} passes`, () => {
      assert.deepEqual(w.judges[path](command), { decision: "pass", text: "" });
    });
  }
  for (const [label, command, patterns] of blockRows) {
    test(`${path}: ${label} is blocked`, () => {
      const { decision, text } = w.judges[path](command);
      assert.equal(decision, "deny", text);
      for (const pattern of patterns) assert.match(text, pattern);
    });
  }
  for (const [label, command, pattern] of askRows) {
    test(`${path}: ${label} asks`, () => {
      const { decision, text } = w.judges[path](command);
      assert.equal(decision, "ask", text);
      assert.match(text, pattern);
    });
  }
}

test(
  "a FIFO and a link in place of the message file ask",
  posixOnly("mkfifo and symlink"),
  () => {
    execFileSync("mkfifo", [join(ws, "alpha", "pipe.txt")]);
    execFileSync("ln", ["-s", "good.txt", join(ws, "alpha", "link.txt")]);
    for (const file of ["pipe.txt", "link.txt"]) {
      const { decision } = w.judges["Claude bash"](`git commit -F ${file}`);
      assert.equal(decision, "ask", file);
    }
  },
);

test("a 65 KiB message file asks", () => {
  w.put("alpha/huge.txt", `feat: x\n\n${"y".repeat(65 * 1024)}`);
  assert.equal(
    w.judges["Claude bash"]("git commit -F huge.txt").decision,
    "ask",
  );
});

test("a level-1 rule warns with the same text and does not stop the call", () => {
  const { decision, text } = w.judges["Claude bash"]("git commit -F warn.txt");
  assert.equal(decision, "pass");
  assert.match(text, /body-leading-blank/);
});

test("the same message is read the same in each bash dialect", () => {
  const texts = BASH_PATHS.map(
    (path) => w.judges[path]('git commit -m "Feat: add x."').text,
  );
  assert.equal(texts[0], texts[1]);
});

const powershellRows = [
  [
    "the kit's own message check",
    `node ${typedWs}/.agents/core/bin/mca.mjs git check alpha --for commit --message-file good.txt`,
    "pass",
    /^$/,
  ],
  ["a plain -m", 'git commit -m "feat: x"', "pass", /^$/],
  ["a single-quoted -m", "git commit -m 'feat: x'", "pass", /^$/],
  ["a bad -m", 'git commit -m "Feat: x."', "deny", /type-case/],
  ["the call operator", '& git commit -m "Feat: x."', "deny", /type-case/],
  ["git.exe", 'git.exe commit -m "Feat: x."', "deny", /type-case/],
  ["-F", "git commit -F good.txt", "pass", /^$/],
  ["a variable", 'git commit -m "feat: $x"', "ask", /built at run time/],
  ["a here-string", "git commit -m @'\nfeat: x\n'@", "ask", /cannot be read/],
  ["--%", "git commit --% -m x", "ask", /--%/],
  [
    "pwsh -Command",
    'pwsh -Command "git commit -m x"',
    "ask",
    /nested inside another command/,
  ],
  [
    "Set-Location into another repo",
    `Set-Location ${ws}/beta; git commit -m "fix: x"`,
    "deny",
    /beta\/\.commitlintrc\.json/,
  ],
  [
    "a pipeline from a file",
    "Get-Content good.txt | git commit -F -",
    "ask",
    /standard input/,
  ],
];

for (const [label, command, decision, pattern] of powershellRows) {
  test(`Claude PowerShell: ${label} is ${decision}`, () => {
    const found = w.judges["Claude PowerShell"](command);
    assert.equal(found.decision, decision, found.text);
    assert.match(found.text, pattern);
  });
}

test(
  "a code config with an executable commit-msg hook passes",
  posixOnly("exec bit"),
  () => {
    plantHook(join(ws, "gamma"), ".git/hooks/commit-msg");
    assert.equal(
      w.judges["Claude bash"](`git -C ${typedWs}/gamma commit -m "anything"`)
        .decision,
      "pass",
    );
  },
);

test(
  "a code config still blocks an AI trailer with a hook installed",
  posixOnly("exec bit"),
  () => {
    const { decision, text } = w.judges["Claude bash"](
      `git -C ${typedWs}/gamma commit -m "x" --trailer "Co-authored-by: Claude <noreply@anthropic.com>"`,
    );
    assert.equal(decision, "deny");
    assert.match(text, /no-ai-attribution/);
  },
);

test(
  "a hook that is only a sample or not executable does not count",
  posixOnly("exec bit"),
  () => {
    const fresh = commitWorld();
    try {
      fresh.put("gamma/commitlint.config.js", "module.exports = {};");
      plantHook(
        join(fresh.world.workspace, "gamma"),
        ".git/hooks/commit-msg.sample",
      );
      plantHook(join(fresh.world.workspace, "gamma"), ".git/hooks/commit-msg", {
        executable: false,
      });
      const { decision } = fresh.judges["Claude bash"](
        `git -C ${fresh.world.workspace}/gamma commit -m "x"`,
      );
      assert.equal(decision, "ask");
    } finally {
      fresh.world.cleanup();
    }
  },
);

test(
  "core.hooksPath decides where the commit-msg hook is",
  posixOnly("exec bit"),
  () => {
    const fresh = commitWorld();
    try {
      const gamma = join(fresh.world.workspace, "gamma");
      fresh.put("gamma/commitlint.config.js", "module.exports = {};");
      execFileSync("git", ["init", "-q", gamma]);
      execFileSync("git", [
        "-C",
        gamma,
        "config",
        "core.hooksPath",
        ".husky/_",
      ]);
      const command = `git -C ${gamma} commit -m "x"`;
      assert.equal(fresh.judges["Claude bash"](command).decision, "ask");
      plantHook(gamma, ".husky/_/commit-msg");
      assert.equal(fresh.judges["Claude bash"](command).decision, "pass");
    } finally {
      fresh.world.cleanup();
    }
  },
);

test("a JS config with a side effect never runs inside the hook", () => {
  const fresh = commitWorld();
  try {
    const marker = join(fresh.world.workspace, "ran.txt");
    fresh.put(
      "gamma/commitlint.config.js",
      `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "x");\nmodule.exports = {};\n`,
    );
    fresh.judges["Claude bash"](
      `git -C ${fresh.world.workspace}/gamma commit -m "x"`,
    );
    assert.equal(
      execFileSync("ls", [fresh.world.workspace])
        .toString()
        .includes("ran.txt"),
      false,
    );
  } finally {
    fresh.world.cleanup();
  }
});

test("the opt-outs: gates.commitMessage.enabled and MCA_SKIP_COMMIT_MESSAGE", () => {
  const off = commitWorld({
    kit: { gates: { commitMessage: { enabled: false } } },
  });
  try {
    assert.equal(
      off.judges["Claude bash"]('git commit -m "Update stuff."').decision,
      "pass",
    );
  } finally {
    off.world.cleanup();
  }
  const skipped = w.judges["Claude bash"](
    'git commit -m "Update stuff."',
    w.alpha,
    {
      MCA_SKIP_COMMIT_MESSAGE: "1",
    },
  );
  assert.equal(skipped.decision, "pass");
});

test("rules.git.commitRules and conventionalCommits change what the template enforces", () => {
  const custom = commitWorld({
    kit: {
      rules: {
        git: { commitRules: { "header-max-length": [2, "always", 20] } },
      },
    },
  });
  const plain = commitWorld({
    kit: { rules: { git: { conventionalCommits: false } } },
  });
  try {
    const long = 'git commit -m "feat: a header that is longer than twenty"';
    assert.equal(custom.judges["Claude bash"](long).decision, "deny");
    assert.equal(
      plain.judges["Claude bash"]('git commit -m "Update stuff."').decision,
      "pass",
    );
    assert.equal(
      plain.judges["Claude bash"](
        'git commit -m "x" --trailer "Co-authored-by: Claude <noreply@anthropic.com>"',
      ).decision,
      "deny",
    );
  } finally {
    custom.world.cleanup();
    plain.world.cleanup();
  }
});

test("noAiAttribution off lets an AI trailer through", () => {
  const open = commitWorld({
    kit: { rules: { git: { noAiAttribution: false } } },
  });
  try {
    const command =
      'git commit -m "feat: x" --trailer "Co-authored-by: Claude <noreply@anthropic.com>"';
    assert.equal(open.judges["Claude bash"](command).decision, "pass");
  } finally {
    open.world.cleanup();
  }
});

test("the guard runs first: a guard block stays a block and a guard ask stays an ask", () => {
  const blocked = w.judges["Claude bash"](
    'git push -f origin main && git commit -m "Update stuff."',
  );
  assert.equal(blocked.decision, "deny");
  assert.match(blocked.text, /Guard:/);
  assert.doesNotMatch(blocked.text, /Commit message/);
  const asked = w.judges["Claude bash"](
    'git reset --hard && git commit -m "feat: x"',
  );
  assert.equal(asked.decision, "ask");
  assert.match(asked.text, /Guard:/);
  const both = w.judges["Claude bash"](
    'git reset --hard && git commit -m "Update stuff."',
  );
  assert.equal(both.decision, "deny");
});

test("two commits in one call are each judged", () => {
  const { decision, text } = w.judges["Claude bash"](
    'git commit -m "feat: ok" && git commit -m "Bad."',
  );
  assert.equal(decision, "deny");
  assert.match(text, /type-/);
});

test("a message that reads differently with and without a background & asks", () => {
  const { decision, text } = w.judges["Claude bash"](
    'git commit -m "feat: one" & git commit -m "feat: two"',
  );
  assert.equal(decision, "ask", text);
  assert.match(text, /different messages depending on the shell/);
});

const RANK = { pass: 0, ask: 1, deny: 2 };

test("the v0.2.1 corpus gets no weaker verdict with the commit gate on", () => {
  const off = commitWorld({
    kit: { gates: { commitMessage: { enabled: false } } },
  });
  try {
    const commands = loadCorpus().filter((command) =>
      command.toLowerCase().includes("commit"),
    );
    assert.ok(commands.length > 20);
    for (const path of ["Claude bash", "Claude PowerShell", "Antigravity"]) {
      for (const raw of commands) {
        const on = w.judges[path](
          expandPlaceholders(raw, w.world),
          ws,
        ).decision;
        const base = off.judges[path](
          expandPlaceholders(raw, off.world),
          off.world.workspace,
        ).decision;
        assert.ok(RANK[on] >= RANK[base], `${path}: ${raw}`);
      }
    }
  } finally {
    off.world.cleanup();
  }
});

test("combine keeps a guard ask when the commit gate has nothing to say", () => {
  const guard = { action: "ask", message: "Guard: confirm" };
  assert.deepEqual(combine([guard, null]), guard);
  assert.deepEqual(combine([guard, { action: "pass", message: "" }]), guard);
  assert.equal(
    combine([guard, { action: "block", message: "Commit message: x" }]).action,
    "block",
  );
});

test("-s satisfies a signed-off-by rule and its absence is blocked", () => {
  w.put(
    "delta/.commitlintrc.json",
    JSON.stringify({
      rules: { "signed-off-by": [2, "always", "Signed-off-by:"] },
    }),
  );
  mkdirSync(join(ws, "delta", ".git"), { recursive: true });
  const signed = w.judges["Claude bash"](
    `git -C ${typedWs}/delta commit -sm "feat: x"`,
  );
  assert.equal(signed.decision, "pass", signed.text);
  const plain = w.judges["Claude bash"](
    `git -C ${typedWs}/delta commit -m "feat: x"`,
  );
  assert.equal(plain.decision, "deny");
  assert.match(plain.text, /signed-off-by/);
});
