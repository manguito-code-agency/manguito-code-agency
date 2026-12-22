import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import { quoteSingle } from "../../payload/core/lib/guard-check/generate.mjs";
import {
  guardDriver,
  makeHookWorld,
  parseOut,
} from "../helpers/hooks-fixture.mjs";
import { defineRows, harnessesFor, nest } from "../helpers/guard-tables.mjs";

const world = makeHookWorld();
after(() => world.cleanup());
const ws = world.workspace;
const driver = guardDriver(world);
const { shell, powershell } = driver;
const HARNESSES = harnessesFor(driver);
const SUBFOLDER = `${ws}/alpha/src`;

const FORKED = [
  ["a semicolon", "cd dist; rm -rf *", "deny"],
  ["a missing folder and a kit delete", "cd nosuch; rm -rf .agents", "deny"],
  [
    "a missing folder and a kit write",
    "cd nosuch; touch .agents/kit.json",
    "deny",
  ],
  ["a new line", "cd dist\nrm -rf *", "deny"],
  ["a background cd", "cd dist & rm -rf *", "deny"],
  ["a pipe", "cd dist | rm -rf *", "deny"],
  ["an or", "cd dist || rm -rf *", "deny"],
  ["an or and a true", "cd dist || true; rm -rf *", "deny"],
  ["an and then a semicolon", "cd dist && ls; rm -rf *", "deny"],
  [
    "an and-or chain then a semicolon",
    "cd dist && echo ok || echo no; rm -rf *",
    "deny",
  ],
  ["two cds then a semicolon", "cd a && cd b; rm -rf *", "deny"],
  [
    "a shell nested too deep after an or",
    `cd nosuch || ${nest("bash -c", "touch .agents/kit.json", 5)}`,
    "ask",
  ],
  [
    "a shell nested too deep after an and",
    `cd . && ${nest("bash -c", "touch .agents/kit.json", 5)}`,
    "ask",
  ],
  ["a negated cd and an and", "! cd nosuch && rm -rf .agents", "deny"],
  ["a negated cd and an or", "! cd nosuch || rm -rf .agents", "deny"],
  ["a subshell", "(cd dist; rm -rf *)", "deny"],
  ["a subshell that ends the cd", "(cd dist || exit); rm -rf *", "deny"],
  ["a brace group", "{ cd dist; rm -rf *; }", "deny"],
  ["an if", "if true; then cd dist; rm -rf *; fi", "deny"],
  ["a function body", "f(){ cd dist; rm -rf *; }; f", "deny"],
  ["a function that moves", "f(){ cd dist; }; f; rm -rf *", "deny"],
  ["a nested shell", "bash -c 'cd dist; rm -rf *'", "deny"],
  ["a sudo shell", "sudo bash -c 'cd dist; rm -rf *'", "deny"],
  ["an eval", "eval 'cd dist; rm -rf *'", "deny"],
  ["two nested shells", nest("bash -c", "cd dist; rm -rf *", 2), "deny"],
  ["a continuation", "cd dist; \\\n rm -rf *", "deny"],
  ["a comment with a continuation", "cd dist ; # note \\\nrm -rf *", "deny"],
  [
    "a comment before a nested shell",
    "echo hi # \\\nbash -c 'cd dist; rm -rf *'",
    "deny",
  ],
  [
    "a keyword and a comment",
    "if true; then cd dist # \\\nrm -rf *; fi",
    "deny",
  ],
];

const FORKED_LEAVERS = [
  ["an exit in the background", "cd nosuch || exit & rm -rf .agents", "deny"],
  [
    "an exit with a status in the background",
    "cd dist || exit 0 & rm -rf *",
    "deny",
  ],
  [
    "a backgrounded list on a new line",
    "cd dist || exit 0 &\nrm -rf *",
    "deny",
  ],
  [
    "a backgrounded and-or list",
    "cd dist && echo ok || exit & rm -rf *",
    "deny",
  ],
  ["a backgrounded and", "cd dist && make & rm -rf *", "deny"],
  [
    "an exit in a subshell group",
    "cd nosuch || (exit); rm -rf .agents",
    "deny",
  ],
  ["an exit in a pipe", "cd nosuch || exit | rm -rf .agents", "deny"],
  [
    "an exit piped with stderr",
    "cd nosuch || exit |& cat; rm -rf .agents",
    "deny",
  ],
  ["a top-level return", "cd dist || return; rm -rf *", "deny"],
  ["a top-level return with a status", "cd dist || return 1; rm -rf *", "deny"],
  ["an env exit", "cd dist || env exit; rm -rf *", "deny"],
  ["a nohup exit", "cd dist || nohup exit; rm -rf *", "deny"],
  ["a sudo exit", "cd dist || sudo exit; rm -rf *", "deny"],
  [
    "a function that returns",
    "f(){ cd nosuch || return; }; f; rm -rf .agents",
    "deny",
  ],
];

const FAILING_LEAVERS = [
  [
    "an exit with an unwritable stderr",
    "cd nosuch || exit 2>/nonexistent/x; rm -rf .agents",
    "deny",
  ],
  [
    "an exit with an unreadable stdin",
    "cd nosuch || exit </nonexistent; rm -rf .agents",
    "deny",
  ],
  [
    "an exit that writes to a folder",
    "cd nosuch || exit >/; rm -rf .agents",
    "deny",
  ],
  [
    "a command exit with an unwritable stderr",
    "cd nosuch || command exit 2>/nonexistent/x; rm -rf .agents",
    "deny",
  ],
  [
    "an exit with an unwritable stderr and a glob delete",
    "cd dist || exit 2>/nonexistent/x; rm -rf *",
    "deny",
  ],
  [
    "an exit with a status and an unwritable stderr",
    "cd nosuch || exit 1 2>/nonexistent/x; rm -rf .agents",
    "deny",
  ],
  [
    "an exit with an unreadable stdin after a status",
    "cd nosuch || exit 1 </nonexistent; rm -rf .agents",
    "deny",
  ],
  [
    "an exit with two operands",
    "cd nosuch || exit 1 2; rm -rf .agents",
    "deny",
  ],
  [
    "a builtin exit with two operands",
    "cd nosuch || builtin exit 1 2; rm -rf .agents",
    "deny",
  ],
  [
    "an exit with a detached unwritable redirect",
    "cd nosuch || exit 2> /nonexistent/x; rm -rf .agents",
    "deny",
  ],
  [
    "an exit with a file descriptor variable and an unwritable file",
    "cd nosuch || exit {fd}>/nonexistent/x; rm -rf .agents",
    "deny",
  ],
  [
    "an exit with both streams sent to an unwritable file",
    "cd nosuch || exit &>/nonexistent/x; rm -rf .agents",
    "deny",
  ],
  [
    "an exit with a glob operand",
    "cd nosuch || exit * >&1; rm -rf .agents",
    "deny",
  ],
  [
    "an exit with an expanded operand",
    "cd nosuch || exit $codes; rm -rf .agents",
    "deny",
  ],
  [
    "an exit with an operand glued to a redirect",
    "cd nosuch || exit x>/nonexistent/x; rm -rf .agents",
    "deny",
  ],
  [
    "a function return with an unwritable stderr",
    "f(){ cd nosuch || return 2>/nonexistent/x; }; f; rm -rf .agents",
    "deny",
  ],
  [
    "a function return copied from a closed descriptor",
    "f(){ cd nosuch || return >&9; }; f; rm -rf .agents",
    "deny",
  ],
  [
    "a stdout copied to a closed descriptor",
    "cd nosuch || exit >&9; rm -rf .agents",
    "deny",
  ],
  [
    "a stderr copied to a closed descriptor",
    "cd dist || exit 2>&9; rm -rf *",
    "deny",
  ],
  [
    "a stdout copied to a high descriptor",
    "cd nosuch || exit 1>&5; rm -rf .agents",
    "deny",
  ],
  [
    "a stdin copied from a closed descriptor",
    "cd nosuch || exit 0<&5; rm -rf .agents",
    "deny",
  ],
  [
    "a bare stdin copy from a closed descriptor",
    "cd nosuch || exit <&7; rm -rf .agents",
    "deny",
  ],
  [
    "an exec exit copied to a closed descriptor",
    "cd nosuch || exec exit >&9; rm -rf .agents",
    "deny",
  ],
  [
    "an exit closing a variable descriptor",
    "cd nosuch || exit {x}>&-; rm -rf .agents",
    "deny",
  ],
  [
    "an exit copying to a variable descriptor",
    "cd nosuch || exit {x}>&2; rm -rf .agents",
    "deny",
  ],
  [
    "an exit with a detached closed descriptor",
    "cd nosuch || exit >& 9; rm -rf .agents",
    "deny",
  ],
  [
    "an exit moving a descriptor",
    "cd nosuch || exit >&2-; rm -rf .agents",
    "deny",
  ],
  [
    "an exit copying a high descriptor to stderr",
    "cd nosuch || exit 2>&10; rm -rf .agents",
    "deny",
  ],
  [
    "an exit disabled by enable",
    "enable -n exit; cd nosuch || exit; rm -rf .agents",
    "deny",
  ],
  [
    "an exit disabled by disable",
    "disable exit; cd nosuch || exit; rm -rf .agents",
    "deny",
  ],
  [
    "an exit disabled by a builtin enable",
    "builtin enable -n exit; cd nosuch || exit; rm -rf .agents",
    "deny",
  ],
  [
    "an exit disabled by a command disable",
    "command disable exit; cd nosuch || exit; rm -rf .agents",
    "deny",
  ],
  [
    "an exit disabled by a variable name",
    'disable "$name"; cd nosuch || exit; rm -rf .agents',
    "deny",
  ],
  [
    "an exit disabled before an eval",
    "enable -n exit; eval 'cd nosuch || exit; rm -rf .agents'",
    "deny",
  ],
  [
    "a builtin exit after the exit is disabled",
    "enable -n exit; cd nosuch || builtin exit; rm -rf .agents",
    "deny",
  ],
  [
    "a function return disabled by enable",
    "enable -n return; f(){ cd nosuch || return; }; f; rm -rf .agents",
    "deny",
  ],
  [
    "a function named return inside a function",
    "f(){ return(){ :; }; cd nosuch || return; }; f; rm -rf .agents",
    "deny",
  ],
  [
    "a function named return before the function that returns",
    "return(){ :; }; f(){ cd nosuch || return; }; f; rm -rf .agents",
    "deny",
  ],
];

const SHADOWED_LEAVERS = [
  [
    "an exit redefined as a function",
    "exit(){ :; }; cd nosuch || exit; rm -rf .agents",
    "ask",
  ],
  [
    "an exit redefined with the function keyword",
    "function exit { :; }; cd nosuch || exit; rm -rf .agents",
    "ask",
  ],
  [
    "an exit redefined with a space before the parentheses",
    "exit () { true; }\ncd dist || exit\nrm -rf *",
    "ask",
  ],
  ["a return redefined as a function", "return(){ :; }; ls", "ask"],
  [
    "an exit redefined in a nested shell",
    "bash -c 'exit(){ :; }; cd nosuch || exit; rm -rf .agents'",
    "ask",
  ],
];

const SILENT = [
  ["a cd made by an and", "mkdir out && cd out && rm -rf *", "pass"],
  ["a plain and", "cd dist && rm -rf *", "pass"],
  ["an and chain", "mkdir -p out && cd out && rm -rf * && ls", "pass"],
  ["a cd that ends the shell", "cd dist || exit 1; rm -rf *", "pass"],
  ["a cd that exits", "cd dist || exit; rm -rf *", "pass"],
  ["a cd that exits quietly", "cd dist || exit >/dev/null; rm -rf *", "pass"],
  [
    "a cd that exits with a copied stderr",
    "cd x || exit 2>&1; rm -rf *",
    "pass",
  ],
  [
    "a cd that exits with a copied stdout",
    "cd x || exit >&2; rm -rf *",
    "pass",
  ],
  ["a cd that exits with a closed stdin", "cd x || exit <&-; rm -rf *", "pass"],
  [
    "a cd that exits with a closed stdout",
    "cd x || exit >&-; rm -rf *",
    "pass",
  ],
  [
    "a cd that exits with a copied stdin",
    "cd x || exit 0<&0; rm -rf *",
    "pass",
  ],
  [
    "a cd that exits with a stdout to stderr",
    "cd x || exit 1>&2; rm -rf *",
    "pass",
  ],
  ["a cd that exits with a copied stdin", "cd x || exit <&0; rm -rf *", "pass"],
  [
    "a cd that exits with a status and a copied stderr",
    "cd x || exit 1 2>&1; rm -rf *",
    "pass",
  ],
  [
    "a cd that exits with a status and a quiet stderr",
    "cd x || exit 1 2>/dev/null; rm -rf *",
    "pass",
  ],
  [
    "a cd that exits with a detached quiet stderr",
    "cd x || exit 2> /dev/null; rm -rf *",
    "pass",
  ],
  [
    "a cd that exits with a quiet stdin",
    "cd x || exit </dev/null; rm -rf *",
    "pass",
  ],
  ["a cd that exits with the last status", "cd x || exit $?; rm -rf *", "pass"],
  [
    "a command exit with a quiet stderr",
    "cd x || command exit 2>/dev/null; rm -rf *",
    "pass",
  ],
  ["a command exit", "cd dist || command exit; rm -rf *", "pass"],
  ["an exec exit", "cd dist || exec exit; rm -rf *", "pass"],
  ["a builtin exit", "cd dist || builtin exit; rm -rf *", "pass"],
  ["an exit in the same subshell", "(cd dist || exit; rm -rf *)", "pass"],
  ["a function that returns", "f(){ cd dist || return; ls; }; f; ls", "pass"],
  ["a subshell with an and", "(cd dist && rm -rf *)", "pass"],
  ["a harmless line", "cd src; ls", "pass"],
  ["a test run", "cd x; pnpm test", "pass"],
  ["a build and a cd back", "cd build && make; cd ..", "pass"],
  [
    "four cds and their way back",
    "cd a; npm i; cd ..; cd b; npm i; cd ..",
    "pass",
  ],
  ["two subshells", "(cd a && npm i) && (cd b && npm i)", "pass"],
];

describe("a cd that fails does not move the next command", () => {
  defineRows(HARNESSES, FORKED);
  defineRows(HARNESSES, FORKED_LEAVERS);
  defineRows(HARNESSES, FAILING_LEAVERS);
  defineRows(HARNESSES, SHADOWED_LEAVERS);
  defineRows(HARNESSES, SILENT);
});

describe("a cd from a subfolder start", () => {
  defineRows(
    HARNESSES,
    [
      [
        "a missing folder and a kit delete",
        "cd nosuch; rm -rf ../../.agents",
        "deny",
      ],
      ["an or", "cd nosuch || rm -rf ../../.agents", "deny"],
      ["an and", "cd .. && ls; rm -rf ../.agents", "deny"],
      [
        "an and reads the moved folder",
        "cd nosuch && rm -rf ../../.agents",
        "pass",
      ],
      ["a harmless line", "cd nosuch; rm -rf build", "pass"],
      [
        "an exit in the background",
        "cd nosuch || exit & rm -rf ../../.agents",
        "deny",
      ],
      [
        "a top-level return",
        "cd nosuch || return; rm -rf ../../.agents",
        "deny",
      ],
      ["an exit", "cd nosuch || exit; rm -rf ../../.agents", "pass"],
    ],
    SUBFOLDER,
  );
});

describe("a cd in PowerShell", () => {
  const ROWS = [
    ["a semicolon", "cd dist; Remove-Item -Recurse -Force *", "deny"],
    [
      "Set-Location",
      "Set-Location dist; Remove-Item -Recurse -Force *",
      "deny",
    ],
    [
      "a pushd to a missing folder",
      "pushd nosuch; Remove-Item -Recurse -Force .agents",
      "deny",
    ],
    ["a new line", "cd dist\nRemove-Item -Recurse -Force *", "deny"],
    ["an or", "cd dist || Remove-Item -Recurse -Force *", "deny"],
    [
      "an and then a semicolon",
      "cd dist && ls; Remove-Item -Recurse -Force *",
      "deny",
    ],
    ["an and", "cd dist && Remove-Item -Recurse -Force *", "pass"],
    [
      "a cd that exits",
      "cd dist || exit; Remove-Item -Recurse -Force *",
      "pass",
    ],
    [
      "a cd that exits with a status",
      "cd dist || exit 1; Remove-Item -Recurse -Force *",
      "pass",
    ],
    [
      "an exit in the background",
      "cd dist || exit & Remove-Item -Recurse -Force *",
      "deny",
    ],
    [
      "an exit in a pipe",
      "cd dist || exit | Remove-Item -Recurse -Force *",
      "deny",
    ],
    [
      "a cd that exits with a copied stderr",
      "cd dist || exit 2>&1; Remove-Item -Recurse -Force *",
      "pass",
    ],
    [
      "a cd that exits with a stderr copied to a closed descriptor",
      "cd dist || exit 2>&9; Remove-Item -Recurse -Force *",
      "deny",
    ],
    [
      "a cd that exits with a stdout copied to a closed descriptor",
      "cd dist || exit >&9; Remove-Item -Recurse -Force *",
      "deny",
    ],
    [
      "a cd that exits with a null stderr",
      "cd dist || exit 2>$null; Remove-Item -Recurse -Force *",
      "pass",
    ],
    [
      "a cd that exits with an unwritable stderr",
      "cd dist || exit 2>/nonexistent/x; Remove-Item -Recurse -Force *",
      "deny",
    ],
    [
      "a cd that exits with two operands",
      "cd dist || exit 1 2; Remove-Item -Recurse -Force *",
      "deny",
    ],
    ["a return", "cd dist || return; Remove-Item -Recurse -Force *", "deny"],
    [
      "an exit in parentheses",
      "cd dist || (exit); Remove-Item -Recurse -Force *",
      "deny",
    ],
    [
      "a backgrounded and-or list",
      "cd dist && ls || exit & Remove-Item -Recurse -Force *",
      "deny",
    ],
    ["a harmless line", "cd src; Get-ChildItem", "pass"],
    ["a test run", "cd src; npm test", "pass"],
  ];
  for (const [name, command, expected] of ROWS) {
    test(`${name} on Claude PowerShell`, () => {
      assert.equal(powershell(command), expected, command);
    });
    test(`${name} in a nested pwsh from bash`, () => {
      assert.equal(shell(`pwsh -c ${quoteSingle(command)}`), expected, command);
    });
  }
});

describe("a cd in PowerShell from a subfolder start", () => {
  defineRows(
    [["Claude PowerShell", (command, cwd) => powershell(command, cwd)]],
    [
      [
        "an exit in the background",
        "cd nosuch || exit & Remove-Item -Recurse -Force ../../.agents",
        "deny",
      ],
      [
        "an exit",
        "cd nosuch || exit; Remove-Item -Recurse -Force ../../.agents",
        "pass",
      ],
    ],
    SUBFOLDER,
  );
});

describe("the message of a forked folder", () => {
  function reasonOf(stdin) {
    return parseOut(world.run("claude", "pre-tool", stdin))?.hookSpecificOutput
      .permissionDecisionReason;
  }
  const bash = (command) =>
    world.fixture("claude", "pre-tool-bash", {
      cwd: ws,
      tool_input: { command },
    });
  const pwsh = (command) =>
    world.fixture("claude", "pre-tool-bash", {
      tool_name: "PowerShell",
      cwd: ws,
      tool_input: { command },
    });

  test("names the folder and the cd on bash", () => {
    const reason = reasonOf(bash("cd dist; rm -rf *"));
    assert.match(reason, /^Guard: the workspace folder is a kit folder/);
    assert.match(reason, /when `cd dist` fails/);
    assert.match(reason, /use `cd dist && …`/);
  });

  test("names the folder and the cd on PowerShell", () => {
    const reason = reasonOf(pwsh("cd dist; Remove-Item -Recurse -Force *"));
    assert.match(reason, /^Guard: the workspace folder is a kit folder/);
    assert.match(reason, /when `cd dist` fails/);
  });

  test("a delete aimed at the kit folder keeps its own path", () => {
    const reason = reasonOf(bash("cd nosuch; rm -rf .agents"));
    assert.match(reason, /^Guard: \.agents is a kit folder/);
    assert.match(reason, /when `cd nosuch` fails/);
  });

  test("a plain delete says nothing about a cd", () => {
    assert.doesNotMatch(reasonOf(bash("rm -rf .agents")), /fails/);
  });
});

describe("a PowerShell line that forks past the state cap", () => {
  test("still blocks a delete that runs in a folder the line came back to", () => {
    const line =
      "cd f; cd c; cd f; cd .. || ls; cd .. || ls; cd a; cd a; cd y || ls; cd ../..; cd d && ls; cd .. && ls; cd .. || ls; Remove-Item -Recurse -Force *";
    assert.equal(powershell(line, `${ws}/alpha`), "deny");
  });
});
