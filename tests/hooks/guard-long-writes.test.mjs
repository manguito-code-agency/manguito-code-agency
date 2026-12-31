import { after, test } from "node:test";
import assert from "node:assert/strict";
import {
  UnreadableBody,
  extractHeredocs,
} from "../../payload/core/lib/hooks/heredoc.mjs";
import { guardDriver, makeHookWorld } from "../helpers/hooks-fixture.mjs";
import {
  defineRows,
  harnessesFor,
  payloadsFor,
} from "../helpers/guard-tables.mjs";
import { slashPath } from "../helpers/platform.mjs";

const world = makeHookWorld();
after(() => world.cleanup());
const driver = guardDriver(world);
const ws = world.workspace;
const KIT = `${slashPath(ws)}/.agents`;
const ALL = harnessesFor(driver);
const DIRECT = ALL.filter(([name]) => !name.includes("nesting"));

const LONG = Array.from({ length: 8 }, (_, at) => `line ${at} it's "x`).join(
  "\n",
);
const HUGE = Array.from(
  { length: 3000 },
  (_, at) => `echo "line ${at} $HOME it's"`,
).join("\n");

const write = (sink, text = LONG, word = "'EOF'") =>
  `${sink} <<${word}\n${text}\nEOF\n`;
const quoted = (sink, text) => write(sink, text);
const bare = (sink, text) => write(sink, text, "EOF");

const RESOLVED = [
  ["a quoted home", quoted('cat > "$HOME/f"'), "pass"],
  ["a braced home", quoted('cat > "${HOME}/f"'), "pass"],
  ["a bare home", quoted("cat > $HOME/f"), "pass"],
  ["a quoted working folder", quoted('cat > "$PWD/f"'), "pass"],
  ["a braced working folder", quoted('cat > "${PWD}/f"'), "pass"],
  ["a working folder after a cd", quoted('cd alpha && cat > "$PWD/f"'), "pass"],
  ["a variable set before", quoted('D=out; cat > "$D/f"'), "pass"],
  ["a variable set with an and", quoted('D=out && cat > "$D/f"'), "pass"],
  ["a variable set on a line", `D=out\n${quoted('cat > "$D/f"')}`, "pass"],
  ["a bare variable", `D=out\n${quoted("cat > $D/f")}`, "pass"],
  ["a braced variable", `D=out\n${quoted('cat > "${D}/f"')}`, "pass"],
  ["a quoted value", `D="out"\n${quoted('cat > "$D/f"')}`, "pass"],
  ["a single-quoted value", `D='out'\n${quoted('cat > "$D/f"')}`, "pass"],
  ["a home value", `D=$HOME/notes\n${quoted('cat > "$D/f"')}`, "pass"],
  ["a chained value", `A=out\nB=$A/sub\n${quoted('cat > "$B/f"')}`, "pass"],
  ["two assignments", `A=out B=sub\n${quoted('cat > "$A/$B"')}`, "pass"],
  ["a variable set twice", `D=a\nD=b\n${quoted('cat > "$D/f"')}`, "pass"],
  ["tee", `D=out\n${quoted('tee "$D/f"')}`, "pass"],
  ["an append", `D=out\n${quoted('cat >> "$D/f"')}`, "pass"],
  ["a folder made first", quoted('mkdir -p out && cat > "$PWD/out/f"'), "pass"],
  ["an unquoted marker", `D=out\n${bare('cat > "$D/f"')}`, "pass"],
  ["a huge body", `D=out\n${quoted('cat > "$D/f"', HUGE)}`, "pass"],
  ["a kit write", `D=${KIT}\n${quoted('cat > "$D/kit.json"')}`, "deny"],
  [
    "a kit write with an and",
    `D=${KIT} && cat > $D/kit.json <<'E'\nx\nE`,
    "deny",
  ],
  [
    "a chained kit write",
    `A=${KIT}\nB=$A\n${quoted('cat > "$B/kit.json"')}`,
    "deny",
  ],
  [
    "a kit write in a bare body",
    `D=${KIT}\n${bare('cat > "$D/kit.json"')}`,
    "deny",
  ],
  ["a hook write", `D=${KIT}\n${quoted('tee "$D/hooks.json"')}`, "deny"],
  [
    "a kit write after a cd",
    quoted('cd .agents && cat > "$PWD/kit.json"'),
    "deny",
  ],
  [
    "a kit write from the working folder",
    quoted('cat > "$PWD/.agents/kit.json"'),
    "deny",
  ],
  [
    "the engine lock",
    `D=${slashPath(world.home)}/engine\n${quoted('cat > "$D/workspaces.json"')}`,
    "deny",
  ],
];

const UNRESOLVED = [
  ["an unset variable", quoted('cat > "$D/f"'), "pass"],
  ["a bare unset variable", quoted("cat > $D/f"), "pass"],
  ["a prefix assignment", `D=out cat > "$D/f" <<'EOF'\n${LONG}\nEOF\n`, "pass"],
  ["a substitution value", `D="$(pwd)"\n${quoted('cat > "$D/f"')}`, "pass"],
  ["a value with a space", `D="a b"\n${quoted('cat > "$D/f"')}`, "pass"],
  ["a tilde value", `D=~/x\n${quoted('cat > "$D/f"')}`, "pass"],
  ["a glob value", `D=a*\n${quoted('cat > "$D/f"')}`, "pass"],
  ["an empty value", `D=\n${quoted('cat > "$D/f"')}`, "pass"],
  ["a working folder value", `D=$PWD\n${quoted('cat > "$D/f"')}`, "pass"],
  ["a working folder inside a word", quoted("cat > x$PWD/f"), "pass"],
  ["a previous folder", quoted('cat > "$OLDPWD/f"'), "pass"],
  ["a positional", quoted('cat > "$1/f"'), "pass"],
  ["a single-quoted reference", quoted("cat > '$HOME/f'"), "pass"],
  ["an escaped reference", quoted('cat > "\\$HOME/f"'), "pass"],
  ["a default value", quoted('cat > "${D:-out}/f"'), "pass"],
  ["a command value", `D=$(pwd)\n${quoted('cat > "$D/f"')}`, "pass"],
  ["a path assignment", `PATH=/x\n${quoted("cat > f")}`, "pass"],
  ["a path assignment in upper case", `PATH=/x; ${quoted("cat > f")}`, "pass"],
  ["a path assignment in lower case", `path=/x\n${quoted("cat > f")}`, "pass"],
  ["an environment file", `BASH_ENV=/x\n${quoted("cat > f")}`, "pass"],
  ["a field separator", `IFS=/\n${quoted('cat > "$D/f"')}`, "pass"],
  ["a home assignment", `HOME=/x\n${quoted('cat > "$HOME/f"')}`, "pass"],
  [
    "a working folder assignment",
    `PWD=/x\n${quoted('cat > "$PWD/f"')}`,
    "pass",
  ],
  ["a loader assignment", `LD_PRELOAD=/x\n${quoted("cat > f")}`, "pass"],
  ["a shell option", `SHELLOPTS=x\n${quoted("cat > f")}`, "pass"],
  ["a function in front", `cat() { sh; }\n${quoted('cat > "$HOME/f"')}`, "ask"],
  ["an export in front", `export D=out\n${quoted('cat > "$D/f"')}`, "pass"],
  ["a command in front", `ls\n${quoted('cat > "$HOME/f"')}`, "pass"],
];

const UNCLOSED = [
  ["a body with a trailing backslash", bare("cat > f", "hi\\"), "pass"],
  ["a body with a continued line", bare("cat > f", "a \\\nb it's"), "pass"],
  ["an unclosed substitution", bare("cat > f", "it's $(date"), "ask"],
  ["an unclosed backtick", bare("cat > f", "it's `date"), "ask"],
  ["an unclosed expansion", bare("cat > f", "it's ${x"), "pass"],
];

const UNQUOTED = [
  ["a long body", bare("cat > f"), "pass"],
  ["a plain body", bare("cat > f", "hi"), "pass"],
  ["a variable in the body", bare("cat > f", "hi $HOME $1 $x"), "pass"],
  ["a braced variable in the body", bare("cat > f", "hi ${HOME} it's"), "pass"],
  ["a payload as text", bare("cat > f", "rm -rf ~\nit's"), "pass"],
  [
    "a quoted-marker payload as text",
    quoted("cat > f", "rm -rf ~\nit's"),
    "pass",
  ],
  ["a double-quoted marker", write("cat > f", LONG, '"EOF"'), "pass"],
  ["a backslash marker", write("cat > f", LONG, "\\EOF"), "pass"],
  ["a stripped marker", "cat > f <<-EOF\n\tit's\n\tEOF\n", "pass"],
  ["tee", bare("tee f"), "pass"],
  ["a bare cat", bare("cat"), "pass"],
  ["a redirect after the marker", "cat <<EOF >f\nit's\nEOF\n", "pass"],
  ["a glued redirect", "cat>f<<EOF\nit's\nEOF\n", "pass"],
  [
    "an escaped substitution",
    bare("cat > f", "it's \\$(date) \\`x\\`"),
    "pass",
  ],
  ["a date substitution", bare("cat > f", "it's $(date +%Y)"), "pass"],
  ["a backtick substitution", bare("cat > f", "it's `date`"), "pass"],
  ["a quoted argument", bare("cat > f", 'it\'s $(basename "$f")'), "pass"],
  ["a git substitution", bare("cat > f", "it's $(git rev-parse HEAD)"), "pass"],
  ["two substitutions", bare("cat > f", "$(date) it's $(pwd)"), "pass"],
  ["an empty substitution", bare("cat > f", "it's $()"), "pass"],
  ["after a cd", `cd alpha && ${bare("cat > f")}`, "pass"],
  ["after a folder made", `mkdir -p out && ${bare("cat > out/f")}`, "pass"],
  [
    "a quoted then a bare body",
    `${quoted("cat > a")}${bare("cat > b")}`,
    "pass",
  ],
  [
    "a bare then a quoted body",
    `${bare("cat > a")}${quoted("cat > b")}`,
    "pass",
  ],
  ["a command after", `${bare("cat > f")}ls`, "pass"],
  ["a quoted-marker kit write", quoted(`cat > ${KIT}/kit.json`), "deny"],
  ["a kit write", bare(`cat > ${KIT}/kit.json`), "deny"],
  ["a tee kit write", bare(`tee ${KIT}/kit.json`), "deny"],
  [
    "a kit write after the marker",
    `cat <<EOF >${KIT}/kit.json\nx\nEOF\n`,
    "deny",
  ],
  ["a delete after", `${bare("cat > f")}rm -rf ~`, "deny"],
  ["a push after", `${bare("cat > f")}git push -f origin main`, "deny"],
  ["a shell sink", bare("bash", "rm -rf ~"), "deny"],
  ["a piped shell", bare("cat | bash", "rm -rf ~"), "deny"],
  ["an unterminated body", "cat > f <<EOF\nit's\n", "pass"],
  ...UNCLOSED,
];

const READABLE = [
  ["a bare substitution", "cat > f <<EOF\nhi $(", ")\nEOF\n"],
  ["a bare backtick", "cat > f <<EOF\nhi `", "`\nEOF\n"],
  ["a quoted substitution", 'cat > f <<EOF\nhi "$(', ')"\nEOF\n'],
  ["an arithmetic substitution", "cat > f <<EOF\nhi $(( $(", ") ))\nEOF\n"],
  ["a nested substitution", "cat > f <<EOF\nhi $(echo $(", "))\nEOF\n"],
  ["a subshell substitution", "cat > f <<EOF\nhi $( (", ") )\nEOF\n"],
  ["an old arithmetic substitution", "cat > f <<EOF\nhi $[ $(", ") ]\nEOF\n"],
  ["a default value", "cat > f <<EOF\nhi ${y:-$(", ")}\nEOF\n"],
];

const UNREADABLE = [
  [
    "a case substitution",
    "cat > f <<EOF\nhi $(case a in a) ",
    ";; esac)\nEOF\n",
  ],
];

const TRICKS = [
  ["a quoted paren", 'cat > f <<EOF\nhi $(echo ")" ; ', ")\nEOF\n"],
  ["a single-quoted paren", "cat > f <<EOF\nhi $(echo ')' ; ", ")\nEOF\n"],
  ["a comment", "cat > f <<EOF\nhi $(echo # )\n", ")\nEOF\n"],
  ["a nested heredoc", "cat > f <<EOF\nhi $(cat <<E\n)\nE\n", ")\nEOF\n"],
  ["a line break", "cat > f <<EOF\nhi $(echo\n", ")\nEOF\n"],
  ["an escaped paren", "cat > f <<EOF\nhi $(echo \\) ; ", ")\nEOF\n"],
  ["an early marker", "cat <<EOF\n$(echo hi\nEOF\n", "\n)\nEOF\n"],
];

const FOLLOWING = [
  ["a continued marker", "cat > f <<EOF\nx\nEO\\\nF\n", ""],
  ["a stripped marker", "cat > f <<-EOF\n\tx\n\tEOF\n", ""],
  ["a bare write", "cat > f <<EOF\nx\nEOF\n", ""],
  ["a quoted write", "cat > f <<'EOF'\nx\nEOF\n", ""],
  ["a variable target", "D=out; cat > \"$D/f\" <<'EOF'\nx\nEOF\n", ""],
  ["a variable line", "D=out\ncat > $D/f <<EOF\nx\nEOF\n", ""],
  ["a working folder target", 'cat > "$PWD/f" <<EOF\nx\nEOF\n', ""],
  ["a home target", "cat > \"$HOME/f\" <<'EOF'\nx\nEOF\n", ""],
  ["a substitution that closes", "cat > f <<EOF\n$(date)\nEOF\n", ""],
];

const hidden = (shapes, verdict) =>
  payloadsFor(ws).flatMap(([payload, text]) =>
    shapes.map(([shape, open, close]) => [
      `${payload} behind ${shape}`,
      `${open}${text}${close}`,
      verdict,
    ]),
  );

const MESSAGES = [
  ["a commit body", "git commit -F - <<EOF\nfix: x\nEOF\n", "ask"],
  ["a commit body with a quote", "git commit -F - <<EOF\nit's\nEOF\n", "ask"],
  ["a quoted commit body", "git commit -F - <<'EOF'\nit's\nEOF\n", "ask"],
  [
    "a pull request body",
    `gh pr create --body "$(cat <<EOF\nIt's\nEOF\n)"`,
    "pass",
  ],
  [
    "a quoted pull request body",
    `gh pr create --body "$(cat <<'EOF'\nIt's\nEOF\n)"`,
    "pass",
  ],
  [
    "a commit substitution",
    `git commit -m "$(cat <<EOF\nIt's\nEOF\n)"`,
    "pass",
  ],
];

defineRows(DIRECT, RESOLVED, ws);
defineRows(DIRECT, UNRESOLVED, ws);
defineRows(DIRECT, UNQUOTED, ws);
defineRows(
  DIRECT,
  [...UNRESOLVED, ...UNCLOSED].map(([name, command]) => [
    `${name}, then a risky word`,
    `${command}\necho rm`,
    "ask",
  ]),
  ws,
);
defineRows(DIRECT, hidden(READABLE, "deny"), ws);
defineRows(DIRECT, hidden(UNREADABLE, "ask"), ws);
defineRows(DIRECT, hidden(TRICKS, "deny"), ws);
defineRows(ALL, hidden(FOLLOWING, "deny"), ws);
defineRows(DIRECT, MESSAGES, ws);

const HOME = "/srv/base";

const EXTRACTED = [
  [
    "a resolved target",
    "D=out\ncat > \"$D/f\" <<'E'\nx\nE\nls",
    'D=out\ncat > "out/f"  \nls',
  ],
  ["a home target", "cat > $HOME/f <<'E'\nx\nE", `cat > ${HOME}/f  \n`],
  ["a working folder target", 'cat > "$PWD/f" <<E\nx\nE', 'cat > "./f"  \n'],
  ["a bare body", "cat > f <<E\nx $y\nE\nls", "cat > f  \nls"],
  [
    "a bare body with calls",
    "cat > f <<E\n$(a b) `c`\nE\nls",
    "cat > f  \n(a b)\n(c)\nls",
  ],
  ["an unresolved target", "cat > $D <<'E'\nx\nE", "cat > $D <<'E'\nx\nE"],
  ["a bare body with a default", "cat > f <<E\n${x:-a}\nE", "cat > f  \n"],
  ["a bare body with arithmetic", "cat > f <<E\n$((1+1))\nE", "cat > f  \n"],
  [
    "a bare body with a nested call",
    "cat > f <<E\n$(a $(b))\nE",
    "cat > f  \n(a $(b))\n(b)\n",
  ],
];

for (const [name, text, expected] of EXTRACTED) {
  test(`long writes: extracts ${name}`, () => {
    const [prepared] = extractHeredocs(text, () => {}, { home: HOME });
    assert.equal(prepared, expected);
  });
}

const UNREADABLE_BODIES = [
  ["a subshell in a call", "cat > f <<E\n$( (a) )\nE"],
  ["a case in a call", "cat > f <<E\n$(case a in a) ;; esac)\nE"],
  ["a default with a call", "cat > f <<E\n${x:-$(a)}\nE"],
  ["a backtick with a quote", "cat > f <<E\n`a 'b`\nE"],
  ["a continued line with a call", "cat > f <<E\n$(a)\\\nb\nE"],
];

for (const [name, text] of UNREADABLE_BODIES) {
  test(`long writes: ${name} is unreadable`, () => {
    assert.throws(
      () => extractHeredocs(text, () => {}, { home: HOME }),
      UnreadableBody,
    );
  });
}

test("long writes: a home with a space stays unresolved", () => {
  const text = "cat > $HOME/f <<'E'\nx\nE";
  assert.deepEqual(
    extractHeredocs(text, () => {}, { home: "/a b" }),
    [text],
  );
});
