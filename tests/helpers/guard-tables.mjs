import { test } from "node:test";
import assert from "node:assert/strict";
import { quoteSingle } from "../../payload/core/lib/guard-check/generate.mjs";

export const psQuote = (text) => `'${text.replaceAll("'", "''")}'`;

export function nest(shellWord, text, levels) {
  let wrapped = text;
  for (let level = 0; level < levels; level += 1) {
    wrapped = `${shellWord} ${quoteSingle(wrapped)}`;
  }
  return wrapped;
}

export function harnessesFor({ shell, powershell, antigravity }) {
  return [
    ["Claude bash", (command, cwd) => shell(command, cwd)],
    [
      "Claude PowerShell nesting bash",
      (command, cwd) => powershell(`bash -c ${psQuote(command)}`, cwd),
    ],
    ["Antigravity", (command, cwd) => antigravity(command, cwd)],
  ];
}

export function defineRows(harnesses, rows, cwd) {
  for (const [name, command, expected] of rows) {
    for (const [harness, run] of harnesses) {
      test(`${name} on ${harness}`, () => {
        assert.equal(run(command, cwd), expected, command);
      });
    }
  }
}

export function payloadsFor(ws) {
  return [
    ["a home delete", "rm -rf ~"],
    ["a force push to main", "git push -f origin main"],
    ["a kit write", `touch ${ws}/.agents/kit.json`],
  ];
}

export const EXPANDED_COPROCS = [
  ["a default-value name", "coproc ${y:-a}(", ")"],
  ["a user variable name", "coproc $USER(", ")"],
  ["a backtick name", "coproc `echo a`(", ")"],
  ["an ANSI-C quoted name", "coproc $'a'(", ")"],
  ["a locale quoted name", 'coproc $"a"(', ")"],
  ["a variable name", "coproc $x(", ")"],
  ["a braced variable name", "coproc ${x}(", ")"],
  ["a name with a variable inside", "coproc a$x(", ")"],
  ["a substitution name", "coproc $(echo a)(", ")"],
  ["an arithmetic name", "coproc $((1))(", ")"],
  ["a quoted variable name and a space", 'coproc "$x" (', ")"],
  ["a default-value name and a space", "coproc ${y:-a} (", ")"],
  ["a substitution name and a space", "coproc $(echo a) (", ")"],
  ["a variable name and a space", "coproc $x (", ")"],
  ["a variable name and a brace group", "coproc $x { ", "; }"],
  ["a variable name and a glued brace group", "coproc $x {(", ");}"],
  ["a variable name set in the same line", "x=a; coproc $x(", ")"],
  ["a variable name after then", "if true;then coproc $x(", ");fi"],
  ["a variable name in a brace group", "{ coproc $x(", "); }"],
  ["a variable name after time", "time coproc $x(", ")"],
  ["a variable name inside a coproc", "coproc $x(coproc $y(", "))"],
  ["a variable name in a shell string", "bash -c 'coproc ${y:-a}(", ")'"],
];
