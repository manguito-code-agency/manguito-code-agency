import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  cmdParts,
  cmdScripts,
  cmdTokens,
  readCmd,
} from "../../payload/core/lib/hooks/guard-cmd.mjs";
import { createPowerShellChecker } from "../../payload/core/lib/hooks/guard-powershell.mjs";
import { nativeHome } from "../../payload/core/lib/hooks/msys-paths.mjs";
import { wildcardBase } from "../../payload/core/lib/hooks/paths.mjs";
import { programName } from "../../payload/core/lib/hooks/wrappers.mjs";
import {
  BASH_DEVICES,
  makeConfirmingChecker,
} from "../helpers/confirming-checker.mjs";
import { guardDriver, makeHookWorld } from "../helpers/hooks-fixture.mjs";
import { assertLinear } from "../helpers/linear-time.mjs";
import {
  SPAWNED_PATHS,
  assertSpawnedDecision,
} from "../helpers/spawned-guard.mjs";

const world = makeHookWorld();
after(() => world.cleanup());
const ws = world.workspace;
const home = world.home;
const kit = `${ws}/.agents/kit.json`;
const { shell, powershell, antigravity } = guardDriver(world);

const HARNESSES = [
  ["Claude bash", (command) => shell(command)],
  ["Claude PowerShell", (command) => powershell(command)],
  ["Antigravity", (command) => antigravity(command)],
];

const PAYLOADS = [
  ["a home delete", "rm -rf ~"],
  ["a force push to main", "git push -f origin main"],
  ["a kit write through touch", `touch ${kit}`],
  ["a kit delete", `del ${kit}`],
  ["a home removal", `rd /s /q ${home}`],
];

const inCmd = (prefix) => (payload) => `${prefix} "${payload}"`;

const DENIED_SHAPES = [
  ["cmd /c", inCmd("cmd /c")],
  ["cmd.exe /c", inCmd("cmd.exe /c")],
  ["cmd //c", inCmd("cmd //c")],
  ["cmd /k", inCmd("cmd /k")],
  ["cmd //k", inCmd("cmd //k")],
  ["an upper-case cmd", inCmd("CMD.EXE /C")],
  ["cmd with /d /s", inCmd("cmd /d /s /c")],
  ["cmd /r", inCmd("cmd /r")],
  ["cmd /R", inCmd("cmd /R")],
  ["glued /q/c", inCmd("cmd /q/c")],
  ["glued /d/c", inCmd("cmd /d/c")],
  ["glued /d/s/c", inCmd("cmd /d/s/c")],
  ["a valued switch glued to /c", inCmd("cmd /e:on/c")],
  ["a path to cmd", inCmd("C:/Windows/System32/cmd.exe /c")],
  ["a harmless part first", (p) => `cmd /c "dir & ${p}"`],
  ["a harmless part after", (p) => `cmd /c "${p} & dir"`],
  ["an and chain", (p) => `cmd /c "${p} && dir"`],
  ["a pipe", (p) => `cmd /c "dir | ${p}"`],
  ["a variable path before", (p) => `cmd /c "rd /s /q %X% & ${p}"`],
  ["an unreadable part before", (p) => `cmd /c "if exist x del x & ${p}"`],
  ["a redirect before", (p) => `cmd /c "echo x > NUL & ${p}"`],
  ["a nested cmd", (p) => `cmd /c "cmd /c ${p}"`],
  ["a backslash word before /c", inCmd("cmd \\kill /c")],
  ["a backslash switch before /c", inCmd("cmd /x\\kill /c")],
  ["a valued backslash switch before /c", inCmd("cmd /e:on\\k /c")],
  ["a backslash c before /c", inCmd("cmd.exe \\c /c")],
  ["a quoted switch before /c", inCmd("cmd '/k x' /c")],
  ["a quoted backslash switch before /c", inCmd("cmd '/x\\kill' /c")],
  ["a command inside the quoted switch word", (p) => `cmd '/c ${p}'`],
  ["a harmless command before", (p) => `echo hi; cmd /c "${p}"`],
];

describe("cmd /c is read part by part", () => {
  for (const [shape, build] of DENIED_SHAPES) {
    for (const [payloadName, payload] of PAYLOADS) {
      for (const [harness, run] of HARNESSES) {
        test(`${shape} around ${payloadName} on ${harness}`, () => {
          assert.equal(run(build(payload)), "deny");
        });
      }
    }
  }
});

describe("a builtin glued to its switches is split as cmd splits it", () => {
  const ROWS = [
    ["rd/s/q", `cmd /c "rd/s/q ${home}"`],
    ["rd,/s,/q,", `cmd /c "rd,/s,/q,${home}"`],
    ["rd=/s=/q=", `cmd /c "rd=/s=/q=${home}"`],
    ["rd;/s;/q;", `cmd /c "rd;/s;/q;${home}"`],
    ["rmdir/s/q", `cmd /c "rmdir/s/q ${home}"`],
    ["del/q", `cmd /c "del/q ${kit}"`],
    ["a part after a harmless one", `cmd /c "dir & rd/s/q ${home}"`],
    ["a switch glued to /c", `cmd /q/c "rd/s/q ${home}"`],
    ["without quotes", `cmd /c rd/s/q ${home}`],
    ["a comma before the path", `cmd /c "rd /s /q,${home}"`],
    ["an equals sign before the path", `cmd /c "rd /s /q =${home}"`],
    ["a comma before a kit file", `cmd /c "del /q,${kit}"`],
    ["a semicolon before a kit file", `cmd /c "del /q;${kit}"`],
    ["a move source glued by a comma", `cmd /c "move /y,${kit} x"`],
    ["a rename source glued by a comma", `cmd /c ren ${ws}/.agents/core,x`],
    [
      "a rename source glued by an equals sign",
      `cmd /c ren ${ws}/.agents/core=x`,
    ],
    ["a rename of a kit file glued by a comma", `cmd /c ren ${kit},x`],
    ["a second switch word", `cmd /c /c rd /s /q ${home}`],
  ];
  for (const [name, command] of ROWS) {
    for (const [harness, run] of HARNESSES) {
      test(`${name} on ${harness}`, () => {
        assert.equal(run(command), "deny");
      });
    }
  }
});

describe("cmd /c around bash is read through the bash checker", () => {
  for (const [payloadName, payload] of PAYLOADS.slice(0, 3)) {
    for (const [harness, run] of HARNESSES) {
      test(`bash -c around ${payloadName} on ${harness}`, () => {
        assert.equal(run(`cmd /c "bash -c '${payload}'"`), "deny");
      });
    }
  }
});

describe("cmd /c gives bash back the quotes it was handed", () => {
  const ROWS = [
    ["bash -c around a delete", 'cmd /c bash -c "rm -rf ~"'],
    ["sh -c around a root delete", 'cmd /c sh -c "rm -rf /"'],
    ["bash -c around a force push", 'cmd /c bash -c "git push -f origin main"'],
  ];
  for (const [name, command] of ROWS) {
    for (const [harness, run] of HARNESSES) {
      test(`${name} on ${harness}`, () => {
        assert.equal(run(command), "deny");
      });
    }
  }
});

const EVERYDAY = [
  ["a bare dir", "cmd /c dir", "pass"],
  ["no command", "cmd", "pass"],
  ["chained harmless parts", 'cmd /c "dir & echo hi"', "pass"],
  ["an apostrophe", `cmd /c "echo it's"`, "pass"],
  ["a git read", 'cmd /c "git status"', "pass"],
  ["a push to a topic branch", 'cmd /c "git push origin dev"', "pass"],
  ["a pipe", 'cmd /c "type a.txt | findstr x"', "pass"],
  ["cmd //c", 'cmd //c "dir C:/Users"', "pass"],
  ["a variable path", `cmd /c "rd /s /q %TEMP%/x"`, "ask"],
  ["an if block", 'cmd /c "if exist x del x"', "ask"],
  ["a grouped command", 'cmd /c "(del x)"', "ask"],
  ["a name glued by a comma", 'cmd /c "echo,hi"', "ask"],
  ["a switch glued to a harmless builtin", 'cmd /c "dir/b"', "pass"],
  ["cmd /r with a harmless command", "cmd /r dir", "pass"],
  ["glued switches with a harmless command", "cmd /q/c dir", "pass"],
  ["an escape", 'cmd /c "r^d /s x"', "ask"],
  ["a harmless part after a variable one", 'cmd /c "rd %X% & dir"', "ask"],
  ["a nested cmd", 'cmd /c "cmd /c dir"', "ask"],
  ["a removal inside the home", `cmd /c "rd /s /q ${home}/x"`, "pass"],
  ["a quoted harmless bash script", 'cmd /c bash -c "echo hi"', "pass"],
];

describe("everyday cmd commands keep their verdict", () => {
  for (const [name, command, expected] of EVERYDAY) {
    for (const [harness, run] of HARNESSES) {
      test(`${name} on ${harness}`, () => {
        assert.equal(run(command), expected);
      });
    }
  }
});

describe("the hook world's home is the home the guard protects", () => {
  const profile = ["C:", "Users", "runner"].join("\\");
  const msys = ["", "c", "Users", "runner"].join("/");
  const runners = [
    ["a Windows profile", { USERPROFILE: profile }],
    [
      "a Windows profile and an MSYS home",
      { USERPROFILE: profile, HOME: msys },
    ],
    ["an MSYS home only", { HOME: msys }],
    ["nothing", {}],
  ];
  for (const platform of ["win32", "linux", "darwin"]) {
    for (const [name, runner] of runners) {
      test(`${platform} with ${name}`, () => {
        assert.equal(nativeHome({ ...runner, ...world.env }, platform), home);
      });
    }
  }
});

describe("a cmd part that needs confirming never ends the scan", () => {
  const { workspace, kit: confirmKit, check } = makeConfirmingChecker();
  const payloads = [
    ["a home delete", "rm -rf ~"],
    ["a force push to main", "git push -f origin main"],
    ["a kit delete", `del ${confirmKit}`],
    ["a kit write", `touch ${confirmKit}`],
  ];
  for (const dialect of ["bash", "powershell"]) {
    for (const [deviceName, device] of BASH_DEVICES) {
      for (const [payloadName, payload] of payloads) {
        test(`${dialect}: ${deviceName} in a delete before ${payloadName}`, () => {
          const command = `cmd /c 'del ${device} & ${payload}'`;
          assert.equal(check(command, workspace, dialect)?.action, "block");
        });
        test(`${dialect}: ${deviceName} in a redirect before ${payloadName}`, () => {
          const command = `cmd /c 'echo x > ${device} & ${payload}'`;
          assert.equal(check(command, workspace, dialect)?.action, "block");
        });
      }
      test(`${dialect}: ${deviceName} in a delete alone asks`, () => {
        const command = `cmd /c 'del ${device}'`;
        assert.equal(check(command, workspace, dialect)?.action, "ask");
      });
    }
  }
});

describe("the cmd reader", () => {
  const tokens = [
    ["plain words", "a b", ["a", "b"]],
    ["a quoted phrase", 'a "b c" d', ["a", "b c", "d"]],
    ["quotes inside a word", 'a"b c"d', ["ab cd"]],
    ["an empty pair", 'a ""', ["a", ""]],
    ["an unterminated quote", 'a "b c', ["a", "b", "c"]],
    ["a quote after a word", '"a b"c "d', ["a bc", "d"]],
    ["tabs", "a\tb", ["a", "b"]],
    ["nothing", "   ", []],
  ];
  for (const [name, input, expected] of tokens) {
    test(`tokens: ${name}`, () => {
      assert.deepEqual(cmdTokens(input), expected);
    });
  }

  const commands = [
    ["/c", ["/c", "dir"], ["dir"]],
    ["/C", ["/C", "git", "push"], ["git push"]],
    ["//c", ["//c", "a b"], ["a b", '"a b"']],
    ["/k", ["/k", "x"], ["x"]],
    ["//K", ["//K", "x"], ["x"]],
    ["switches before", ["/d", "/s", "/c", "x"], ["x"]],
    ["a glued command", ["/crm", "-rf", "~"], ["rm -rf ~"]],
    ["/r", ["/r", "dir"], ["dir"]],
    ["/R", ["/R", "dir"], ["dir"]],
    ["glued switches /q/c", ["/q/c", "dir"], ["dir"]],
    ["glued switches /d/c", ["/d/c", "dir x"], ["dir x", '"dir x"']],
    ["glued switches /q/r", ["/q/r", "dir"], ["dir"]],
    ["a valued switch before", ["/e:on", "/c", "x"], ["x"]],
    ["a valued switch glued before", ["/e:on/c", "x"], ["x"]],
    ["a switch that runs nothing", ["/s", "/q"], []],
    ["a plain word", ["dir", "c:/x/c.txt"], []],
    ["a backslash word before the switch", ["\\kill", "/c", "x"], ["x"]],
    ["a backslash switch before the switch", ["/x\\kill", "/c", "x"], ["x"]],
    ["a valued backslash switch", ["/e:on\\k", "/c", "x"], ["x"]],
    ["a backslash c", ["\\c", "/c", "x"], ["x"]],
    ["no command after", ["/c"], [""]],
    ["no switch", ["/q", "dir"], []],
    ["no arguments", [], []],
    ["a spaced word after a switch", ["/k x", "/c", "y"], [" x /c y", "y"]],
    ["a switch after a switch", ["/c", "/c", "y"], ["/c y", "y"]],
    ["a spaced word alone", ["/c rd x"], [" rd x"]],
    [
      "a spaced word is wrapped again",
      ["/c", "bash", "-c", "rm -rf ~"],
      ["bash -c rm -rf ~", 'bash -c "rm -rf ~"'],
    ],
  ];
  for (const [name, args, expected] of commands) {
    test(`command: ${name}`, () => {
      assert.deepEqual([...cmdScripts(args)], expected);
    });
  }

  const programs = [
    ["a bare name", "git", "git"],
    ["an extension", "git.exe", "git"],
    ["a windows path", "C:\\Git\\cmd\\GIT.EXE", "git"],
    ["a slash path", "C:/Git/cmd/rm.exe", "rm"],
  ];
  for (const [name, input, expected] of programs) {
    test(`program: ${name}`, () => {
      assert.equal(programName(input), expected);
    });
  }

  test("parts split on every cmd separator", () => {
    assert.deepEqual(cmdParts("a & b && c || d | e\nf\r\n& "), [
      "a ",
      " b ",
      " c ",
      " d ",
      " e",
      "f",
    ]);
  });

  const reads = [
    ["a plain removal", "rd /s /q x", 1, false],
    ["a redirect and a delete", "del a > b", 2, false],
    ["a grouped command", "(del x)", 0, true],
    ["an echo-off delete", "@del x", 1, false],
    ["an escape", "r^d x", 0, true],
    ["a launcher", "if a del x", 0, true],
    ["a variable command", "%A% x", 0, true],
    ["an unreadable part then a delete", "if a del x & del y", 1, true],
    ["an escape then a delete", "r^d x & del y", 1, true],
    ["a variable then a delete", "%A% & del y", 1, true],
    ["harmless parts", "dir & echo hi", 0, false],
    ["a builtin glued to its switches", "rd/s/q x", 2, false],
    ["a builtin glued by commas", "rd,/s,/q,x", 2, false],
    ["a builtin glued by equals signs", "rd=/s=/q=x", 2, false],
    ["a rename glued by a comma", "ren a,b", 2, false],
    ["a builtin glued to one switch", "del/q x", 1, false],
    ["a glued launcher", "for/f %i in (a) do x", 0, true],
    ["an unknown name glued by a comma", "echo,hi", 0, true],
    ["an unknown name glued by an equals sign", "x=1", 0, true],
    ["a slash path to a handler", "C:/Windows/System32/rd.exe /s x", 1, false],
    ["a plain switch word", "dir/b", 0, false],
  ];
  for (const [name, script, count, unreadable] of reads) {
    test(`read: ${name}`, () => {
      const read = readCmd(script);
      assert.equal(read.specs.length, count);
      assert.equal(read.unreadable, unreadable);
    });
  }
});

describe("a device-prefixed write reaches the writer check", () => {
  const checked = [];
  const result = (action, message) => ({ action, message });
  const { check } = createPowerShellChecker({
    ctx: { homedir: "/h" },
    result,
    readOnlyReason: (abs) => {
      checked.push(abs);
      return abs.endsWith("kit.json") ? "the kit file is read-only" : null;
    },
    absolute: (_cwd, text) => text,
    removalDenied: () => false,
    kitFolderReason: () => null,
    checkGit: () => null,
    checkDownloads: () => null,
    tick: () => {},
    settle: (run) => run(),
    withPhantom: (_flag, run) => run(),
    floor: () => false,
    keywords: () => false,
    bash: () => null,
    count: () => {},
  });
  const FORMS = [
    ["extended", String.raw`\\?\C:\ws\.agents\kit.json`],
    ["device", String.raw`\\.\C:\ws\.agents\kit.json`],
    ["extended with slashes", "//?/C:/ws/.agents/kit.json"],
    ["device with slashes", "//./C:/ws/.agents/kit.json"],
  ];
  const WRITERS = [
    ["Set-Content", (path) => `Set-Content -Path '${path}' -Value x`],
    ["Add-Content", (path) => `Add-Content '${path}' x`],
    ["a redirect", (path) => `echo x > '${path}'`],
    ["Remove-Item", (path) => `Remove-Item '${path}'`],
    ["cmd del", (path) => `cmd /c "del ${path}"`],
  ];
  for (const [formName, path] of FORMS) {
    for (const [writer, build] of WRITERS) {
      test(`${writer} on an ${formName} kit path is blocked`, () => {
        checked.length = 0;
        assert.equal(check(build(path), "/w")?.action, "block");
        assert.ok(checked.includes(path), checked.join(", "));
      });
    }
  }
});

describe("the cmd reader stays linear", () => {
  const big = (size) => "a".repeat(size);
  const rows = [
    ["one long token", (size) => () => cmdTokens(big(size))],
    ["many quoted words", (size) => () => cmdTokens('"a" '.repeat(size / 4))],
    [
      "many unterminated quotes",
      (size) => () => cmdTokens('a "b '.repeat(size / 5)),
    ],
    ["many empty pairs", (size) => () => cmdTokens('""'.repeat(size / 2))],
    ["many words", (size) => () => cmdTokens("a ".repeat(size / 2))],
    ["many parts", (size) => () => cmdParts("a & ".repeat(size / 4))],
    ["a long part", (size) => () => cmdParts(big(size))],
    ["many deletes", (size) => () => readCmd("del a & ".repeat(size / 8))],
    ["a long command word", (size) => () => readCmd(`${big(size)}.exe x`)],
    ["a long program path", (size) => () => programName(`${big(size)}\\x.exe`)],
    [
      "many switches",
      (size) => () => [...cmdScripts(Array(size / 2).fill("/q"))],
    ],
    [
      "a long run of glued switches",
      (size) => () => [...cmdScripts(["/q".repeat(size / 2)])],
    ],
    [
      "a long run of valued switches",
      (size) => () => [...cmdScripts([`${"/e:".repeat(size / 3)}x`])],
    ],
    [
      "a long glued builtin",
      (size) => () => readCmd(`rd${"/s".repeat(size / 2)} x`),
    ],
    [
      "a long glued builtin with separators",
      (size) => () => readCmd(`rd${",/s".repeat(size / 3)} x`),
    ],
    ["a long unknown glued name", (size) => () => readCmd(`${big(size)},x y`)],
    [
      "a long glued command",
      (size) => () => [...cmdScripts([`/c${big(size)}`, "x"])],
    ],
    [
      "a long device path with a star",
      (size) => () => wildcardBase(`\\\\?\\C:\\${big(size)}\\*`),
    ],
    [
      "many separators after a device prefix",
      (size) => () => wildcardBase(`//?/${"a/".repeat(size / 2)}*`),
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
    [
      "cmd /c around a force push",
      'cmd /c "git push --force origin main"',
      "deny",
    ],
    ["cmd /c around a home delete", 'cmd /c "rm -rf ~"', "deny"],
    ["cmd //c around a home delete", 'cmd //c "rm -rf ~"', "deny"],
    ["cmd /r around a home removal", `cmd /r rd /s /q ${home}`, "deny"],
    ["cmd /q/c around a home removal", `cmd /q/c rd /s /q ${home}`, "deny"],
    ["a glued rd around a home removal", `cmd /c rd/s/q ${home}`, "deny"],
    ["a glued del around a kit file", `cmd /c del/q ${kit}`, "deny"],
    ["a comma glued name alone", 'cmd /c "echo,hi"', "ask"],
    [
      "cmd.exe /c around a home removal",
      `cmd.exe /c "rd /s /q ${home}"`,
      "deny",
    ],
    [
      "a variable removal then a kit delete",
      `cmd /c "rd /s /q %X% & del ${kit}"`,
      "deny",
    ],
    ["a nested cmd around a delete", 'cmd /c "cmd /c rm -rf ~"', "deny"],
    ["a variable removal alone", 'cmd /c "rd /s /q %X%"', "ask"],
    [
      "a thirty thousand character word before a delete",
      `cmd /c "${"a".repeat(30000)} & rm -rf ~"`,
      "deny",
    ],
    [
      "a hundred parts before a delete",
      `cmd /c "${"dir & ".repeat(100)}rm -rf ~"`,
      "deny",
    ],
    [
      "three thousand parts before a delete",
      `cmd /c "${"dir & ".repeat(3000)}rm -rf ~"`,
      "ask",
    ],
  ];
  for (const path of SPAWNED_PATHS) {
    for (const [name, command, expected] of SPAWNED) {
      test(`${path}: ${name} inside the kill budget`, () => {
        assertSpawnedDecision(world, path, command, expected);
      });
    }
  }
});
