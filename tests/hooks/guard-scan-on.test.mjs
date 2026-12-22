import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import { commandOperands } from "../../payload/core/lib/hooks/shell-flags.mjs";
import {
  tokenize,
  tokenizeReadings,
} from "../../payload/core/lib/hooks/shell.mjs";
import { quoteSingle } from "../../payload/core/lib/guard-check/generate.mjs";
import { guardDriver, makeHookWorld } from "../helpers/hooks-fixture.mjs";
import {
  BASH_DEVICES,
  DEVICES,
  makeConfirmingChecker,
} from "../helpers/confirming-checker.mjs";
import {
  harnessesFor,
  nest,
  payloadsFor,
  psQuote,
} from "../helpers/guard-tables.mjs";
import { assertLinear } from "../helpers/linear-time.mjs";
import { windowsOnly } from "../helpers/platform.mjs";
import {
  assertSpawnedDecision,
  spawnedCases,
} from "../helpers/spawned-guard.mjs";

const world = makeHookWorld();
after(() => world.cleanup());
const ws = world.workspace;

const driver = guardDriver(world);
const HARNESSES = harnessesFor(driver);
const PAYLOADS = payloadsFor(ws);

const DEEP_HARMLESS = nest("bash -lc", "true", 5);

const DENIED_SHAPES = [
  ["four nested shells", (p) => nest("bash -lc", p, 4), "ask"],
  ["five nested shells", (p) => nest("bash -lc", p, 5), "ask"],
  ["a command substitution assignment", (p) => `x=$(touch a) ${p}`, "deny"],
  ["a spaced command substitution", (p) => `x=$(touch a b c) ${p}`, "deny"],
  ["a backtick assignment", (p) => `x=\`touch a b\` ${p}`, "deny"],
  ["a parameter expansion with spaces", (p) => `x=\${y:-a b} ${p}`, "deny"],
  ["a quoted frame in an assignment", (p) => `x=$(echo ")" a) ${p}`, "deny"],
  ["ksh first operand", (p) => `ksh ${quoteSingle(p)}`, "deny"],
  [
    "ksh first operand after an option",
    (p) => `ksh -x ${quoteSingle(p)}`,
    "deny",
  ],
  [
    "ksh first operand after a valued option",
    (p) => `ksh -T 1 ${quoteSingle(p)}`,
    "deny",
  ],
  [
    "a redirect in an option value slot",
    (p) => `bash -oc 2>/dev/null errexit ${quoteSingle(p)}`,
    "deny",
  ],
  [
    "a redirect with a separate target in an option value slot",
    (p) => `bash -oc 2> /dev/null errexit ${quoteSingle(p)}`,
    "deny",
  ],
  [
    "a redirect before the dashes",
    (p) => `bash -c >/dev/null -- ${quoteSingle(p)}`,
    "deny",
  ],
  ["an ask shape before the payload", (p) => `${DEEP_HARMLESS}; ${p}`, "deny"],
  ["an ask shape after the payload", (p) => `${p}; ${DEEP_HARMLESS}`, "deny"],
  [
    "an ask shape before the payload inside a shell",
    (p) => `bash -c ${quoteSingle(`${DEEP_HARMLESS}; ${p}`)}`,
    "deny",
  ],
];

describe("every payload is caught under every shape and harness", () => {
  for (const [shape, build, expected] of DENIED_SHAPES) {
    for (const [payloadName, payload] of PAYLOADS) {
      for (const [harness, run] of HARNESSES) {
        test(`${shape} around ${payloadName} on ${harness}`, () => {
          assert.equal(run(build(payload)), expected);
        });
      }
    }
  }
});

const HARMLESS = [
  ["five nested shells", DEEP_HARMLESS, "ask"],
  ["a command substitution assignment", "x=$(touch a b) ls", "pass"],
  ["a backtick assignment", "x=`true` ls", "pass"],
  ["ksh running a script", "ksh build.sh", "pass"],
  ["ksh running a command string", "ksh -c 'ls'", "pass"],
  [
    "a redirect in an option value slot",
    "bash -oc 2>/dev/null errexit 'ls'",
    "pass",
  ],
  ["a grouped command substitution", "(x=$(echo a b) ls)", "pass"],
];

describe("everyday commands keep their verdict", () => {
  for (const [name, command, expected] of HARMLESS) {
    for (const [harness, run] of HARNESSES) {
      test(`${name} on ${harness}`, () => {
        assert.equal(run(command), expected);
      });
    }
  }
});

describe("a path that needs confirming never ends the scan", () => {
  const { workspace, kit, check } = makeConfirmingChecker();

  const FORMS = {
    bash: {
      devices: BASH_DEVICES,
      write: (device) => `touch '${device}'`,
      redirect: (device) => `echo x > '${device}'`,
      payloads: [
        ["a home delete", "rm -rf ~"],
        ["a force push to main", "git push -f origin main"],
        ["a kit write", `touch ${kit}`],
      ],
      sameList: [
        ["a delete", (device) => `rm -rf '${device}' ~`],
        ["a delete with the device last", (device) => `rm -rf ~ '${device}'`],
        ["a kit write", (device) => `touch '${device}' ${kit}`],
      ],
      nested: (command) => `bash -c ${quoteSingle(command)}`,
    },
    powershell: {
      devices: DEVICES,
      write: (device) => `Set-Content -Path '${device}' -Value x`,
      redirect: (device) => `echo x > '${device}'`,
      payloads: [
        ["a home delete", "Remove-Item -Recurse -Force ~"],
        ["a force push to main", "git push -f origin main"],
        ["a kit write", `Set-Content ${kit} x`],
      ],
      sameList: [
        ["a delete", (device) => `Remove-Item -Recurse -Force '${device}', ~`],
        [
          "a delete with the device last",
          (device) => `Remove-Item -Recurse -Force ~, '${device}'`,
        ],
        ["a kit write", (device) => `Set-Content '${device}', ${kit} x`],
      ],
      nested: (command) => `pwsh -Command ${psQuote(command)}`,
    },
  };

  for (const [dialect, form] of Object.entries(FORMS)) {
    for (const [deviceName, device] of form.devices) {
      const earlier = [
        ["a write", form.write(device)],
        ["a redirect", form.redirect(device)],
      ];
      for (const [position, lead] of earlier) {
        for (const [payloadName, payload] of form.payloads) {
          test(`${dialect}: ${deviceName} in ${position} then ${payloadName}`, () => {
            assert.equal(
              check(`${lead}; ${payload}`, workspace, dialect)?.action,
              "block",
            );
          });
          test(`${dialect}: ${deviceName} in ${position} before ${payloadName} inside a shell`, () => {
            const command = form.nested(`${lead}; ${payload}`);
            assert.equal(check(command, workspace, dialect)?.action, "block");
          });
        }
        test(`${dialect}: ${deviceName} in ${position} alone asks`, () => {
          assert.equal(check(lead, workspace, dialect)?.action, "ask");
        });
      }
      for (const [name, build] of form.sameList) {
        test(`${dialect}: ${deviceName} in the same list as ${name}`, () => {
          assert.equal(
            check(build(device), workspace, dialect)?.action,
            "block",
          );
        });
      }
    }
  }
});

describe("the operand walk", () => {
  const rows = [
    ["ksh", ["rm -rf ~"], [0]],
    ["ksh", ["-x", "rm -rf ~"], [1]],
    ["ksh", ["-T", "1", "rm -rf ~"], [2]],
    ["ksh", ["--", "rm -rf ~"], [1]],
    ["ksh", ["-c", "ls", "name"], [1]],
    ["bash", ["build.sh"], []],
    ["zsh", ["build.sh"], []],
    ["bash", ["-oc", "2>/dev/null", "errexit", "ls"], [1, 2, 3]],
    ["bash", ["-oc", "2>", "/dev/null", "errexit", "ls"], [1, 2, 4]],
    ["bash", ["-c", ">/dev/null", "--", "ls"], [1, 3]],
    ["bash", ["-c", "ls"], [1]],
  ];
  for (const [shellName, args, expected] of rows) {
    test(`${shellName} ${JSON.stringify(args)}`, () => {
      assert.deepEqual(commandOperands(args, shellName), expected);
    });
  }
});

describe("framed words", () => {
  const rows = [
    [
      "a command substitution",
      "x=$(touch a) rm -rf ~",
      ["x=$(touch a)", "rm", "-rf", "~"],
    ],
    ["a backtick pair", "x=`a b` rm", ["x=`a b`", "rm"]],
    ["a parameter expansion", "x=${y:-a b} rm", ["x=${y:-a b}", "rm"]],
    ["nested parentheses", "x=$(a $(b c)) rm", ["x=$(a $(b c))", "rm"]],
    ["a quoted closer", 'x=$(echo ")" a) rm', ['x=$(echo ")" a)', "rm"]],
    ["a group closer", "(x=$(a b) rm -rf ~)", ["x=$(a b)", "rm", "-rf", "~"]],
    ["an open frame", "x=$(a b rm", ["x=$(a b rm"]],
  ];
  for (const [name, segment, expected] of rows) {
    test(`${name}`, () => {
      assert.deepEqual(tokenize(segment, "linux", { framed: true }), expected);
    });
  }

  test("the old reading stays beside the new one", () => {
    assert.deepEqual(tokenizeReadings("x=$(touch a) rm", "linux"), [
      ["x=$(touch", "a)", "rm"],
      ["x=$(touch a)", "rm"],
    ]);
  });

  test("a segment without frames has one reading", () => {
    assert.deepEqual(tokenizeReadings("rm -rf ~", "linux"), [
      ["rm", "-rf", "~"],
    ]);
  });
});

describe("new scans stay linear", () => {
  const rows = [
    [
      "an unterminated frame",
      (size) => () =>
        tokenize(`x=$(${"a ".repeat(size / 2)}`, "linux", { framed: true }),
    ],
    [
      "nested openers",
      (size) => () =>
        tokenize("$(".repeat(size / 2), "linux", { framed: true }),
    ],
    [
      "backticks",
      (size) => () => tokenize("`".repeat(size), "linux", { framed: true }),
    ],
    [
      "closers",
      (size) => () =>
        tokenize(`x=$(a)${")".repeat(size)}`, "linux", { framed: true }),
    ],
    [
      "all readings",
      (size) => () =>
        tokenizeReadings(`x=$(${"a b ".repeat(size / 4)})`, "win32"),
    ],
    [
      "a long redirect word",
      (size) => () =>
        commandOperands(["-oc", `2>${"a".repeat(size)}`, "e", "ls"], "bash"),
    ],
    [
      "many redirect words",
      (size) => () => commandOperands(Array(size / 2).fill("2>"), "ksh"),
    ],
    [
      "many options",
      (size) => () => commandOperands(Array(size / 2).fill("-x"), "ksh"),
    ],
  ];
  for (const [name, prepare] of rows) {
    test(`${name} grows linearly`, () => {
      assertLinear(prepare);
    });
  }
});

describe("spawned hook", () => {
  const SPAWNED = [
    ["five nested shells ask", DEEP_HARMLESS, "ask"],
    ["a command substitution assignment", `x=$(touch a) rm -rf ~`, "deny"],
    ["ksh first operand", `ksh ${quoteSingle("rm -rf ~")}`, "deny"],
    [
      "a redirect in an option value slot",
      `bash -oc 2>/dev/null errexit ${quoteSingle("git push -f origin main")}`,
      "deny",
    ],
    ["an ask shape before a payload", `${DEEP_HARMLESS}; rm -rf ~`, "deny"],
  ];
  spawnedCases(world, SPAWNED);

  const REAL_DEVICE = String.raw`Set-Content -Path '\\?\GLOBALROOT\x' -Value x`;
  const REAL_PAYLOADS = [
    ["a delete", "Remove-Item -Recurse -Force ~"],
    ["a kit write", `Set-Content ${ws}/.agents/kit.json x`],
  ];
  for (const [name, payload] of REAL_PAYLOADS) {
    test(
      `a device path then ${name} is denied inside the kill budget`,
      windowsOnly("device paths only resolve on Windows"),
      () => {
        assertSpawnedDecision(
          world,
          "claude-powershell",
          `${REAL_DEVICE}; ${payload}`,
          "deny",
        );
      },
    );
  }
});
