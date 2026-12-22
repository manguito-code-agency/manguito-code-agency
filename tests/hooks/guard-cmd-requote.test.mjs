import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import { cmdScripts } from "../../payload/core/lib/hooks/guard-cmd.mjs";
import { quoteSingle } from "../../payload/core/lib/guard-check/generate.mjs";
import { guardDriver, makeHookWorld } from "../helpers/hooks-fixture.mjs";
import { defineRows, harnessesFor } from "../helpers/guard-tables.mjs";

const world = makeHookWorld();
after(() => world.cleanup());
const ws = world.workspace;
const kit = `${ws}/.agents/kit.json`;

const HARNESSES = harnessesFor(guardDriver(world));

const LAUNCHERS = [
  "cmd /c",
  "cmd.exe /c",
  "cmd //c",
  "cmd /d /s /c",
  "cmd /q/c",
  "CMD.EXE /C",
  "C:/Windows/System32/cmd.exe /c",
];

const INNERS = [
  ["a quoted word before a home delete", 'rm -rf "a b" ~'],
  ["two quoted words before a home delete", 'rm -rf "a b" "c d" ~'],
  ["a quoted word before a force push", 'git push -f "a b" main'],
  [
    "a quoted word before a remote and a force push",
    'git push -f "x y" origin main',
  ],
  ["a quoted word before a quoted home", 'rm -rf "a b" "$HOME"'],
  ["a quoted word after the end of options", 'rm -rf -- "a b" ~/'],
  ["a quoted word before a kit touch", `touch "a b" ${kit}`],
  ["a quoted word glued to a parent path", 'rm -rf "a b"/.. ~'],
  ["a separator after a quoted word", 'echo "a b" ; rm -rf ~'],
  ["an escaped quote before a delete", 'echo \\"a b\\"; rm -rf ~'],
  ["a trailing backslash in a quoted word", 'echo "a\\\\" ; rm -rf ~'],
];

const requoted = (launcher, shell, inner) =>
  `${launcher} ${shell} ${quoteSingle(inner)}`;

describe("cmd /c hands bash the quotes MSVCRT escapes", () => {
  defineRows(
    HARNESSES,
    LAUNCHERS.flatMap((launcher) =>
      INNERS.map(([name, inner]) => [
        `${launcher} bash -c around ${name}`,
        requoted(launcher, "bash -c", inner),
        "deny",
      ]),
    ),
    ws,
  );
});

describe("cmd /c around other shells hands over the same quotes", () => {
  defineRows(
    HARNESSES,
    ["sh -c", "bash.exe -c", "bash -lc", "dash -c"].flatMap((shell) =>
      INNERS.map(([name, inner]) => [
        `${shell} around ${name}`,
        requoted("cmd /c", shell, inner),
        "deny",
      ]),
    ),
    ws,
  );
});

describe("the requoted cmd form keeps its place inside other wrappers", () => {
  const inner = requoted("cmd /c", "bash -c", 'rm -rf "a b" ~');
  defineRows(
    HARNESSES,
    [
      ["after a harmless command", `echo hi; ${inner}`, "deny"],
      [
        "after a harmless cmd part",
        `cmd /c "dir & bash -c 'rm -rf \\"a b\\" ~'"`,
        "deny",
      ],
      ["behind a cmd string", `cmd /c "bash -c 'rm -rf \\"a b\\" ~'"`, "deny"],
      ["under env", `env ${inner}`, "deny"],
    ],
    ws,
  );
});

describe("everyday cmd commands keep their verdict", () => {
  defineRows(
    HARNESSES,
    [
      ["a bare dir", "cmd /c dir", "pass"],
      ["a redirect to nul", 'cmd /c "dir>nul"', "pass"],
      ["an npm run", "cmd /c npm test", "pass"],
      ["an append redirect", 'cmd /c "echo a>>b.txt"', "pass"],
      ["a quoted path with spaces", 'cmd /c dir "C:\\Program Files"', "pass"],
      [
        "a quoted path ending in a backslash",
        'cmd /c dir "C:\\Program Files\\"',
        "pass",
      ],
      ["a quoted file name", 'cmd /c type "a b.txt"', "pass"],
      ["two quoted files", 'cmd /c copy "a b.txt" "c d.txt"', "pass"],
      ["a quoted delete of a file", 'cmd /c del "a b.txt"', "pass"],
      ["quotes inside a cmd string", 'cmd /c "type \\"a b.txt\\""', "pass"],
      [
        "a quoted folder change",
        'cmd /c "cd /d \\"C:\\Program Files\\" && dir"',
        "pass",
      ],
      ["a quoted bash listing", "cmd /c bash -c 'ls \"a b\"'", "pass"],
      ["a quoted bash echo", "cmd /c bash -c 'echo \"a b\"'", "pass"],
      [
        "a quoted bash redirect",
        "cmd /c bash -c 'echo \"a b\" > out.txt'",
        "pass",
      ],
      ["a quoted bash git read", "cmd /c bash -c 'git status \"a b\"'", "pass"],
      [
        "a quoted bash delete inside the folder",
        "cmd /c bash -c 'rm \"a b\"'",
        "pass",
      ],
      ["a quoted bash string alone", 'cmd /c bash -c "echo \\"a b\\""', "pass"],
      ["a variable path", 'cmd /c "rd /s /q %TEMP%/x"', "ask"],
      ["an if block", 'cmd /c "if exist x del x"', "ask"],
    ],
    ws,
  );
});

describe("the MSVCRT rebuild of a cmd script", () => {
  const rebuilds = [
    [
      "a quoted pair",
      ["/c", "bash", "-c", 'rm -rf "a b" ~'],
      'bash -c "rm -rf \\"a b\\" ~"',
    ],
    ["a plain word", ["/c", "dir", "x"], "dir x"],
    [
      "a path ending in a backslash",
      ["/c", "dir", "C:\\a b\\"],
      'dir "C:\\a b\\\\"',
    ],
    ["backslashes before a quote", ["/c", "x", 'a\\\\"b'], 'x "a\\\\\\\\\\"b"'],
    ["a backslash before a plain letter", ["/c", "x", "a \\b"], 'x "a \\b"'],
    ["an empty word", ["/c", "x", ""], 'x ""'],
    ["a lone quote", ["/c", "x", '"'], 'x "\\""'],
  ];
  for (const [name, args, expected] of rebuilds) {
    test(name, () => {
      const scripts = [...cmdScripts(args)];
      assert.ok(scripts.includes(expected), JSON.stringify(scripts));
    });
  }
});
