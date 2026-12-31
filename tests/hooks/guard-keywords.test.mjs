import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import { quoteSingle } from "../../payload/core/lib/guard-check/generate.mjs";
import {
  CLOSING_WORDS,
  OPENING_WORDS,
  readKeyword,
  stripReadings,
} from "../../payload/core/lib/hooks/shell.mjs";
import { planStructure } from "../../payload/core/lib/hooks/keywords.mjs";
import { guardDriver, makeHookWorld } from "../helpers/hooks-fixture.mjs";
import { EXPANDED_COPROCS, harnessesFor } from "../helpers/guard-tables.mjs";
import { assertLinear } from "../helpers/linear-time.mjs";
import { spawnedCases } from "../helpers/spawned-guard.mjs";

const world = makeHookWorld();
after(() => world.cleanup());
const ws = world.workspace;
const driver = guardDriver(world);
const { shell } = driver;
const HARNESSES = harnessesFor(driver);
const CLI = ".agents/core/bin/mca.mjs";

const PAYLOADS = [
  ["a home delete", "rm -rf ~", "deny"],
  ["a force push to main", "git push -f origin main", "deny"],
  ["a kit write", `touch ${ws}/.agents/kit.json`, "deny"],
  ["a child repo kit CLI", `node ${ws}/alpha/${CLI} doctor`, "ask"],
];

const around = (open, close) => (payload) => `${open}${payload}${close}`;

const FORMS = [
  ["a brace group", around("{ ", "; }")],
  ["nested brace groups", around("{ { ", "; }; }")],
  ["a negation", around("! ", "")],
  ["a negated time", around("! time ", "")],
  ["if then", around("if true; then ", "; fi")],
  ["elif", around("if false; then true; elif true; then ", "; fi")],
  ["else", around("if false; then true; else ", "; fi")],
  ["an if condition", around("if ", "; then true; fi")],
  [
    "an elif condition",
    around("if false; then true; elif ", "; then true; fi"),
  ],
  ["while", around("while true; do ", "; break; done")],
  ["a while condition", around("while ", "; do break; done")],
  ["until", around("until false; do ", "; break; done")],
  ["an until condition", around("until ", "; do break; done")],
  ["for", around("for x in a; do ", "; done")],
  ["an arithmetic for", around("for ((i=0;i<1;i++)); do ", "; done")],
  ["select", around("select x in a; do ", "; break; done")],
  ["case", around("case x in x) ", ";; esac")],
  ["a case with two patterns", around("case x in a|x) ", ";; esac")],
  ["a case with a parenthesised pattern", around("case x in (x) ", ";; esac")],
  ["a case clause glued to its pattern", around("case x in x)", ";; esac")],
  ["a later case clause", around("case x in a) true;; x) ", ";; esac")],
  ["a case word on its own line", around("case x in\nx) ", ";;\nesac")],
  ["lines", around("if true\nthen\n", "\nfi")],
  ["a brace group inside if", around("if true; then { ", "; }; fi")],
  [
    "a loop inside a loop",
    around("for x in a; do while true; do ", "; break; done; done"),
  ],
  ["coproc", around("coproc ", "")],
  ["a named coproc", around("coproc NAME { ", "; }")],
  ["an unspaced then", around("if true;then(", ");fi")],
  ["a then glued to a subshell", around("if true; then(", "); fi")],
  ["a glued negation", around("!(", ")")],
  ["a glued negation after and", around("true&&!(", ")")],
  ["a glued time", around("time(", ")")],
  ["a glued brace", around("{(", ");}")],
  ["a glued if", around("if(", ");then :;fi")],
  ["a glued while", around("while(", "; false);do :;done")],
  ["a glued until", around("until(", ");do :;done")],
  ["a glued do", around("for x in a;do(", ");done")],
  ["a glued else", around("if false;then :;else(", ");fi")],
  ["a glued elif", around("if false;then :;elif(", ");then :;fi")],
  ["a glued coproc", around("coproc(", ")")],
  ["a named coproc glued to a subshell", around("coproc foo(", ")")],
  ["a named coproc and a spaced subshell", around("coproc foo (", ")")],
  [
    "a named glued coproc after then",
    around("if true;then coproc foo(", ");fi"),
  ],
  [
    "a named glued coproc in a shell string",
    (payload) => `bash -c ${quoteSingle(`coproc foo(${payload})`)}`,
  ],
  ...EXPANDED_COPROCS.map(([name, open, close]) => [
    `a coproc with ${name}`,
    around(open, close),
  ]),
  ["time with a flag glued to a subshell", around("time -p(", ")")],
  ["time with a flag and a spaced subshell", around("time -p (", ")")],
  ["time with a glued double dash", around("time --(", ")")],
  ["time with a flag and a glued double dash", around("time -p --(", ")")],
  ["a function with a glued subshell body", around("f(){(", ");};f")],
  ["a negation then a glued subshell", around("if true; then !(", "); fi")],
  ["a line break before the subshell", around("if true; then\\\n(", "); fi")],
  [
    "a glued then in a shell string",
    (payload) => `bash -c ${quoteSingle(`if true;then(${payload});fi`)}`,
  ],
  [
    "a glued negation in a nested shell string",
    (payload) =>
      `sh -c ${quoteSingle(`bash -c ${quoteSingle(`!(${payload})`)}`)}`,
  ],
  ["a function", around("f(){ ", "; }; f")],
  ["a function with a keyword", around("function f { ", "; }; f")],
  [
    "a function with a keyword and parentheses",
    around("function f() { ", "; }; f"),
  ],
  ["a function with spaced parentheses", around("f () { ", "; }; f")],
  ["a subshell function", around("f() ( ", " ); f")],
  ["a function that is never called", around("f(){ ", "; }")],
  ["a function calling a function", around("g(){ ", "; }; f(){ g; }; f")],
  ["a function inside if", around("if true; then f(){ ", "; }; fi; f")],
  ["eval", around("eval ", "")],
  ["a quoted eval", (payload) => `eval ${quoteSingle(payload)}`],
  ["a double quoted eval", (payload) => `eval "${payload}"`],
  ["builtin", around("builtin ", "")],
  ["builtin eval", (payload) => `builtin eval ${quoteSingle(payload)}`],
  ["command builtin", around("command builtin ", "")],
  ["a brace after an if condition", around("if true { ", " }")],
  ["a brace after a for header", around("for x in a { ", " }")],
  ["a closing brace line", around("{\n", "\n}")],
  ["a shell string", (payload) => `bash -c ${quoteSingle(`{ ${payload}; }`)}`],
  [
    "a shell string with if",
    (payload) => `sh -c ${quoteSingle(`if true; then ${payload}; fi`)}`,
  ],
];

const PAYLOAD_WRAPS = [
  ["", (payload) => payload],
  [" in a subshell", (payload) => `(${payload})`],
  [" in a spaced subshell", (payload) => `( ${payload} )`],
  [" in nested subshells", (payload) => `( (${payload}) )`],
  [" in a subshell with a redirect", (payload) => `(${payload}) > /dev/null`],
];

describe("every keyword form around every payload", () => {
  for (const [shape, build] of FORMS) {
    for (const [payloadName, payload, expected] of PAYLOADS) {
      for (const [wrapName, wrap] of PAYLOAD_WRAPS) {
        for (const [harness, run] of HARNESSES) {
          test(`${shape} around ${payloadName}${wrapName} on ${harness}`, () => {
            assert.equal(run(build(wrap(payload))), expected);
          });
        }
      }
    }
  }
});

describe("a kit write behind a keyword redirect", () => {
  const kit = `${ws}/.agents/kit.json`;
  const ROWS = [
    ["a brace group", `{ echo x > ${kit}; }`],
    ["a redirect after the closing brace", `{ true; } > ${kit}`],
    ["a redirect after fi", `if true; then true; fi > ${kit}`],
    ["a redirect after done", `for x in a; do true; done > ${kit}`],
    ["a redirect after esac", `case x in x) true;; esac > ${kit}`],
    ["a redirect after a function body", `f(){ true; } > ${kit}; f`],
    ["a redirect inside a loop", `while true; do echo x > ${kit}; break; done`],
  ];
  for (const [name, command] of ROWS) {
    for (const [harness, run] of HARNESSES) {
      test(`${name} on ${harness}`, () => {
        assert.equal(run(command), "deny");
      });
    }
  }
});

describe("shapes the guard cannot follow ask", () => {
  const ROWS = [
    ["a case without in", "case x"],
    ["a case with another word", "case x y z"],
    ["a loop header with no name", "for"],
    ["a closer with a word after it", "fi echo hi"],
    ["a zsh always block", "{ true; } always { true }"],
    ["a function with no closing brace", "f(){ true"],
    ["a function with a body that is a command", "f() echo hi"],
    ["a function body on the next line", "f()\n{ true; }"],
    ["a function named like cd", "cd(){ true; }"],
    ["a function named like pushd", "pushd(){ true; }"],
    [
      "a function too deep to follow",
      "a(){ b; }; b(){ c; }; c(){ d; }; d(){ true; }; a",
    ],
    ["a recursive function", "f(){ f; }; f"],
    ["eval of an expansion", 'eval "$CMD"'],
    ["eval of a substitution", 'eval "$(ssh-agent -s)"'],
    ["eval of a backtick", "eval `ssh-agent -s`"],
    [
      "a coproc name with more than eight parentheses",
      `coproc a${"${x//(/}".repeat(9)}(rm -rf ~)`,
    ],
    ["eval with an unknown option", "eval -x true"],
    ["builtin with an unknown option", "builtin -x true"],
  ];
  for (const [name, command] of ROWS) {
    for (const [harness, run] of HARNESSES) {
      test(`${name} on ${harness}`, () => {
        assert.equal(run(command), "ask");
      });
    }
  }
});

describe("everyday keyword use passes", () => {
  const ROWS = [
    ["an if on a test", "if [ -f x ]; then cat x; fi"],
    ["an if with else", "if [ -f x ]; then cat x; else echo no; fi"],
    ["an if on a command", "if git diff --quiet; then echo clean; fi"],
    [
      "an if with elif",
      "if [ -f a ]; then cat a; elif [ -f b ]; then cat b; fi",
    ],
    ["a for over a glob", 'for f in *.md; do wc -l "$f"; done'],
    ["a for over numbers", "for i in 1 2 3; do echo $i; done"],
    ["an arithmetic for", "for ((i=0;i<3;i++)); do echo $i; done"],
    ["a while read", 'while read l; do echo "$l"; done < file'],
    [
      "a while read with a process substitution",
      "while read l; do echo $l; done < <(ls)",
    ],
    ["an until loop", "until ping -c1 x; do sleep 1; done"],
    [
      "a case on an argument",
      'case "$1" in a) echo a;; b) echo b;; *) echo other;; esac',
    ],
    ["a case on lines", 'case "$1" in\n  a) echo a;;\n  *) echo other;;\nesac'],
    ["a negated grep", "! grep -q x y"],
    ["a brace group with a redirect", "{ echo a; echo b; } > out.txt"],
    ["a backgrounded group", "{ sleep 1; } &"],
    ["a backgrounded loop", "for x in a; do sleep 1; done &"],
    ["a function", "f(){ echo hi; }; f"],
    ["a function with a keyword", "function f { echo hi; }; f"],
    ["a subshell function", "f() ( echo hi ); f"],
    ["a function with local cd", "f(){ cd alpha; ls; }; f"],
    ["time on a command", "time pnpm test"],
    ["time with a flag glued to a subshell", "time -p(pnpm test)"],
    ["a named coproc glued to a subshell", "coproc foo(echo hi)"],
    ["a function with a glued subshell body", "f(){(echo hi);};f"],
    ["builtin echo", "builtin echo hi"],
    ["eval of plain text", "eval echo hi"],
    [
      "a nested if in a for",
      "for d in a b; do if [ -d $d ]; then ls $d; fi; done",
    ],
    [
      "a loop of plain commands in a child repo",
      `cd alpha && for f in src/*; do wc -l $f; done`,
    ],
    ["a worktree cleanup", "if [ -d tmp ]; then rm -rf tmp/cache; fi"],
    ["a test command", "if pnpm test; then echo ok; else echo failed; fi"],
  ];
  for (const [name, command] of ROWS) {
    test(`${name} passes`, () => {
      assert.equal(shell(command), "pass");
    });
  }
});

describe("the readers", () => {
  const strip = (tokens) => stripReadings(tokens, "/w");
  const READS = [
    ["an opening brace", ["{", "rm", "-rf", "~"], ["rm", "-rf", "~"]],
    ["a bang", ["!", "rm"], ["rm"]],
    ["then", ["then", "rm"], ["rm"]],
    [
      "a case clause",
      ["case", "x", "in", "x)", "rm", "-rf", "~"],
      ["rm", "-rf", "~"],
    ],
    ["a later clause", ["x)", "rm"], ["rm"]],
    ["a clause glued to its command", ["x)rm", "-rf"], ["rm", "-rf"]],
    ["a for header", ["for", "x", "in", "a"], []],
    ["a function head", ["f(){", "rm"], ["rm"]],
    ["builtin", ["builtin", "cd", "a"], ["cd", "a"]],
    ["eval", ["eval", "cd", "a"], []],
  ];
  for (const [name, tokens, expected] of READS) {
    test(`${name} is read as a command`, () => {
      const tails = strip(tokens).map((reading) => reading.tokens);
      assert.ok(
        tails.some((tail) => JSON.stringify(tail) === JSON.stringify(expected)),
        JSON.stringify(tails),
      );
    });
  }

  test("a word that is not a keyword reads as nothing", () => {
    assert.equal(readKeyword(["echo", "x"]), null);
  });

  test("every opener and closer is a keyword the reader knows", () => {
    for (const word of [...OPENING_WORDS, ...CLOSING_WORDS]) {
      assert.notEqual(readKeyword([word, "x"]), null, word);
    }
  });

  test("the floor reading never strips a keyword", () => {
    const [floor] = strip(["{", "rm", "-rf", "~"]);
    assert.deepEqual(floor.tokens, ["{", "rm", "-rf", "~"]);
    assert.equal(floor.floor, true);
  });

  test("the keywords profile is off when asked", () => {
    const readings = stripReadings(["{", "rm"], "/w", undefined, {
      keywords: false,
    });
    assert.equal(readings.length, 1);
  });

  test("a keyword chain asks past the expansion cap", () => {
    const tokens = Array(80).fill(["coproc", "A"]).flat();
    const asks = strip(tokens).flatMap((reading) => reading.asks);
    assert.ok(asks.length > 0);
  });
});

describe("the structure plan", () => {
  const tokensOf = (text) => text.split(/\s+/).filter(Boolean);
  const plan = (...segments) => planStructure(segments, tokensOf, new Map());

  test("a function body is skipped and registered", () => {
    const found = plan("f(){ cd a", "}", "f");
    assert.deepEqual(found.skip, [true, false, false]);
    assert.deepEqual(found.defs.get(0).body, ["cd a"]);
  });

  test("segments inside an if are forks", () => {
    const found = plan("if x", "then cd a", "fi", "cd b");
    assert.deepEqual(found.fork, [true, true, true, false]);
  });

  test("a loop that changes folder is blind from its first segment", () => {
    const found = plan("while x", "do node y", "cd a", "done", "node z");
    assert.deepEqual(found.blind, [true, true, true, true, false]);
  });

  test("a loop that stays put is not blind", () => {
    const found = plan("while x", "do node y", "done");
    assert.deepEqual(found.blind, [false, false, false]);
  });

  test("a brace function without its end asks", () => {
    assert.equal(plan("f(){ true", "true").asks.length, 1);
  });
});

describe("keyword shapes stay linear", () => {
  const repeated =
    (unit, tail = "") =>
    (size) => {
      const command = unit.repeat(size / unit.length) + tail;
      return () => shell(command);
    };
  const rows = [
    ["many braces", repeated("{ ", "rm -rf ~")],
    ["many negations", repeated("! ", "rm -rf ~")],
    ["many ifs", repeated("if true; then ", "echo")],
    ["many fors", repeated("for x in a; do ", "echo")],
    ["many cases", repeated("case x in x) ", "echo")],
    ["many function openers", repeated("f(){ ")],
    ["many functions", repeated("f(){ echo; }; ", "f")],
    ["many calls", repeated("f; ", "")],
    ["many evals", repeated("eval ", "echo")],
    ["many builtins", repeated("builtin ", "echo")],
    ["many coprocs", repeated("coproc A ", "echo")],
    ["many for braces", repeated("for x in { ")],
    ["many if braces", repeated("if x { ")],
    ["many loops that move", repeated("while true; do cd a; ", "done")],
    ["many forking ifs", repeated("if x; then cd a; fi; ")],
    ["many case patterns", repeated("x) ", "echo")],
  ];
  for (const [name, prepare] of rows) {
    test(`${name} grows linearly`, () => {
      assertLinear(prepare);
    });
  }
});

describe("spawned hook", () => {
  const stacked = (unit, tail) => `${unit.repeat(30000 / unit.length)}${tail}`;
  const SPAWNED = [
    ["a brace group around a home delete", "{ rm -rf ~; }", "deny"],
    [
      "if around a force push",
      "if true; then git push -f origin main; fi",
      "deny",
    ],
    ["a function around a home delete", "f(){ rm -rf ~; }; f", "deny"],
    ["a case around a home delete", "case x in x) rm -rf ~;; esac", "deny"],
    ["many braces", stacked("{ ", "rm -rf ~"), "ask"],
    ["many ifs", stacked("if true; then ", "echo rm"), "ask"],
    ["many function openers", stacked("f(){ ", ""), "ask"],
    ["many for braces", stacked("for x in { ", "echo rm"), "ask"],
    [
      "many loops that move",
      stacked("while true; do cd a; ", "echo rm; done"),
      "ask",
    ],
  ];
  spawnedCases(world, SPAWNED);
});
