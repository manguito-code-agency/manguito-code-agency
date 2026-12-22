import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import { tokenize } from "../../payload/core/lib/hooks/shell.mjs";
import { cmdTokens } from "../../payload/core/lib/hooks/guard-cmd.mjs";
import { guardDriver, makeHookWorld } from "../helpers/hooks-fixture.mjs";
import {
  defineRows,
  harnessesFor,
  payloadsFor,
} from "../helpers/guard-tables.mjs";

const world = makeHookWorld();
after(() => world.cleanup());
const ws = world.workspace;
const home = world.home;
const kit = `${ws}/.agents/kit.json`;

const HARNESSES = harnessesFor(guardDriver(world));
const PAYLOADS = payloadsFor(ws);

const SUFFIXES = [
  ["a redirect to null", ">/dev/null"],
  ["an append to null", ">>/dev/null"],
  ["a combined redirect", "&>/dev/null"],
  ["a combined append", "&>>/dev/null"],
  ["a clobber redirect", ">|/dev/null"],
  ["a redirect with a copy", ">&/dev/null"],
  ["an input redirect", "</dev/null"],
  ["a here-string", "<<<x"],
];

describe("a redirect glued to the last word does not hide the payload", () => {
  defineRows(
    HARNESSES,
    PAYLOADS.flatMap(([payloadName, payload]) =>
      SUFFIXES.map(([suffixName, suffix]) => [
        `${payloadName} glued to ${suffixName}`,
        `${payload}${suffix}`,
        "deny",
      ]),
    ),
    ws,
  );
});

describe("a write glued to its word reaches the protected path", () => {
  defineRows(
    HARNESSES,
    [
      ["a redirect", `echo x>${kit}`],
      ["an append", `echo x>>${kit}`],
      ["a clobber redirect", `echo x>|${kit}`],
      ["a combined redirect", `echo x&>${kit}`],
      ["a combined append", `echo x&>>${kit}`],
      ["a redirect with a copy", `echo x>&${kit}`],
      ["a read-write open", `echo x<>${kit}`],
      ["a digit inside the word", `echo x1>${kit}`],
      ["a read-write open after a word", `echo x3<>${kit}`],
      ["a double-quoted word", `echo "x">${kit}`],
      ["a single-quoted word", `echo 'x'>${kit}`],
      ["a second redirect after it", `echo x>${kit}>/dev/null`],
      ["a second redirect before it", `echo x>/dev/null>${kit}`],
      ["a descriptor copy after it", `echo x>${kit} 2>&1`],
      ["a separator after it", `echo x>${kit};ls`],
      ["an assignment before it", `a=b>${kit}`],
      ["a variable descriptor after a word", `echo x{fd}>${kit}`],
      ["a variable descriptor", `echo {fd}>${kit}`],
      ["a here-document after a word", `cat <<EOF >${kit}\nx\nEOF`],
      ["a protected folder", `echo x>${ws}/.claude/settings.json`],
      ["a shell string", `bash -c 'echo x>${kit}'`],
      ["a wrapper", `sudo -n tee x>${kit}`],
    ].map(([name, command]) => [name, command, "deny"]),
    ws,
  );
});

describe("a redirect glued to a word inside cmd /c splits the word", () => {
  defineRows(
    HARNESSES,
    [
      ["a write to a kit file", `cmd /c "echo x>${kit}"`],
      ["an append to a kit file", `cmd /c "echo x>>${kit}"`],
      ["a digit inside the word", `cmd /c "echo x2>${kit}"`],
      ["a quoted word", `cmd /c "echo \\"x\\">${kit}"`],
      ["a second redirect before it", `cmd /c "echo x>nul>${kit}"`],
      ["a handle redirect before it", `cmd /c "echo x 2>nul>${kit}"`],
      ["a type of nothing", `cmd /c "type nul>${kit}"`],
      ["a part after a harmless one", `cmd /c "dir & echo a>${kit}"`],
      ["a delete before the redirect", `cmd /c "del ${kit}>nul"`],
      ["a delete with a quiet flag", `cmd /c "del /q ${kit}>NUL"`],
      ["a copy onto a kit file", `cmd /c "copy x ${kit}>nul"`],
      ["a home removal", `cmd /c "rd /s /q ${home}>nul"`],
      ["a home removal with an append", `cmd /c "rd /s /q ${home}>>x"`],
      [
        "a home removal with a handle copy",
        `cmd /c "rd /s /q ${home}>nul 2>&1"`,
      ],
      ["a home removal with rmdir", `cmd /c "rmdir /s /q ${home}>NUL"`],
      ["a home removal without quotes", `cmd /c rd /s /q ${home}>nul`],
      ["cmd.exe", `cmd.exe /c "rd /s /q ${home}>nul"`],
      ["cmd /k", `cmd /k "rd /s /q ${home}>nul"`],
      ["a nested cmd", `cmd /c "cmd /c rd /s /q ${home}>nul"`],
    ].map(([name, command]) => [name, command, "deny"]),
    ws,
  );
});

describe("everyday redirects keep their verdict", () => {
  defineRows(
    HARNESSES,
    [
      ["a descriptor copy", "ls 2>&1", "pass"],
      ["a redirect then a copy", "ls >/dev/null 2>&1", "pass"],
      ["a combined redirect", "ls &>/dev/null", "pass"],
      [
        "a combined append to a project file",
        `ls &>>${ws}/alpha/out.txt`,
        "pass",
      ],
      ["a glued redirect to null", "ls>/dev/null", "pass"],
      ["a handle redirect to null", "ls 2>/dev/null", "pass"],
      [
        "a glued write to a project file",
        `echo hi>${ws}/alpha/out.txt`,
        "pass",
      ],
      ["a glued write to the folder", "echo hi>out.txt", "pass"],
      ["a glued append", "echo hi>>out.txt", "pass"],
      ["a variable descriptor", "echo {fd}>x", "pass"],
      ["a variable descriptor on exec", "exec {fd}>/dev/null", "pass"],
      ["a descriptor copy on exec", "exec 3>&1", "pass"],
      ["a descriptor open on exec", `exec 3>${ws}/alpha/fd.txt`, "pass"],
      ["an assignment then a redirect", "a=b>c", "pass"],
      ["an assignment then a project redirect", `a=b>${ws}/alpha/c`, "pass"],
      ["a quoted angle", 'echo "a>b"', "pass"],
      ["a single-quoted angle", "echo 'a>b'", "pass"],
      ["an escaped angle", "echo a\\>b", "pass"],
      ["an arithmetic comparison", "echo $((2>1))", "pass"],
      ["a spaced arithmetic comparison", "echo $(( 2>1 ))", "pass"],
      ["a quoted url", "curl -s 'http://x.test/?a>b'", "pass"],
      ["a quoted pattern", 'grep -E "a>b" f', "pass"],
      ["a format flag with a redirect", "git log --format=%h>log.txt", "pass"],
      ["a here-document with an angle", "cat <<EOF\nx>y\nEOF", "pass"],
      [
        "a here-document after a glued word",
        `cat>${ws}/alpha/a.txt<<EOF\nx\nEOF`,
        "pass",
      ],
      [
        "a here-document before a glued redirect",
        `cat<<EOF>${ws}/alpha/a.txt\nx\nEOF`,
        "pass",
      ],
      ["a process substitution", "diff <(ls) <(ls)", "pass"],
      ["an output process substitution", "tee >(cat) </dev/null", "pass"],
      ["a glued input redirect", "cat<f", "pass"],
      ["a glued here-string", "cat<<<hi", "pass"],
      ["a pipe to a copy of both streams", "ls |& cat", "pass"],
      ["a glued pipe of both streams", "echo x|&cat", "pass"],
      [
        "a project removal glued to a redirect",
        "rm -rf build>/dev/null",
        "pass",
      ],
      [
        "a digit before the angle is part of the word",
        "rm -rf ~2>/dev/null",
        "pass",
      ],
      [
        "a branch name ending in a digit",
        "git push -f origin main2>/dev/null",
        "pass",
      ],
      ["a test run with both redirects", "pnpm test>/dev/null 2>&1", "pass"],
      ["a test run with a copy then a file", "pnpm test 2>&1>log.txt", "pass"],
      ["cmd to null", 'cmd /c "dir>nul"', "pass"],
      ["cmd with a handle", 'cmd /c "dir 2>nul"', "pass"],
      ["cmd with an append", 'cmd /c "echo a>>b.txt"', "pass"],
      ["cmd with a write", 'cmd /c "echo a>b.txt"', "pass"],
      ["cmd with a handle copy", 'cmd /c "echo a 2>&1"', "pass"],
      ["cmd with a project write", `cmd /c "echo a>${ws}/alpha/b.txt"`, "pass"],
      ["cmd with a quoted angle", 'cmd /c "echo \\"a>b\\""', "pass"],
      ["cmd with a copy", 'cmd /c "copy a b>nul"', "pass"],
    ],
    ws,
  );
});

const SHELL_TOKENS = [
  [
    "a redirect after a tilde",
    "rm -rf ~>/dev/null",
    ["rm", "-rf", "~", ">/dev/null"],
  ],
  ["a redirect after a word", "echo x>kit.json", ["echo", "x", ">kit.json"]],
  ["an append", "echo x>>kit.json", ["echo", "x", ">>kit.json"]],
  ["a combined redirect", "echo x&>kit.json", ["echo", "x", "&>kit.json"]],
  ["a combined append", "echo x&>>kit.json", ["echo", "x", "&>>kit.json"]],
  ["a clobber redirect", "echo x>|f", ["echo", "x", ">|f"]],
  ["a copy", "echo x>&2", ["echo", "x", ">&2"]],
  ["an input redirect", "cat x<f", ["cat", "x", "<f"]],
  ["a here-document", "cat<<EOF", ["cat", "<<EOF"]],
  ["a here-string", "cat<<<hi", ["cat", "<<<hi"]],
  ["a read-write open", "cat x<>f", ["cat", "x", "<>f"]],
  ["a quoted word", 'echo "x">f', ["echo", "x", ">f"]],
  ["a second redirect", "echo x>a>b", ["echo", "x", ">a", ">b"]],
  ["a digit inside a word", "echo x1>f", ["echo", "x1", ">f"]],
  ["an assignment", "a=b>c", ["a=b", ">c"]],
  ["a handle", "ls 2>&1", ["ls", "2>&1"]],
  ["a handle then a file", "ls 2>f", ["ls", "2>f"]],
  ["a redirect then a handle", "ls >f 2>&1", ["ls", ">f", "2>&1"]],
  ["a variable descriptor", "echo {fd}>f", ["echo", "{fd}>f"]],
  ["a leading redirect", ">f echo x", [">f", "echo", "x"]],
  ["a quoted angle", "echo 'a>b'", ["echo", "a>b"]],
  ["a double-quoted angle", 'echo "a>b"', ["echo", "a>b"]],
  ["an escaped angle", "echo a\\>b", ["echo", "a>b"]],
  ["an output process substitution", "echo x>(cat)", ["echo", "x>(cat"]],
  ["an input process substitution", "echo x<(cat)", ["echo", "x<(cat"]],
];

const CMD_TOKENS = [
  ["a redirect after a word", "echo x>kit.json", ["echo", "x", ">kit.json"]],
  ["an append", "echo x>>kit.json", ["echo", "x", ">>kit.json"]],
  ["a handle", "dir 2>nul", ["dir", "2>nul"]],
  ["a quoted word", 'echo "x">f', ["echo", "x", ">f"]],
  ["a second redirect", "echo a>b>c", ["echo", "a", ">b", ">c"]],
  ["a quoted angle", 'echo "a>b"', ["echo", "a>b"]],
  ["a redirect with spaces", "echo a > b", ["echo", "a", ">", "b"]],
];

describe("the shell tokenizer splits a word at a glued redirect", () => {
  for (const [name, text, expected] of SHELL_TOKENS) {
    test(name, () => {
      assert.deepEqual(tokenize(text, "linux"), expected);
    });
  }
});

describe("the cmd tokenizer splits a word at a glued redirect", () => {
  for (const [name, text, expected] of CMD_TOKENS) {
    test(name, () => {
      assert.deepEqual(cmdTokens(text), expected);
    });
  }
});
