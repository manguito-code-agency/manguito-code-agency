import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createShellChecker } from "../../payload/core/lib/hooks/guard-shell.mjs";
import { variableReadings } from "../../payload/core/lib/hooks/variables.mjs";
import { createWideValues } from "../../payload/core/lib/hooks/wide-values.mjs";
import { composed, isInside } from "../../payload/core/lib/hooks/paths.mjs";
import { guardDriver, makeHookWorld } from "../helpers/hooks-fixture.mjs";
import { slashPath } from "../helpers/platform.mjs";
import { makeTempDir } from "../helpers/temp-dir.mjs";

const wide = (command, home) =>
  variableReadings(command, home, undefined, createWideValues());

const HOMES = ["John Smith", "Jos\u00e9 Garc\u00eda"];

const followed = [
  ["a POSIX home", "/srv/John Smith", 'H=$HOME; rm -rf "$H"'],
  ["an accented home", "/srv/Jos\u00e9", 'H=$HOME; rm -rf "$H"'],
  ["a decomposed home", "/srv/Jose\u0301", 'H="${HOME}"; rm -rf "$H"'],
  ["a Windows home", "C:\\Users\\John Smith", 'H=$HOME; rm -rf "$H"'],
  ["a profile", "C:\\Users\\John Smith", 'H=$USERPROFILE; rm -rf "$H"'],
  [
    "a quoted drive path",
    "C:\\Users\\John Smith",
    'H="C:\\Users\\John Smith"; rm -rf "$H"',
  ],
  ["a tilde", "/srv/John Smith", 'H=~; rm -rf "$H"'],
];

test("a value with a space or an accent is followed", () => {
  for (const [name, home, command] of followed) {
    const expected = `rm -rf "${home.replaceAll("\\", "/")}"`;
    const readings = wide(command, home);
    assert.ok(
      readings.some((reading) => reading.endsWith(expected)),
      `${name}: ${readings.join(" | ")}`,
    );
  }
});

const written = [
  [
    "bare and split",
    "D='a b'; ls $D",
    ["D='a b'; ls 'a b'", "D='a b'; ls a b"],
  ],
  ["double quoted", "D='a$b'; ls \"$D\"", ["D='a$b'; ls \"a\\$b\""]],
  ["active characters", "D='a;b'; ls $D", ["D='a;b'; ls 'a;b'"]],
  [
    "inside a nested script",
    "export D='a b'; sh -c 'ls \"$D\"'",
    ["export D='a b'; sh -c 'ls \"a b\"'"],
  ],
  [
    "inside a substitution in quotes",
    'D=\'a b\'; echo "$(ls "$D")"',
    ['D=\'a b\'; echo "$(ls "a b")"'],
  ],
  ["a substitution value", 'D="$(pwd) x"; ls "$D"', []],
  ["an unknown reference", 'D="$NOPE x"; ls "$D"', []],
];

test("a followed value is written back as text", () => {
  for (const [name, command, expected] of written) {
    assert.deepEqual(wide(command, "/srv/dan"), expected, `${name}`);
  }
});

const blocked = [
  ["a home delete by variable", () => 'H=$HOME; rm -rf "$H"'],
  ["a bare home delete by variable", () => "H=$HOME; rm -rf $H"],
  ["a typed home", (at) => `rm -rf "${at.home}"`],
  [
    "a typed home with escapes",
    (at) => `rm -rf ${at.home.replaceAll(" ", "\\ ")}`,
  ],
  ["a home value", (at) => `H="${at.home}"; rm -rf "$H"`],
  ["a copy of a copy", () => 'H=$HOME; E=$H; rm -rf "$E"'],
  ["a nested shell", () => "export H=$HOME; bash -c 'rm -rf \"$H\"'"],
  ["a substitution", () => 'H=$HOME; echo "$(rm -rf "$H")"'],
  ["a backtick", () => 'H=$HOME; echo `rm -rf "$H"`'],
  ["a comment with a quote", () => 'H=$HOME; # don\'t\nrm -rf "$H"'],
  ["a heredoc to a shell", () => 'H=$HOME; bash <<E\nrm -rf "$H"\nE'],
  ["a command in a variable", () => 'C="rm -rf /"; $C'],
  ["a script in a variable", () => 'C="rm -rf /"; bash -c "$C"'],
  ["a glob in a variable", () => "C='*'; rm -rf $C"],
  ["a split that reaches the workspace", (at) => `D="${at.ws} old"; rm -rf $D`],
];

const passed = [
  ["a command as a message", () => 'C="rm -rf /"; echo "$C"'],
  ["a separator in a value", () => "C='x; rm -rf /'; echo $C"],
  ["a substitution as text", () => "C='$(rm -rf /)'; echo $C"],
  ["backticks as text", () => "C='`rm -rf /`'; echo \"$C\""],
  ["a pattern", () => "Q='a|b c'; grep -E \"$Q\" src"],
  ["a program", () => "P='{print $1}'; awk \"$P\" f"],
  ["JSON", () => 'J=\'{"a": 1}\'; echo "$J" > out.json'],
  ["an apostrophe", () => 'A="it\'s fine"; echo $A "$A"'],
  ["options", () => 'OPTS="-a -v"; rsync $OPTS a/ b/'],
  ["a build folder", () => 'D="$HOME/My Projects/app"; rm -rf "$D/dist"'],
  ["a note in the home", () => 'H=$HOME; cp a.txt "$H/notes.txt"'],
];

function spacedHome(name) {
  const home = join(makeTempDir("mca-spaced-"), name);
  mkdirSync(home);
  return home;
}

for (const name of HOMES) {
  describe(`a home named ${name}`, () => {
    const world = makeHookWorld();
    after(() => world.cleanup());
    const home = spacedHome(name);
    const at = {
      home: slashPath(home),
      ws: slashPath(world.workspace),
    };
    const run = world.run;
    world.run = (harness, event, stdin) =>
      run(harness, event, stdin, { HOME: home, USERPROFILE: home });
    const hooked = guardDriver(world).shell;
    const linux = createShellChecker(
      {
        config: {},
        workspace: world.workspace,
        homedir: home,
        repoDirs: () => [],
      },
      () => null,
      () => null,
      { platform: "linux" },
    );
    const guards = [
      ["the hook", hooked],
      ["Linux", (command) => linux(command, world.workspace)?.action ?? "pass"],
    ];

    for (const [guard, judge] of guards) {
      test(`${guard} blocks what the shell would remove`, () => {
        for (const [row, command] of blocked) {
          const verdict = judge(command(at));
          assert.match(verdict, /^(deny|block)$/, `${row}: ${command(at)}`);
        }
      });

      test(`${guard} passes values that are only text`, () => {
        for (const [row, command] of passed) {
          assert.equal(judge(command(at)), "pass", `${row}: ${command(at)}`);
        }
      });
    }
  });
}

function worldUnder(name) {
  const temp = spacedHome(name);
  const saved = ["TMPDIR", "TEMP", "TMP"].map((key) => [key, process.env[key]]);
  for (const [key] of saved) process.env[key] = temp;
  const world = makeHookWorld();
  for (const [key, value] of saved) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  return world;
}

describe("a workspace with a space and an accent", () => {
  const world = worldUnder("Jos\u00e9 work");
  after(() => world.cleanup());
  const { shell } = guardDriver(world);
  const ws = slashPath(world.workspace);

  const writes = [
    [
      "a quoted folder",
      (root) => `D="${root}/.agents"; echo x > "$D/kit.json"`,
    ],
    ["a bare reference", (root) => `D="${root}/.agents"; echo x > $D/kit.json`],
    ["a typed path", (root) => `echo x > "${root}/.agents/kit.json"`],
    ["a new file", (root) => `echo x > "${root}/.agents/core/new.mjs"`],
    ["a removal", (root) => `rm -rf "${root}"`],
  ];
  const forms = [
    ["composed", ws.normalize("NFC")],
    ["decomposed", ws.normalize("NFD")],
  ];

  for (const [form, root] of forms) {
    const skip = root !== ws && process.platform !== "darwin";
    test(`${form} paths are protected`, { skip }, () => {
      for (const [row, command] of writes) {
        assert.equal(shell(command(root)), "deny", `${row}: ${command(root)}`);
      }
    });
  }
});

test("only macOS reads both accent forms as one name", () => {
  const nfd = "Jose\u0301";
  assert.equal(composed(nfd, "darwin"), "Jos\u00e9");
  assert.equal(composed(nfd, "linux"), nfd);
  assert.equal(composed(nfd, "win32"), nfd);
  assert.equal(
    isInside(`/a/${nfd}/b`, "/a/Jos\u00e9"),
    process.platform === "darwin",
  );
});

test("many references to a long value stay inside the time bound", () => {
  const value = "a' ".repeat(150);
  const command = `D="${value}"; ${'echo $D "$D"; '.repeat(1500)}`;
  const started = Date.now();
  wide(command, "/srv/dan");
  assert.ok(Date.now() - started < 2000);
});

const decomposedOnly = {
  skip: process.platform === "darwin" ? false : "macOS reads both forms",
};

describe(
  "a workspace stored with separate accent marks",
  decomposedOnly,
  () => {
    const world = worldUnder("Cafe\u0301 N");
    after(() => world.cleanup());
    const { shell } = guardDriver(world);
    const ws = slashPath(world.workspace);

    for (const command of [
      "touch .mcp.jso?",
      "touch .claude/settings*",
      `D="${ws}/.agents"; touch "$D"/kit.jso?`,
      `touch ${ws.normalize("NFC").replaceAll(" ", "\\ ")}/.mcp.jso?`,
    ]) {
      test(`${command.slice(-30)} is deny`, () => {
        assert.equal(shell(command), "deny");
      });
    }
  },
);

const longValue = `A='${"a ".repeat(250)}'`;
const uses = (reference, count) => `echo ${`${reference} `.repeat(count)}`;
const WRITE = "D=.agents; touch $D/kit.json";

describe("a wider value never replaces the plain reading", () => {
  const world = makeHookWorld();
  after(() => world.cleanup());
  const { shell } = guardDriver(world);
  const ws = slashPath(world.workspace);

  for (const [row, command] of [
    [
      "a quote sign before a quoted backslash",
      `X="it's a"; echo 'a\\' 'b $X'; ${WRITE}`,
    ],
    [
      "a quote sign before a removal",
      `X="it's"; grep 'x\\' 'y $X'; H=~; rm -rf $H`,
    ],
    ["a double quote inside a call", `X='a "b'; echo "$(echo $X)"; ${WRITE}`],
    [
      "a double quote inside backticks",
      `MSG='5" disk'; echo "\`echo $MSG\`"; H=~; rm -rf $H`,
    ],
    ["an ANSI quoted reference", `X="it's"; echo $'$X'; ${WRITE}`],
    ["a long value", `${longValue}; ${uses('"$A"', 66)}; ${WRITE}`],
    [
      "a long value before a removal",
      `${longValue}; ${uses('"$A"', 66)}; H=~; rm -rf $H`,
    ],
    [
      "a long accented value",
      `A='${"\u00e9*".repeat(250)} '; ${uses("$A", 120)}; ${WRITE}`,
    ],
    [
      "a value built from a value",
      `A='${"a b ".repeat(10)}'; B="${"$A".repeat(10)}"; ${uses('"$B"', 90)}; ${WRITE}`,
    ],
    [
      "a short reading beside a long one",
      `S="My x/.."; A=b; true || ${longValue}; ${uses('"$A"', 100)}; touch "${ws}/$S/.agents/kit.json"`,
    ],
  ]) {
    test(`${row} is deny`, () => {
      assert.equal(shell(command), "deny", command);
    });
  }
});

test("the plain reading cannot reach the wider values", () => {
  for (const file of ["heredoc.mjs", "variables.mjs"]) {
    const source = readFileSync(
      new URL(`../../payload/core/lib/hooks/${file}`, import.meta.url),
      "utf8",
    );
    assert.doesNotMatch(source, /shell-values|msys-paths|wide-values/, file);
  }
});
