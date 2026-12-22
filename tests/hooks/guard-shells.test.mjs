import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import { WRAPPERS } from "../../payload/core/lib/hooks/wrappers.mjs";
import {
  SHELL_TABLE,
  commandOperands,
  inlineCommands,
  shellName,
} from "../../payload/core/lib/hooks/shell-flags.mjs";
import { quoteSingle } from "../../payload/core/lib/guard-check/generate.mjs";
import { guardDriver, makeHookWorld } from "../helpers/hooks-fixture.mjs";
import {
  harnessesFor,
  nest,
  payloadsFor,
  psQuote,
} from "../helpers/guard-tables.mjs";
import { assertLinear } from "../helpers/linear-time.mjs";
import { spawnedCases } from "../helpers/spawned-guard.mjs";

const world = makeHookWorld();
after(() => world.cleanup());
const ws = world.workspace;

const driver = guardDriver(world);
const { powershell } = driver;
const HARNESSES = harnessesFor(driver);
const PAYLOADS = payloadsFor(ws);

const spaced = (prefix, suffix = "") => {
  return (payload) => `${prefix} ${quoteSingle(payload)}${suffix}`;
};
const joined = (prefix) => (payload) => `${prefix}${quoteSingle(payload)}`;
const plain = (prefix) => (payload) => `${prefix} ${payload}`;

const ASKING = nest("bash -lc", "true", 5);

const POSIX_SHELLS = [
  "mksh",
  "oksh",
  "loksh",
  "lksh",
  "pdksh",
  "ksh93",
  "rksh",
  "yash",
  "posh",
  "ash",
  "hush",
  "rbash",
];

const DENIED_SHAPES = [
  ...POSIX_SHELLS.map((name) => [`${name} -c`, spaced(`${name} -c`)]),
  ...POSIX_SHELLS.map((name) => [`${name} -lc`, spaced(`${name} -lc`)]),
  ["mksh first operand", spaced("mksh")],
  ["mksh first operand after an option", spaced("mksh -x")],
  ["mksh -T value then the operand", spaced("mksh -T 1")],
  ["oksh first operand", spaced("oksh")],
  ["loksh first operand", spaced("loksh --")],
  ["yash --cmdline", spaced("yash --cmdline")],
  ["yash --cmd abbreviated", spaced("yash --cmd")],
  ["yash -o cmdline", spaced("yash -o cmdline")],
  ["yash -ocmdline", spaced("yash -ocmdline")],
  ["yash -oc with a redirect", spaced("yash -oc errexit")],
  ["fish -c", spaced("fish -c")],
  ["fish -ic", spaced("fish -ic")],
  ["fish -N -c", spaced("fish -N -c")],
  ["fish -c attached", joined("fish -c")],
  ["fish --command value", spaced("fish --command")],
  ["fish --command=", joined("fish --command=")],
  ["fish --comm= abbreviated", joined("fish --comm=")],
  ["fish -C", spaced("fish -C")],
  ["fish -C attached", joined("fish -C")],
  ["fish --init-command value", spaced("fish --init-command")],
  ["fish --init-command=", joined("fish --init-command=")],
  ["fish --init= abbreviated", joined("fish --init=")],
  ["fish with options first", spaced("fish --no-config -d x -c")],
  ["fish with the script name first", spaced("fish config.fish -c")],
  ["fish.exe", spaced("fish.exe -c")],
  ["an absolute fish", spaced("/usr/local/bin/fish -c")],
  ["tcsh -c", spaced("tcsh -c")],
  ["csh -c", spaced("csh -c")],
  ["tcsh -f -c", spaced("tcsh -f -c")],
  ["csh -fc", spaced("csh -fc")],
  ["csh -b -c", spaced("csh -b -c")],
  ["tcsh -Dname=value -c", spaced("tcsh -Dname=value -c")],
  ["tcsh with a redirect before -c", spaced("tcsh 2>/dev/null -c")],
  ["tcsh with a redirect after", spaced("tcsh -c", " 2>/dev/null")],
  ["tcsh.exe", spaced("tcsh.exe -c")],
  ["busybox sh -c", spaced("busybox sh -c")],
  ["busybox ash -c", spaced("busybox ash -c")],
  ["an absolute busybox", spaced("/bin/busybox sh -c")],
  ["toybox sh -c", spaced("toybox sh -c")],
  ["busybox running the payload directly", plain("busybox")],
  ["toybox running the payload directly", plain("toybox")],
  ["busybox around busybox", spaced("busybox busybox sh -c")],
  ["bash.exe -c", spaced("bash.exe -c")],
  ["an absolute bash.exe", spaced("/usr/bin/bash.exe -lc")],
  ["a capitalised SH.EXE", spaced("SH.EXE -c")],
  ["zsh.exe", spaced("zsh.exe -c")],
  ["su -c", spaced("su -c", " root")],
  ["su user then -c", spaced("su root -c")],
  ["su - user -c", spaced("su - root -c")],
  ["su -lc", spaced("su -lc")],
  ["su -c attached", joined("su -c")],
  ["su -s then -c", spaced("su -s /bin/sh -c")],
  ["su --command=", joined("su --command=")],
  ["su --command value", spaced("su --command")],
  ["su --session-command", spaced("su --session-command")],
  ["su -C", spaced("su -C")],
  ["runuser -c", spaced("runuser -c", " user")],
  ["runuser -l user -c", spaced("runuser -l user -c")],
  ["runuser --command=", joined("runuser --command=")],
  ["runuser -C", spaced("runuser -C")],
  ["script -qc", spaced("script -qc", " /dev/null")],
  ["script -c", spaced("script -c", " /dev/null")],
  ["script -c attached", joined("script -c")],
  ["script --command=", joined("script --command=")],
  ["script -q -e -c", spaced("script -q -e -c")],
  ["sudo then fish", (p) => `sudo -u root fish -c ${quoteSingle(p)}`],
  ["env then tcsh", (p) => `env -i tcsh -c ${quoteSingle(p)}`],
  [
    "env -S around busybox",
    (p) => `env -S ${quoteSingle(`busybox sh -c ${quoteSingle(p)}`)}`,
  ],
  ["nohup then su", (p) => `nohup su -c ${quoteSingle(p)} root`],
  [
    "fish inside bash",
    (p) => `bash -c ${quoteSingle(`fish -c ${quoteSingle(p)}`)}`,
  ],
  [
    "tcsh inside fish",
    (p) => `fish -c ${quoteSingle(`tcsh -c ${quoteSingle(p)}`)}`,
  ],
  [
    "csh inside su",
    (p) => `su -c ${quoteSingle(`csh -c ${quoteSingle(p)}`)} root`,
  ],
  ["fish around csh", (p) => nest("fish -c", nest("csh -c", p, 1), 1)],
  ["after a harmless command", (p) => `ls; fish -c ${quoteSingle(p)}`],
  ["after an assignment", (p) => `x=1 fish -c ${quoteSingle(p)}`],
  ["in a pipeline", (p) => `ls | tcsh -c ${quoteSingle(p)}`],
  ["an ask before fish", (p) => `${ASKING}; fish -c ${quoteSingle(p)}`],
  ["an ask after fish", (p) => `fish -c ${quoteSingle(p)}; ${ASKING}`],
  ["an ask before su", (p) => `${ASKING}; su -c ${quoteSingle(p)} root`],
  ["an ask after busybox", (p) => `busybox sh -c ${quoteSingle(p)}; ${ASKING}`],
  ["an ask inside tcsh", (p) => `tcsh -c ${quoteSingle(`${ASKING}; ${p}`)}`],
];

describe("every payload is caught behind every shell shape and harness", () => {
  for (const [shape, build] of DENIED_SHAPES) {
    for (const [harness, run] of HARNESSES) {
      test(`${shape} on ${harness}`, () => {
        for (const [what, payload] of PAYLOADS) {
          assert.equal(
            run(build(payload)),
            "deny",
            `${what}: ${build(payload)}`,
          );
        }
      });
    }
  }
});

describe("PowerShell reads the same shells directly", () => {
  const ROWS = [
    ["fish -c", (p) => `fish -c ${psQuote(p)}`],
    ["fish -C", (p) => `fish -C ${psQuote(p)}`],
    ["fish --command", (p) => `fish --command ${psQuote(p)}`],
    ["tcsh -c", (p) => `tcsh -c ${psQuote(p)}`],
    ["csh -f -c", (p) => `csh -f -c ${psQuote(p)}`],
    ["mksh first operand", (p) => `mksh ${psQuote(p)}`],
    ["yash --cmdline", (p) => `yash --cmdline ${psQuote(p)}`],
    ["yash -o cmdline", (p) => `yash -o cmdline ${psQuote(p)}`],
    ["busybox sh -c", (p) => `busybox sh -c ${psQuote(p)}`],
    ["busybox direct", (p) => `busybox ${p}`],
    ["bash.exe -c", (p) => `bash.exe -c ${psQuote(p)}`],
    [
      "a Windows path to bash.exe",
      (p) => `C:\\Git\\bin\\bash.exe -c ${psQuote(p)}`,
    ],
    ["su -c", (p) => `su -c ${psQuote(p)} root`],
    ["runuser -c", (p) => `runuser -c ${psQuote(p)} user`],
    ["script -qc", (p) => `script -qc ${psQuote(p)} /dev/null`],
    ["a word after the command", (p) => `fish -c ${psQuote(p)} extra`],
    [
      "an ask before the shell",
      (p) => `bash -lc ${psQuote(ASKING)}; fish -c ${psQuote(p)}`,
    ],
  ];
  for (const [name, build] of ROWS) {
    test(`${name} is denied over every payload`, () => {
      for (const [what, payload] of PAYLOADS) {
        assert.equal(powershell(build(payload)), "deny", what);
      }
    });
  }
});

describe("every program extension names the shell as well as .exe does", () => {
  const NAMES = [
    "bash.cmd",
    "sh.bat",
    "bash.ps1",
    "bash.com",
    "bash.exe",
    "BASH.CMD",
    String.raw`C:\tools\bash.cmd`,
    String.raw`C:\tools\sh.bat`,
  ];
  for (const name of NAMES) {
    for (const [payloadName, payload] of PAYLOADS) {
      test(`${name} -lc around ${payloadName} on PowerShell`, () => {
        assert.equal(powershell(`${name} -lc ${psQuote(payload)}`), "deny");
      });
      test(`& ${name} -c around ${payloadName} on PowerShell`, () => {
        assert.equal(powershell(`& ${name} -c ${psQuote(payload)}`), "deny");
      });
    }
  }
  for (const name of NAMES.filter((word) => !word.includes("\\"))) {
    for (const [payloadName, payload] of PAYLOADS) {
      for (const [harness, run] of HARNESSES) {
        test(`${name} -c around ${payloadName} on ${harness}`, () => {
          assert.equal(run(`${name} -c ${quoteSingle(payload)}`), "deny");
        });
      }
    }
  }
});

describe("everyday shell commands keep their verdict", () => {
  const ROWS = [
    ["bash on a script", "bash script.sh", "pass"],
    ["bash.exe on a script", "bash.exe script.sh", "pass"],
    ["fish on a script", "fish config.fish", "pass"],
    ["fish -c with a harmless line", "fish -c 'echo hi'", "pass"],
    [
      "fish --command= with a harmless line",
      "fish --command='echo hi'",
      "pass",
    ],
    ["fish -C with a harmless line", "fish -C 'echo hi'", "pass"],
    ["fish -N", "fish -N config.fish", "pass"],
    [
      "fish --interactive on a script",
      "fish --interactive config.fish",
      "pass",
    ],
    ["fish --version", "fish --version", "pass"],
    ["tcsh on a script", "tcsh -f script.csh", "pass"],
    ["csh on a script", "csh -f script.csh", "pass"],
    ["csh -b on a script", "csh -b script.csh", "pass"],
    ["tcsh -c with a harmless line", "tcsh -c 'echo hi'", "pass"],
    ["csh -fc with a harmless line", "csh -fc 'ls'", "pass"],
    ["busybox ls", "busybox ls", "pass"],
    ["busybox sh on a script", "busybox sh script.sh", "pass"],
    ["busybox sh -c with a harmless line", "busybox sh -c 'echo hi'", "pass"],
    ["busybox --list", "busybox --list", "pass"],
    ["busybox alone", "busybox", "pass"],
    ["toybox ls", "toybox ls", "pass"],
    ["toybox sh -c with a harmless line", "toybox sh -c 'ls'", "pass"],
    ["mksh on a script", "mksh script.sh", "pass"],
    ["oksh on a script", "oksh build.sh", "pass"],
    ["yash on a script", "yash script.sh", "pass"],
    ["yash --cmdline with a harmless line", "yash --cmdline 'echo hi'", "pass"],
    ["yash -o errexit on a script", "yash -o errexit script.sh", "pass"],
    ["ksh93 -c with a harmless line", "ksh93 -c 'true'", "pass"],
    ["su -c with a harmless line", "su -c 'ls' root", "pass"],
    ["su to a user", "su - root", "pass"],
    ["runuser -c with a harmless line", "runuser -c 'ls' user", "pass"],
    ["script -qc with a harmless line", "script -qc 'ls' /dev/null", "pass"],
    ["script to a log", "script -q session.log", "pass"],
    [
      "an unknown busybox option before a harmless applet",
      "busybox -x ls",
      "ask",
    ],
    [
      "an unknown toybox option before a harmless applet",
      "toybox -x ls",
      "ask",
    ],
  ];
  for (const [name, command, expected] of ROWS) {
    for (const [harness, run] of HARNESSES) {
      test(`${name} on ${harness}`, () => {
        assert.equal(run(command), expected);
      });
    }
  }
});

describe("the shell table", () => {
  const NAMES = [
    ["sh", "sh"],
    ["/bin/bash", "bash"],
    ["bash.exe", "bash"],
    ["BASH.EXE", "bash"],
    ["C:\\Program Files\\Git\\bin\\bash.exe", "bash"],
    ["/usr/bin/fish", "fish"],
    ["tcsh", "tcsh"],
    ["su", "su"],
    ["script", "script"],
    ["bash.cmd", "bash"],
    ["sh.bat", "sh"],
    ["bash.ps1", "bash"],
    ["bash.com", "bash"],
    ["C:\\tools\\bash.cmd", "bash"],
    ["busybox", null],
    ["ls", null],
    ["fishy", null],
    ["__proto__", null],
    ["constructor", null],
    ["hasOwnProperty", null],
    ["", null],
  ];
  for (const [token, expected] of NAMES) {
    test(`shellName of ${JSON.stringify(token)}`, () => {
      assert.equal(shellName(token), expected);
    });
  }

  test("every row names a known family", () => {
    const families = new Set(["posix", "csh", "fish", "runner"]);
    for (const [name, row] of Object.entries(SHELL_TABLE)) {
      assert.ok(families.has(row.family), name);
    }
  });

  test("every shell of 0.2.1 and the plan has a row", () => {
    const names = [
      ...["sh", "bash", "zsh", "dash", "ksh", "mksh", "oksh", "loksh"],
      ...["yash", "posh", "ash", "hush", "rbash", "csh", "tcsh", "fish"],
      ...["su", "runuser", "script"],
    ];
    for (const name of names) assert.ok(SHELL_TABLE[name], name);
  });

  test("busybox and toybox are wrapper rows", () => {
    assert.ok(WRAPPERS.busybox);
    assert.ok(WRAPPERS.toybox);
  });
});

describe("the operand walk across shells", () => {
  const ROWS = [
    ["mksh", ["rm -rf ~"], [0], []],
    ["oksh", ["-x", "x"], [1], []],
    ["mksh", ["-T", "1", "x"], [2], []],
    ["loksh", ["--", "x"], [1], []],
    ["mksh", ["-c", "x", "name"], [1], []],
    ["yash", ["--cmdline", "x"], [1], []],
    ["yash", ["--cmd", "x"], [1], []],
    ["yash", ["-o", "cmdline", "x"], [2], []],
    ["yash", ["-ocmdline", "x"], [1], []],
    ["yash", ["-o", "errexit", "x"], [], []],
    ["yash", ["script.sh"], [], []],
    ["tcsh", ["-c", "x"], [1], []],
    ["tcsh", ["-f", "script.csh"], [], []],
    ["csh", ["-fc", "x"], [1], []],
    ["csh", ["-b", "-c", "x"], [2], []],
    ["tcsh", ["-b", "x"], [], []],
    ["fish", ["-c", "x"], [1], []],
    ["fish", ["-ic", "x"], [1], []],
    ["fish", ["-C", "x", "y"], [1], []],
    ["fish", ["-N", "-C", "x"], [2], []],
    ["fish", ["--command", "x"], [1], []],
    ["fish", ["--init-command", "x"], [1], []],
    ["fish", ["--comm", "x"], [1], []],
    ["fish", ["--co"], [], []],
    ["fish", ["-c"], [], []],
    ["fish", ["-cx"], [], [{ at: 0, text: "x" }]],
    ["fish", ["-Cx"], [], [{ at: 0, text: "x" }]],
    ["fish", ["--command=x"], [], [{ at: 0, text: "x" }]],
    ["fish", ["--init=x y"], [], [{ at: 0, text: "x y" }]],
    ["fish", ["--command="], [], [{ at: 0, text: "" }]],
    ["fish", ["config.fish"], [], []],
    ["fish", ["--interactive", "config.fish"], [], []],
    ["fish", ["--login", "config.fish"], [], []],
    ["fish", ["--no-config", "-d", "x"], [], []],
    ["su", ["-c", "x", "root"], [1], []],
    ["su", ["root", "-c", "x"], [2], []],
    ["su", ["-lc", "x"], [1], []],
    ["su", ["--command=x"], [], [{ at: 0, text: "x" }]],
    ["su", ["--session-command", "x"], [1], []],
    ["su", ["-C", "x"], [1], []],
    ["su", ["-", "root"], [], []],
    ["runuser", ["-c", "x", "u"], [1], []],
    ["runuser", ["-u", "u", "ls"], [], []],
    ["script", ["-qc", "x", "/dev/null"], [1], []],
    ["script", ["--command=x"], [], [{ at: 0, text: "x" }]],
    ["script", ["-q", "log"], [], []],
    ["script", ["-C", "x"], [], []],
  ];
  for (const [shellName, args, operands, inline] of ROWS) {
    test(`${shellName} ${JSON.stringify(args)}`, () => {
      assert.deepEqual(commandOperands(args, shellName), operands);
      assert.deepEqual(inlineCommands(args, shellName), inline);
    });
  }

  test("an unknown shell name reads like plain sh", () => {
    assert.deepEqual(commandOperands(["-c", "x"], "nope"), [1]);
    assert.deepEqual(commandOperands(["x"], "__proto__"), []);
  });
});

describe("the new scans stay linear", () => {
  const repeated = (token) => (size) => Array(size).fill(token);
  const ROWS = [
    ["fish", "a long cluster", (size) => [`-${"a".repeat(size)}c`, "x"]],
    ["fish", "a long cluster with no c", (size) => [`-${"a".repeat(size)}`]],
    ["fish", "a long -ccc token", (size) => [`-${"c".repeat(size)}`, "x"]],
    ["fish", "a long long option", (size) => [`--${"c".repeat(size)}=x`]],
    [
      "fish",
      "a long inline command",
      (size) => [`--command=${"a".repeat(size)}`],
    ],
    ["fish", "many options", repeated("-N")],
    ["fish", "many command flags", repeated("-c")],
    ["fish", "many inline commands", repeated("-cx")],
    ["su", "a long cluster", (size) => [`-${"l".repeat(size)}c`, "x"]],
    ["su", "many command flags", repeated("--command")],
    ["su", "many roots", repeated("root")],
    ["script", "many command flags", repeated("-qc")],
    ["yash", "many cmdline flags", repeated("--cmdline")],
    ["yash", "many option names", repeated("-o")],
    ["tcsh", "many options", repeated("-f")],
    ["tcsh", "many break flags", repeated("-b")],
    ["tcsh", "a long cluster", (size) => [`-${"f".repeat(size)}c`, "x"]],
    ["mksh", "many redirects", repeated("2>")],
    ["oksh", "many options", repeated("-x")],
  ];
  for (const [name, label, build] of ROWS) {
    test(`${name}: ${label} grows linearly`, () => {
      assertLinear((size) => {
        const args = build(size);
        return () => {
          commandOperands(args, name);
          inlineCommands(args, name);
        };
      });
    });
  }
});

describe("spawned hook", () => {
  const SPAWNED = [
    ["fish -c", "fish -c 'rm -rf ~'", "deny"],
    ["fish --command=", "fish --command='git push -f origin main'", "deny"],
    ["fish -C", "fish -C 'rm -rf ~'", "deny"],
    ["tcsh -c", "tcsh -c 'rm -rf ~'", "deny"],
    ["csh -f -c", "csh -f -c 'git push -f origin main'", "deny"],
    ["mksh first operand", "mksh 'rm -rf ~'", "deny"],
    ["oksh -x then the operand", "oksh -x 'git push -f origin main'", "deny"],
    ["yash --cmdline", "yash --cmdline 'rm -rf ~'", "deny"],
    ["yash -o cmdline", "yash -o cmdline 'rm -rf ~'", "deny"],
    ["busybox sh -c", "busybox sh -c 'rm -rf ~'", "deny"],
    ["busybox direct", "busybox rm -rf ~", "deny"],
    ["toybox sh -c", "toybox sh -c 'git push -f origin main'", "deny"],
    ["bash.exe -c", "bash.exe -c 'rm -rf ~'", "deny"],
    ["bash.cmd -c", "bash.cmd -c 'rm -rf ~'", "deny"],
    ["sh.bat -c", "sh.bat -c 'git push -f origin main'", "deny"],
    ["bash.ps1 -c", "bash.ps1 -c 'rm -rf ~'", "deny"],
    ["bash.com -c", "bash.com -c 'rm -rf ~'", "deny"],
    ["su -c", "su -c 'rm -rf ~' root", "deny"],
    ["runuser -c", "runuser -c 'git push -f origin main' user", "deny"],
    ["script -qc", "script -qc 'rm -rf ~' /dev/null", "deny"],
    ["script --command=", "script --command='rm -rf ~' /dev/null", "deny"],
    ["six nested fish", nest("fish -c", "rm -rf ~", 6), "ask"],
    ["an ask before fish", `${ASKING}; fish -c 'rm -rf ~'`, "deny"],
    [
      "five thousand command flags before a payload",
      `su ${"-c a ".repeat(5000)}-c 'rm -rf ~'`,
      "ask",
    ],
    [
      "five thousand nested busybox words",
      `${"busybox ".repeat(5000)}rm -rf ~`,
      "ask",
    ],
    [
      "a long cluster of c letters before a payload",
      `fish -${"c".repeat(30000)} x; rm -rf ~`,
      "deny",
    ],
  ];
  spawnedCases(world, SPAWNED);
});
