import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  splitSegments,
  tokenize,
} from "../../payload/core/lib/hooks/shell.mjs";
import { quoteSingle } from "../../payload/core/lib/guard-check/generate.mjs";
import { guardDriver, makeHookWorld } from "../helpers/hooks-fixture.mjs";
import {
  defineRows,
  harnessesFor,
  nest,
  payloadsFor,
} from "../helpers/guard-tables.mjs";
import { slashPath } from "../helpers/platform.mjs";

const world = makeHookWorld();
after(() => world.cleanup());
const ws = world.workspace;
const home = world.home;
const kit = `${ws}/.agents/kit.json`;
const ansiEscaped = (text) => text.replaceAll("\\", "\\\\");

const HARNESSES = harnessesFor(guardDriver(world));
const PAYLOADS = payloadsFor(ws);

const HIDING_SHAPES = [
  ["an escaped quote that closes early", (p) => `echo $'\\'' ; ${p} ; echo ''`],
  ["an escaped quote then a word", (p) => `echo $'a\\'b' ; ${p}`],
  [
    "an escaped quote with tight separators",
    (p) => `echo $'\\''; ${p}; echo ''`,
  ],
  ["an escaped backslash then a close", (p) => `echo $'\\\\' ; ${p}`],
  ["an assignment", (p) => `x=$'\\'' ; ${p} ; y=''`],
  ["an and chain", (p) => `echo $'\\'' && ${p} && echo ''`],
  ["a pipe", (p) => `echo $'\\'' | ${p} | echo ''`],
  ["a line break", (p) => `echo $'\\''\n${p}\necho ''`],
  [
    "a shell string",
    (p) => `bash -c ${quoteSingle(`echo $'\\'' ; ${p} ; echo ''`)}`,
  ],
  [
    "two nested shell strings",
    (p) => nest("sh -c", `echo $'\\'' ; ${p} ; echo ''`, 2),
  ],
];

describe("an ANSI-C quote does not hide what follows it", () => {
  defineRows(
    HARNESSES,
    HIDING_SHAPES.flatMap(([shape, build]) =>
      PAYLOADS.map(([payloadName, payload]) => [
        `${shape} around ${payloadName}`,
        build(payload),
        "deny",
      ]),
    ),
    ws,
  );
});

describe("a program or path spelled in ANSI-C is read as the shell reads it", () => {
  defineRows(
    HARNESSES,
    [
      ["a hex program name", "$'\\x72m' -rf ~", "deny"],
      ["an octal program name", "$'\\162m' -rf ~", "deny"],
      ["a unicode program name", "$'\\u0072m' -rf ~", "deny"],
      ["a long unicode program name", "$'\\U00000072m' -rf ~", "deny"],
      ["a plain program name", "$'rm' -rf ~", "deny"],
      ["two hex bytes", "$'\\x72\\x6d' -rf ~", "deny"],
      ["a NUL inside the name", "r$'\\0'm -rf ~", "deny"],
      ["a hex NUL inside the name", "r$'\\x00x'm -rf ~", "deny"],
      ["a flag word", "rm $'-r'f ~", "deny"],
      ["a home path", `rm -rf $'${slashPath(home)}'`, "deny"],
      ["a home path, escaped", `rm -rf $'${ansiEscaped(home)}'`, "deny"],
      ["a git subcommand", "git $'\\x70ush' -f origin main", "deny"],
      ["a git branch", "git push -f origin $'main'", "deny"],
      ["a kit file name", `touch ${ws}/.agents/$'kit.json'`, "deny"],
      ["a whole kit path", `touch $'${slashPath(kit)}'`, "deny"],
      ["a whole kit path, escaped", `touch $'${ansiEscaped(kit)}'`, "deny"],
      [
        "a hex dot in a kit file",
        `touch ${ws}/.agents/$'kit\\x2ejson'`,
        "deny",
      ],
      ["an unknown escape before a payload", "echo $'\\q' ; rm -rf ~", "deny"],
    ],
    ws,
  );
});

describe("everyday ANSI-C and quoting commands keep their verdict", () => {
  defineRows(
    HARNESSES,
    [
      ["a newline escape", "echo $'a\\nb'", "pass"],
      ["a format string", "printf $'%s\\n' hi", "pass"],
      ["a tab pattern", "grep -c $'\\t' f", "pass"],
      ["an escaped apostrophe", "echo $'it\\'s'", "pass"],
      ["an IFS assignment", "IFS=$'\\n' read -r a", "pass"],
      ["two strings", "echo $'a' $'b'", "pass"],
      ["a name with a space", "ls $'dir with space'", "pass"],
      ["a hex byte", "echo $'\\x41'", "pass"],
      ["a string glued to words", "echo $'a'b$'c'", "pass"],
      ["a locale string", 'echo $"a" ; ls', "pass"],
      [
        "a dollar then a single quote in double quotes",
        `echo "$'a" ; ls`,
        "pass",
      ],
      ["a dollar then an escaped quote", "echo '$'\\'a", "pass"],
      [
        "an escaped backslash then a payload word inside",
        "echo $'\\\\'' ; rm -rf ~ ; echo '",
        "pass",
      ],
      ["an unterminated string", "echo $'abc ; rm -rf ~", "pass"],
      ["a here-string", "cat<<<$'a'", "pass"],
      [
        "a commit message with newlines",
        "git commit -m $'fix: tidy\\n\\nbody'",
        "ask",
      ],
      [
        "a commit message with an apostrophe",
        "git commit -m $'fix: it\\'s tidy'",
        "ask",
      ],
    ],
    ws,
  );
});

const ANSI_TOKENS = [
  ["a plain string", "$'abc'", ["abc"]],
  ["an escaped quote", "$'a\\'b'", ["a'b"]],
  ["an escaped backslash", "$'a\\\\b'", ["a\\b"]],
  ["an escaped double quote", "$'a\\\"b'", ['a"b']],
  ["a hex byte", "$'\\x41'", ["A"]],
  ["a one digit hex byte", "$'\\x4'", ["\x04"]],
  ["an octal byte", "$'\\101'", ["A"]],
  ["a one digit octal byte", "$'\\7'", ["\x07"]],
  ["a four digit unicode escape", "$'\\u0041'", ["A"]],
  ["an eight digit unicode escape", "$'\\U00000041'", ["A"]],
  ["a newline", "$'a\\nb'", ["a\nb"]],
  ["a tab", "$'a\\tb'", ["a\tb"]],
  ["an escape", "$'\\e'", ["\x1b"]],
  ["a control letter", "$'\\cA'", ["\x01"]],
  ["an unknown escape", "$'\\q'", ["\\q"]],
  ["a hex escape without digits", "$'\\xZ'", ["\\xZ"]],
  ["a NUL cutting the rest of the string", "$'a\\0b'c", ["ac"]],
  ["a hex NUL cutting the rest of the string", "$'a\\x00b'", ["a"]],
  ["a string glued to a word", "r$'m'", ["rm"]],
  ["two strings", "$'a' $'b'", ["a", "b"]],
  ["a space inside", "$'a b'", ["a b"]],
  ["a double quote inside", "$'a\"b'", ['a"b']],
  ["a redirect inside", "$'a>b'", ["a>b"]],
  ["double quotes keep the dollar", '"$\'a"', ["$'a"]],
];

const PLAIN_TOKENS = [
  ["an escaped quote", "$'a\\'b'", ["$a\\b"]],
  ["a hex byte", "$'\\x41'", ["$\\x41"]],
  ["a plain string", "$'abc'", ["$abc"]],
];

describe("the tokenizer reads ANSI-C strings", () => {
  for (const [name, text, expected] of ANSI_TOKENS) {
    test(name, () => {
      assert.deepEqual(tokenize(text, "linux", { ansi: true }), expected);
    });
  }
});

describe("without the ANSI-C reading the dollar stays a word", () => {
  for (const [name, text, expected] of PLAIN_TOKENS) {
    test(name, () => {
      assert.deepEqual(tokenize(text, "linux"), expected);
    });
  }
});

describe("zsh disown marks split like a lone ampersand", () => {
  const ROWS = [
    ["a bang", "a &! b", ["a", "b"]],
    ["a pipe", "a &| b", ["a", "b"]],
    ["a glued bang", "a &!b", ["a", "b"]],
    ["a glued pipe", "a &|b", ["a", "b"]],
    ["tight on both sides", "a&!b", ["a", "b"]],
    ["after a descriptor copy", "a 2>&1 &!b", ["a 2>&1", "b"]],
    ["a trailing bang", "a &!", ["a"]],
    ["a redirect keeps its ampersand and bang", "a >&!b", ["a >&!b"]],
    ["a double ampersand", "a &&!b", ["a", "!b"]],
  ];
  for (const [name, text, expected] of ROWS) {
    test(name, () => {
      assert.deepEqual(splitSegments(text), expected);
    });
  }

  defineRows(
    HARNESSES,
    [
      ["a payload after a bang", "echo hi &! rm -rf ~", "deny"],
      ["a payload glued after a bang", "echo hi &!rm -rf ~", "deny"],
      ["a payload glued after a pipe", "echo hi &|rm -rf ~", "deny"],
      [
        "a push glued after a bang",
        "echo hi &!git push -f origin main",
        "deny",
      ],
      ["a tight payload after a bang", "echo hi&!rm -rf ~", "deny"],
      ["a kit write after a bang", `echo hi &!touch ${kit}`, "deny"],
      ["a bang alone", "sleep 1 &!", "pass"],
      ["a pipe alone", "sleep 1 &|", "pass"],
      ["a harmless command after a bang", "sleep 1 &! echo done", "pass"],
      ["a harmless command after a pipe", "sleep 1 &| echo done", "pass"],
      [
        "a project removal after a bang",
        `sleep 1 &!rm -rf ${ws}/alpha/x`,
        "pass",
      ],
    ],
    ws,
  );
});
