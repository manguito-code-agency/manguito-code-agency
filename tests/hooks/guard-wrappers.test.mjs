import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import { stripReadings } from "../../payload/core/lib/hooks/shell.mjs";
import {
  WRAPPERS,
  parseWrapper,
  programName,
} from "../../payload/core/lib/hooks/wrappers.mjs";
import { quoteSingle } from "../../payload/core/lib/guard-check/generate.mjs";
import { guardDriver, makeHookWorld } from "../helpers/hooks-fixture.mjs";
import {
  defineRows,
  harnessesFor,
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

const prefixed = (prefix) => (payload) => `${prefix} ${payload}`;
const SPLIT = (prefix) => (payload) => `${prefix}${quoteSingle(payload)}`;

const DENIED_SHAPES = [
  ["sudo -u", prefixed("sudo -u root")],
  ["sudo with an attached user", prefixed("sudo -uroot")],
  ["sudo --user=", prefixed("sudo --user=root")],
  ["sudo --user value", prefixed("sudo --user root")],
  ["sudo with an abbreviated long option", prefixed("sudo --us root")],
  ["sudo -E", prefixed("sudo -E")],
  ["sudo -n -E as one cluster", prefixed("sudo -nE")],
  ["sudo --", prefixed("sudo --")],
  ["sudo -g then -E", prefixed("sudo -g wheel -E")],
  ["sudo -k", prefixed("sudo -k")],
  ["sudo -D", prefixed(`sudo -D ${ws}/alpha/src`)],
  ["sudo with an assignment", prefixed("sudo FOO=1")],
  ["sudo -s", prefixed("sudo -s")],
  ["sudo -i", prefixed("sudo -i")],
  ["an absolute sudo", prefixed("/usr/bin/sudo")],
  ["sudo.exe", prefixed("sudo.exe -u root")],
  ["a capitalised sudo", prefixed("SUDO -n")],
  ["doas -u", prefixed("doas -u root")],
  ["doas -s", prefixed("doas -s")],
  ["doas -n --", prefixed("doas -n --")],
  ["command -p", prefixed("command -p")],
  ["command --", prefixed("command --")],
  ["time -p", prefixed("time -p")],
  ["time --", prefixed("time -p --")],
  ["time -o", prefixed("/usr/bin/time -o out.txt")],
  ["time --output=", prefixed("time --output=out.txt")],
  ["time -f", prefixed("/usr/bin/time -f %e")],
  ["exec -a", prefixed("exec -a name")],
  ["exec -cl", prefixed("exec -cl")],
  ["nohup --", prefixed("nohup --")],
  ["an absolute nohup", prefixed("/usr/bin/nohup")],
  ["env -u", prefixed("env -u HOME")],
  ["env --unset=", prefixed("env --unset=HOME")],
  ["env -i with an assignment", prefixed("env -i FOO=1")],
  ["env -- with an assignment", prefixed("env -- FOO=1")],
  ["env --ignore-environment", prefixed("env --ignore-environment")],
  ["env - alone", prefixed("env -")],
  ["env -C", prefixed("env -i -C /")],
  ["env --chdir=", prefixed("env --chdir=/")],
  ["an absolute env", prefixed("/usr/bin/env")],
  ["env.exe", prefixed("env.exe")],
  ["env --block-signal", prefixed("env --block-signal")],
  ["env --default-signal=INT", prefixed("env --default-signal=INT")],
  ["env -S", SPLIT("env -S ")],
  ["env -iS", SPLIT("env -iS ")],
  ["env --split-string=", SPLIT("env --split-string=")],
  ["env --split abbreviated", SPLIT("env --spl=")],
  ["an absolute env -S", SPLIT("/usr/bin/env -S ")],
  ["sudo then env -S", SPLIT("sudo -n env -S ")],
  [
    "env -S with the first words outside",
    (p) => `env -S ${quoteSingle("-i")} ${p}`,
  ],
  ["every wrapper stacked", prefixed("sudo -u root env -i nohup time -p exec")],
  ["an unknown sudo option", prefixed("sudo -Z")],
  ["an unknown sudo option with a value", prefixed("sudo -Z value")],
  ["an unknown long sudo option", prefixed("sudo --frobnicate")],
  ["an unknown env option", prefixed("env -Z")],
  ["an unknown nohup option", prefixed("nohup -x")],
  ["nice -n", prefixed("nice -n 5")],
  ["nice -n with an attached value", prefixed("nice -n10")],
  ["nice with a legacy number", prefixed("nice -5")],
  ["nice with a legacy double-dash number", prefixed("nice --5")],
  ["nice --adjustment=", prefixed("nice --adjustment=5")],
  ["nice --adjustment value", prefixed("nice --adjustment 5")],
  ["nice with no option", prefixed("nice")],
  ["an absolute nice", prefixed("/usr/bin/nice -n 5")],
  ["timeout", prefixed("timeout 5")],
  ["timeout with a unit", prefixed("timeout 5s")],
  ["timeout -s", prefixed("timeout -s KILL 5")],
  ["timeout --kill-after=", prefixed("timeout --kill-after=3 5")],
  ["timeout with every flag", prefixed("timeout --foreground -v -p -k 1 5")],
  ["timeout --", prefixed("timeout -- 5")],
  ["stdbuf -oL", prefixed("stdbuf -oL")],
  ["stdbuf with separate values", prefixed("stdbuf -i0 -o L -e 0")],
  ["stdbuf --output=", prefixed("stdbuf --output=L")],
  ["ionice -c", prefixed("ionice -c 3")],
  ["ionice with a level", prefixed("ionice -c2 -n7 -t")],
  ["ionice --class", prefixed("ionice --class 3")],
  ["chrt", prefixed("chrt -f 50")],
  ["chrt --rr", prefixed("chrt --rr 10")],
  ["chrt with deadline values", prefixed("chrt -d -T 1 -P 2 -D 3 0")],
  ["taskset with a mask", prefixed("taskset 0x3")],
  ["taskset -c", prefixed("taskset -c 0-1")],
  ["flock", prefixed(`flock ${ws}/lock`)],
  ["flock with options", prefixed(`flock -w 5 -n -E 9 ${ws}/lock`)],
  ["flock with options after the file", prefixed(`flock ${ws}/lock -n --`)],
  ["flock -c after the file", (p) => `flock ${ws}/lock -c ${quoteSingle(p)}`],
  ["flock -c before the file", (p) => `flock -c ${quoteSingle(p)} ${ws}/lock`],
  ["flock --command=", SPLIT(`flock ${ws}/lock --command=`)],
  ["caffeinate -i", prefixed("caffeinate -i")],
  ["caffeinate with a timeout", prefixed("caffeinate -dimsu -t 60 -w 1")],
  ["unbuffer", prefixed("unbuffer")],
  ["unbuffer -p", prefixed("unbuffer -p")],
  ["watch", prefixed("watch")],
  ["watch with options", prefixed("watch -n 5 -d -t")],
  [
    "watch with long options",
    prefixed("watch --interval=5 --differences=permanent"),
  ],
  ["watch with a quoted command line", (p) => `watch ${quoteSingle(p)}`],
  ["watch -x", prefixed("watch -x")],
  ["xargs", prefixed("xargs -0 -n 1 -P 4 -I{} -r")],
  ["xargs with an attached optional value", prefixed("xargs -i{} -t")],
  ["xargs --", prefixed("xargs --")],
  [
    "every new wrapper stacked",
    prefixed(
      "nice -n 5 timeout 5 stdbuf -oL ionice -c 3 caffeinate -i unbuffer",
    ),
  ],
  ["a wrapper after a leading redirect", prefixed(">/dev/null sudo -u root")],
  [
    "a wrapper after an assignment and a redirect",
    prefixed("x=1 2>&1 sudo -n"),
  ],
  [
    "a wrapper inside a shell",
    (p) => `bash -c ${quoteSingle(`sudo -u root ${p}`)}`,
  ],
  [
    "a wrapper inside a nested shell",
    (p) => `sh -c ${quoteSingle(`bash -c ${quoteSingle(`env -i ${p}`)}`)}`,
  ],
];

describe("every payload is caught behind every wrapper shape and harness", () => {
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

const HARMLESS = [
  ["a plain sudo", "sudo ls", "pass"],
  ["sudo with an option", "sudo -u root ls -la", "pass"],
  ["sudo apt install", "sudo apt-get -y install git", "pass"],
  ["sudo -l", "sudo -l", "pass"],
  ["sudo -v", "sudo -v", "pass"],
  ["sudo -l with a payload name", "sudo -l rm", "pass"],
  ["sudo -k alone", "sudo -k", "pass"],
  ["sudoedit a project file", `sudoedit ${ws}/alpha/a.txt`, "pass"],
  ["sudoedit -V", "sudoedit -V", "pass"],
  ["sudo -D", `sudo -D ${ws}/alpha/src ls`, "pass"],
  ["doas", "doas -u root ls", "pass"],
  ["command -v", "command -v rm", "pass"],
  ["command -V", "command -V git", "pass"],
  ["command -p", "command -p ls", "pass"],
  ["time", "time pnpm test", "pass"],
  ["time -p", "time -p ls", "pass"],
  ["time -o to a free file", "/usr/bin/time -o out.txt ls", "pass"],
  ["exec", "exec node server.js", "pass"],
  ["exec with a redirect", "exec >/dev/null", "pass"],
  ["exec with a descriptor", "exec 3>&1", "pass"],
  ["nohup", "nohup pnpm dev > dev.log 2>&1 &", "pass"],
  ["env with assignments", "env NODE_ENV=production pnpm build", "pass"],
  ["env -i", "env -i ls", "pass"],
  ["env -S with a harmless line", "env -S 'ls -la'", "pass"],
  ["env -S with a blank string", "env -S '' ls", "pass"],
  ["env alone", "env", "pass"],
  ["every wrapper stacked", "sudo -E env FOO=1 nohup time -p ls", "pass"],
  ["an unknown sudo option before a harmless command", "sudo -Z ls", "ask"],
  ["an unknown sudo option alone", "sudo -Z", "ask"],
  ["an unknown env option before a harmless command", "env -Z ls", "ask"],
  ["an unknown nohup option", "nohup -x ls", "ask"],
  ["an ambiguous long option", "sudo --c ls", "ask"],
  ["nice -n", "nice -n 5 ls", "pass"],
  ["nice with a legacy number", "nice -5 pnpm test", "pass"],
  ["nice --adjustment=", "nice --adjustment=5 ls", "pass"],
  ["nice alone", "nice", "pass"],
  ["nice --version", "nice --version", "pass"],
  ["timeout", "timeout 5 pnpm test", "pass"],
  ["timeout with its options", "timeout -s KILL -k 3 10s ls", "pass"],
  ["timeout --help", "timeout --help", "pass"],
  ["timeout with only a duration", "timeout 5", "pass"],
  ["stdbuf", "stdbuf -oL ls", "pass"],
  ["ionice", "ionice -c 3 ls", "pass"],
  ["ionice on a process", "ionice -p 1234", "pass"],
  ["chrt", "chrt -f 50 ls", "pass"],
  ["chrt on a process", "chrt -p 1234", "pass"],
  ["chrt -m", "chrt -m", "pass"],
  ["taskset", "taskset -c 0 ls", "pass"],
  ["taskset on a process", "taskset -cp 0 1234", "pass"],
  ["flock", "flock lock ls", "pass"],
  ["flock -c", "flock lock -c 'ls -la'", "pass"],
  ["flock on a descriptor", "flock -n 9", "pass"],
  ["caffeinate", "caffeinate -i pnpm build", "pass"],
  ["caffeinate with only a timeout", "caffeinate -t 5", "pass"],
  ["unbuffer", "unbuffer ls", "pass"],
  ["watch", "watch -n 5 ls", "pass"],
  ["watch with a quoted command line", "watch 'ls -la | wc -l'", "pass"],
  ["watch -d", "watch -d ls", "pass"],
  ["xargs with a harmless command", "find . -name x | xargs grep y", "pass"],
  ["xargs alone", "xargs", "pass"],
  ["xargs with its options", "xargs -0 -n 1 -P 4 echo", "pass"],
  ["xargs sed without in-place", "xargs sed s/a/b/", "pass"],
  ["an unknown nice option", "nice -Z ls", "ask"],
  ["an unknown timeout option", "timeout -Z 5 ls", "ask"],
  ["an unknown stdbuf option", "stdbuf -Z ls", "ask"],
  ["an unknown ionice option", "ionice -Z ls", "ask"],
  ["an unknown chrt option", "chrt -Z 5 ls", "ask"],
  ["an unknown taskset option", "taskset -Z 1 ls", "ask"],
  ["an unknown flock option", "flock -Z lock ls", "ask"],
  ["an unknown caffeinate option", "caffeinate -Z ls", "ask"],
  ["an unknown unbuffer option", "unbuffer -Z ls", "ask"],
  ["an unknown watch option", "watch -Z ls", "ask"],
  ["an unknown xargs option", "xargs -Z ls", "ask"],
  ["xargs feeding rm", "xargs rm -rf", "ask"],
  ["xargs feeding rm by a replace string", "xargs -I{} rm {}", "ask"],
  ["xargs feeding rm by an attached replace string", "xargs -i{} rm {}", "ask"],
  ["xargs feeding cp", "xargs -I{} cp {} out", "ask"],
  ["xargs feeding touch", "xargs touch", "ask"],
  ["xargs feeding mv", "xargs mv -t out", "ask"],
  ["xargs feeding an in-place sed", "xargs sed -i s/a/b/", "ask"],
  ["xargs feeding rm through nice", "xargs nice -n 5 rm", "ask"],
  ["xargs feeding rm through timeout", "xargs timeout 5 rm", "ask"],
  ["xargs feeding rm through sudo", "xargs sudo -n rm", "ask"],
  ["xargs behind nice", "nice xargs rm", "ask"],
  ["xargs behind find", "find . | xargs -0 -n1 touch", "ask"],
];

describe("everyday wrapper commands keep their verdict", () => {
  for (const [name, command, expected] of HARMLESS) {
    for (const [harness, run] of HARNESSES) {
      test(`${name} on ${harness}`, () => {
        assert.equal(run(command), expected);
      });
    }
  }
});

describe("the program name is matched without its case or extension", () => {
  const ROWS = [
    ["an upper-case rm", "RM -rf ~"],
    ["rm.exe", "rm.exe -rf ~"],
    ["touch.exe on a kit file", `touch.exe ${ws}/.agents/kit.json`],
    ["git.exe pushing to main", "git.exe push -f origin main"],
    ["an upper-case git", "GIT push -f origin main"],
    ["a mixed-case path to rm", "/bin/Rm.EXE -rf ~"],
  ];
  for (const [name, command] of ROWS) {
    for (const [harness, run] of HARNESSES) {
      test(`${name} on ${harness}`, () => {
        assert.equal(run(command), "deny");
      });
    }
  }
});

describe("the wrapped command's folder follows the wrapper", () => {
  const alpha = `${ws}/alpha`;
  const src = `${ws}/alpha/src`;
  const ROWS = [
    ["no wrapper at the workspace root", "rm -rf .", "deny"],
    ["sudo -D into the repository root", `sudo -D ${alpha} rm -rf .`, "deny"],
    ["sudo -D into a source folder", `sudo -D ${src} rm -rf .`, "pass"],
    ["sudo -D with the path attached", `sudo -D${src} rm -rf .`, "pass"],
    ["sudo --chdir=", `sudo --chdir=${src} rm -rf .`, "pass"],
    ["sudo --chdir value", `sudo --chdir ${src} rm -rf .`, "pass"],
    ["sudo -D to the root folder", "sudo -D / rm -rf .", "deny"],
    ["env -C into a source folder", `env -C ${src} rm -rf .`, "pass"],
    [
      "env --chdir= into the repository root",
      `env --chdir=${alpha} rm -rf .`,
      "deny",
    ],
    [
      "sudo -D then env -C back",
      `sudo -D ${src} env -C ${alpha} rm -rf .`,
      "deny",
    ],
    ["env -S after a folder change", `env -C ${src} -S 'rm -rf .'`, "pass"],
    [
      "env -S after a folder change into the root",
      `env -C ${alpha} -S 'rm -rf .'`,
      "deny",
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

describe("a wrapper's own output file is a write target", () => {
  const kit = `${ws}/.agents/kit.json`;
  const ROWS = [
    ["time -o", `/usr/bin/time -o ${kit} ls`],
    ["time -o with the path attached", `/usr/bin/time -o${kit} ls`],
    ["time --output=", `/usr/bin/time --output=${kit} ls`],
    ["time --output value", `/usr/bin/time --output ${kit} ls`],
    ["time -a -o in one cluster", `/usr/bin/time -ao ${kit} ls`],
    ["time after sudo", `sudo -n /usr/bin/time -o ${kit} ls`],
    ["time inside env -S", `env -S '/usr/bin/time -o ${kit} ls'`],
    [
      "time after a folder change",
      `sudo -D ${ws}/alpha /usr/bin/time -o ../.agents/kit.json ls`,
    ],
    ["sudo -e", `sudo -e ${kit}`],
    ["sudo --edit", `sudo --edit ${kit}`],
    ["sudoedit", `sudoedit ${kit}`],
    ["sudoedit after an option", `sudoedit -u root ${kit}`],
    ["sudoedit with a second file", `sudoedit /tmp/x ${kit}`],
    ["an absolute sudoedit", `/usr/bin/sudoedit ${kit}`],
    ["sudoedit.exe", `sudoedit.exe ${kit}`],
  ];
  for (const [name, command] of ROWS) {
    for (const [harness, run] of HARNESSES) {
      test(`${name} on ${harness}`, () => {
        assert.equal(run(command), "deny");
      });
    }
  }
});

describe("env -S asks when its value needs the splitter's own rules", () => {
  const ROWS = [
    ["an escaped separator", String.raw`env -S 'rm\_-rf\_${"$"}{HOME}'`, "ask"],
    [
      "an escaped separator in a push",
      String.raw`env -S 'git\_push\_-f\_origin\_main'`,
      "ask",
    ],
    ["an expansion", "env -S 'ls ${HOME}'", "ask"],
    ["an attached value", String.raw`env -S'ls\_-l'`, "ask"],
    ["the long form", String.raw`env --split-string='ls\_-l' true`, "ask"],
    ["a plain value", "env -S 'ls -l'", "pass"],
    ["a plain value with a payload", "env -S 'rm -rf ~'", "deny"],
    [
      "an escape with a payload after",
      String.raw`env -S 'ls\_-l'; rm -rf ~`,
      "deny",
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

describe("a block wins over an ask from a wrapper", () => {
  const ASKING = [
    "sudo -Z ls",
    "env -Z ls",
    "nohup -x ls",
    "sudo -Z",
    "nice -Z ls",
    "xargs rm",
  ];
  for (const asking of ASKING) {
    for (const [payloadName, payload] of PAYLOADS) {
      for (const [harness, run] of HARNESSES) {
        test(`${asking} before ${payloadName} on ${harness}`, () => {
          assert.equal(run(`${asking}; ${payload}`), "deny");
        });
        test(`${asking} after ${payloadName} on ${harness}`, () => {
          assert.equal(run(`${payload}; ${asking}`), "deny");
        });
        test(`${asking} in the same wrapped command as ${payloadName} on ${harness}`, () => {
          assert.equal(run(`${asking} && sudo -Z ${payload}`), "deny");
        });
      }
    }
  }
});

describe("xargs judges its command with arguments it cannot see", () => {
  const kit = `${ws}/.agents/kit.json`;
  const ROWS = [
    ["rm of a protected path", "xargs rm -rf ~", "deny"],
    ["rm of the root", "xargs -0 rm -rf /", "deny"],
    ["a force push", "xargs git push -f origin main", "deny"],
    ["a kit write", `xargs touch ${kit}`, "deny"],
    ["a kit write through a replace string", `xargs -I{} cp {} ${kit}`, "deny"],
    [
      "a delete through nice and timeout",
      "xargs nice timeout 5 rm -rf ~",
      "deny",
    ],
    ["a delete after a pipe", "ls | xargs -0 rm -rf ~", "deny"],
    ["a delete after an ask", "xargs rm; rm -rf ~", "deny"],
  ];
  defineRows(HARNESSES, ROWS);
});

describe("PowerShell calling a wrapper reads it as the shell would", () => {
  const ROWS = [
    ["sudo around a delete", "sudo -u root rm -rf ~", "deny"],
    ["env -S around a delete", `env -S ${psQuote("rm -rf ~")}`, "deny"],
    [
      "an absolute env around a force push",
      "/usr/bin/env git push -f origin main",
      "deny",
    ],
    ["env.exe around a delete", "env.exe -i rm -rf ~", "deny"],
    ["time around a kit write", `time -p touch ${ws}/.agents/kit.json`, "deny"],
    ["exec around a delete", "exec -a x rm -rf ~", "deny"],
    ["doas around a delete", "doas -u root rm -rf ~", "deny"],
    ["an unknown option before a payload", "sudo -Z x rm -rf ~", "deny"],
    ["a block after an unknown option", "sudo -Z ls; sudo -n rm -rf ~", "deny"],
    ["a harmless wrapper", "sudo -u root ls", "pass"],
    ["an unknown option before a harmless command", "sudo -Z ls", "ask"],
    ["sixty stacked wrappers", `${"sudo -n ".repeat(60)}rm -rf ~`, "deny"],
    ["nice around a delete", "nice -n 5 rm -rf ~", "deny"],
    [
      "timeout around a force push",
      "timeout 5 git push -f origin main",
      "deny",
    ],
    ["flock -c around a delete", `flock ${ws}/lock -c 'rm -rf ~'`, "deny"],
    ["watch around a delete", "watch 'rm -rf ~'", "deny"],
    ["xargs feeding a delete", "xargs rm -rf", "ask"],
    ["a harmless timeout", "timeout 5 ls", "pass"],
  ];
  for (const [name, command, expected] of ROWS) {
    test(name, () => {
      assert.equal(powershell(command), expected);
    });
  }
});

describe("the wrapper reader", () => {
  const where = (base, path) => `${base}|${path}`;
  const parse = (...tokens) => {
    const parsed = parseWrapper(tokens, "/w", where);
    return parsed === null
      ? null
      : {
          rest: parsed.rest,
          cwd: parsed.cwd,
          nested: parsed.nested,
          writes: parsed.writes,
          runs: parsed.runs,
          unknown: parsed.unknown,
          asks: parsed.asks,
        };
  };
  const base = {
    rest: [],
    cwd: "/w",
    nested: [],
    writes: [],
    runs: true,
    unknown: false,
    asks: [],
  };
  const unknownAsk = (name, option) => [
    `Guard: ${name} was given an option the guard does not know (${option}). Confirm it by hand.`,
  ];
  const xargsAsk = (name) => [
    `Guard: xargs gives ${name} arguments the guard cannot see. Confirm it by hand.`,
  ];
  const ROWS = [
    ["not a wrapper", ["ls", "-la"], null],
    ["sudo -u", ["sudo", "-u", "root", "ls"], { ...base, rest: ["ls"] }],
    ["sudo -uroot", ["sudo", "-uroot", "ls"], { ...base, rest: ["ls"] }],
    [
      "sudo --user=root",
      ["sudo", "--user=root", "ls"],
      { ...base, rest: ["ls"] },
    ],
    [
      "sudo --user root",
      ["sudo", "--user", "root", "ls"],
      { ...base, rest: ["ls"] },
    ],
    [
      "sudo --us root",
      ["sudo", "--us", "root", "ls"],
      { ...base, rest: ["ls"] },
    ],
    ["sudo cluster", ["sudo", "-nE", "ls"], { ...base, rest: ["ls"] }],
    [
      "sudo cluster ending in a value",
      ["sudo", "-nu", "root", "ls"],
      { ...base, rest: ["ls"] },
    ],
    [
      "sudo -- keeps a dash word",
      ["sudo", "--", "-n"],
      { ...base, rest: ["-n"] },
    ],
    ["sudo assignment", ["sudo", "A=1", "ls"], { ...base, rest: ["ls"] }],
    ["sudo -l", ["sudo", "-l", "ls"], { ...base, runs: false }],
    [
      "sudo -D",
      ["sudo", "-D", "/x", "ls"],
      { ...base, cwd: "/w|/x", rest: ["ls"] },
    ],
    [
      "sudo --chdir=",
      ["sudo", "--chdir=/x", "ls"],
      { ...base, cwd: "/w|/x", rest: ["ls"] },
    ],
    ["sudo -s", ["sudo", "-s", "ls"], { ...base, rest: ["ls"] }],
    [
      "sudo -s with spaces",
      ["sudo", "-s", "a b"],
      { ...base, rest: ["a b"], nested: ["a b"] },
    ],
    [
      "sudo -e",
      ["sudo", "-e", "f", "g"],
      { ...base, writes: ["/w|f", "/w|g"], runs: false },
    ],
    [
      "sudo ambiguous long option",
      ["sudo", "--c", "ls"],
      { ...base, rest: ["ls"], unknown: true, asks: unknownAsk("sudo", "--c") },
    ],
    [
      "sudo unknown option",
      ["sudo", "-Z", "ls"],
      { ...base, rest: ["ls"], unknown: true, asks: unknownAsk("sudo", "-Z") },
    ],
    ["command -p", ["command", "-p", "ls"], { ...base, rest: ["ls"] }],
    ["command -v", ["command", "-v", "rm"], { ...base, runs: false }],
    [
      "env assignments and flags",
      ["env", "-i", "-u", "H", "A=1", "ls"],
      { ...base, rest: ["ls"] },
    ],
    ["env dash alone", ["env", "-", "ls"], { ...base, rest: ["ls"] }],
    [
      "env -C",
      ["env", "-C", "/x", "ls"],
      { ...base, cwd: "/w|/x", rest: ["ls"] },
    ],
    [
      "env signal option without a value",
      ["env", "--block-signal", "ls"],
      { ...base, rest: ["ls"] },
    ],
    [
      "env signal option with a value",
      ["env", "--block-signal=INT", "ls"],
      { ...base, rest: ["ls"] },
    ],
    [
      "env -S",
      ["env", "-S", "a b", "c d"],
      { ...base, nested: ["env a b 'c d'"] },
    ],
    [
      "env -iS attached",
      ["env", "-iSa b", "c"],
      { ...base, nested: ["env a b c"] },
    ],
    [
      "env -S twice",
      ["env", "-S", "a", "-S", "b", "c"],
      { ...base, nested: ["env a b c"] },
    ],
    ["env -S blank", ["env", "-S", " ", "ls"], { ...base, rest: ["ls"] }],
    ["time -p", ["time", "-p", "ls"], { ...base, rest: ["ls"] }],
    [
      "time -o",
      ["time", "-o", "f", "ls"],
      { ...base, writes: ["/w|f"], rest: ["ls"] },
    ],
    [
      "time -ao",
      ["time", "-ao", "f", "ls"],
      { ...base, writes: ["/w|f"], rest: ["ls"] },
    ],
    [
      "time -of",
      ["time", "-of", "ls"],
      { ...base, writes: ["/w|f"], rest: ["ls"] },
    ],
    [
      "time --output=",
      ["time", "--output=f", "ls"],
      { ...base, writes: ["/w|f"], rest: ["ls"] },
    ],
    ["time -f", ["time", "-f", "%e", "ls"], { ...base, rest: ["ls"] }],
    ["exec -a", ["exec", "-a", "n", "ls"], { ...base, rest: ["ls"] }],
    ["exec -cl", ["exec", "-cl", "ls"], { ...base, rest: ["ls"] }],
    ["doas -u", ["doas", "-u", "x", "ls"], { ...base, rest: ["ls"] }],
    ["nohup", ["nohup", "ls"], { ...base, rest: ["ls"] }],
    [
      "nohup unknown option",
      ["nohup", "-x", "ls"],
      { ...base, rest: ["ls"], unknown: true, asks: unknownAsk("nohup", "-x") },
    ],
    ["a missing value", ["sudo", "-u"], { ...base }],
    ["nice -n", ["nice", "-n", "5", "ls"], { ...base, rest: ["ls"] }],
    ["nice -n attached", ["nice", "-n5", "ls"], { ...base, rest: ["ls"] }],
    ["nice with a number", ["nice", "-10", "ls"], { ...base, rest: ["ls"] }],
    [
      "nice with a double-dash number",
      ["nice", "--10", "ls"],
      { ...base, rest: ["ls"] },
    ],
    [
      "nice --adjustment=",
      ["nice", "--adjustment=5", "ls"],
      { ...base, rest: ["ls"] },
    ],
    [
      "nice with an unknown option",
      ["nice", "-Z", "ls"],
      {
        ...base,
        rest: ["ls"],
        unknown: true,
        asks: unknownAsk("nice", "-Z"),
      },
    ],
    ["timeout", ["timeout", "5", "ls"], { ...base, rest: ["ls"] }],
    [
      "timeout with options",
      ["timeout", "-s", "KILL", "-k", "3", "--foreground", "5", "ls"],
      { ...base, rest: ["ls"] },
    ],
    [
      "timeout after --",
      ["timeout", "--", "5", "ls"],
      { ...base, rest: ["ls"] },
    ],
    ["timeout --help", ["timeout", "--help"], { ...base, runs: false }],
    ["stdbuf", ["stdbuf", "-oL", "-e", "0", "ls"], { ...base, rest: ["ls"] }],
    ["ionice", ["ionice", "-c", "3", "-n7", "ls"], { ...base, rest: ["ls"] }],
    ["chrt", ["chrt", "-f", "50", "ls"], { ...base, rest: ["ls"] }],
    ["chrt -m", ["chrt", "-m"], { ...base, runs: false }],
    ["taskset", ["taskset", "-c", "0", "ls"], { ...base, rest: ["ls"] }],
    ["flock", ["flock", "-n", "f", "ls"], { ...base, rest: ["ls"] }],
    [
      "flock options after the file",
      ["flock", "f", "-n", "ls"],
      { ...base, rest: ["ls"] },
    ],
    [
      "flock -c after the file",
      ["flock", "f", "-c", "a b"],
      { ...base, nested: ["a b"] },
    ],
    [
      "flock -c before the file",
      ["flock", "-c", "a b", "f"],
      { ...base, nested: ["a b"] },
    ],
    [
      "flock --command=",
      ["flock", "f", "--command=a b"],
      { ...base, nested: ["a b"] },
    ],
    [
      "caffeinate",
      ["caffeinate", "-i", "-t", "5", "ls"],
      { ...base, rest: ["ls"] },
    ],
    ["unbuffer", ["unbuffer", "-p", "ls"], { ...base, rest: ["ls"] }],
    ["watch", ["watch", "-n", "5", "-d", "ls"], { ...base, rest: ["ls"] }],
    [
      "watch with a spaced word",
      ["watch", "a b"],
      { ...base, rest: ["a b"], nested: ["a b"] },
    ],
    [
      "watch --differences=",
      ["watch", "--differences=permanent", "ls"],
      { ...base, rest: ["ls"] },
    ],
    [
      "xargs options",
      ["xargs", "-0", "-n", "1", "-I{}", "-P", "4", "ls"],
      { ...base, rest: ["ls"] },
    ],
    [
      "xargs with an attached optional value",
      ["xargs", "-i{}", "-t", "ls"],
      { ...base, rest: ["ls"] },
    ],
    ["xargs after --", ["xargs", "--", "ls"], { ...base, rest: ["ls"] }],
    ["xargs alone", ["xargs"], { ...base }],
    [
      "xargs feeding rm",
      ["xargs", "rm"],
      { ...base, rest: ["rm"], asks: xargsAsk("rm") },
    ],
    [
      "xargs feeding rm through nice",
      ["xargs", "nice", "-n", "5", "rm"],
      { ...base, rest: ["nice", "-n", "5", "rm"], asks: xargsAsk("rm") },
    ],
    [
      "xargs feeding an in-place sed",
      ["xargs", "sed", "-i", "s/a/b/"],
      { ...base, rest: ["sed", "-i", "s/a/b/"], asks: xargsAsk("sed") },
    ],
    [
      "xargs feeding a plain sed",
      ["xargs", "sed", "s/a/b/"],
      { ...base, rest: ["sed", "s/a/b/"] },
    ],
  ];
  for (const [name, tokens, expected] of ROWS) {
    test(name, () => {
      assert.deepEqual(parse(...tokens), expected);
    });
  }

  const NAMES = [
    ["sudo", "sudo"],
    ["/usr/bin/env", "env"],
    ["SUDO", "sudo"],
    ["sudo.exe", "sudo"],
    ["C:\\Tools\\Env.EXE", "env"],
    [".exe", ".exe"],
    ["sudo.cmd", "sudo"],
    ["sudo.BAT", "sudo"],
    ["tool.ps1", "tool"],
    ["/opt/bin/env.com", "env"],
    ["bash.cmd.exe", "bash.cmd"],
    [".cmd", ".cmd"],
    ["sudo.sh", "sudo.sh"],
  ];
  for (const [token, expected] of NAMES) {
    test(`${token} is read as ${expected}`, () => {
      assert.equal(programName(token), expected);
    });
  }

  test("an inherited name is not a wrapper", () => {
    for (const name of ["constructor", "__proto__", "toString"]) {
      assert.equal(parse(name, "ls"), null);
    }
  });

  test("every row in the table lists only known option kinds", () => {
    const kinds = new Set([
      "flag",
      "value",
      "optional",
      "query",
      "shell",
      "edit",
      "chdir",
      "split",
      "output",
      "command",
    ]);
    for (const row of Object.values(WRAPPERS)) {
      for (const [option, kind] of Object.entries(row.options)) {
        assert.ok(kinds.has(kind), `${option}: ${kind}`);
        assert.ok(option.startsWith("-"), option);
      }
    }
  });

  test("a new row is one line in a table", () => {
    const table = {
      timeout: {
        endOptions: true,
        operands: 1,
        options: { "-s": "value", "--preserve-status": "flag" },
      },
    };
    const parsed = parseWrapper(
      ["timeout", "-s", "KILL", "--preserve-status", "5", "rm", "-rf", "~"],
      "/w",
      where,
      0,
      table,
    );
    assert.deepEqual(parsed.rest, ["rm", "-rf", "~"]);
    assert.equal(parsed.unknown, false);
  });
});

describe("the strip readings", () => {
  const strip = (tokens) => stripReadings(tokens, "/w");
  const firsts = (readings) => readings.map((reading) => reading.tokens[0]);

  test("the 0.2.1 strip stays as the first reading", () => {
    const [floor] = strip(["sudo", "-u", "root", "rm", "-rf", "~"]);
    assert.deepEqual(floor.tokens, ["-u", "root", "rm", "-rf", "~"]);
  });

  test("a segment with no wrapper has one reading", () => {
    assert.equal(strip(["rm", "-rf", "~"]).length, 1);
  });

  test("an unknown option is read as a flag and as a value", () => {
    const readings = strip(["sudo", "-Z", "x", "rm", "-rf", "~"]);
    assert.ok(firsts(readings).includes("rm"));
    assert.ok(firsts(readings).includes("x"));
    assert.ok(readings.some((reading) => reading.asks.length > 0));
  });

  test("a second unknown option does not multiply the readings", () => {
    const readings = strip(["sudo", "-Z", "sudo", "-Y", "sudo", "-X", "ls"]);
    assert.ok(readings.length <= 8, `${readings.length} readings`);
  });

  test("too many stacked wrappers ask", () => {
    const readings = strip([...Array(300).fill("sudo"), "ls"]);
    const asked = readings.filter((reading) => reading.asks.length > 0);
    assert.ok(asked.length > 0);
  });
});

describe("new scans stay linear", () => {
  const where = (base, path) => `${base}|${path}`;
  const wrapper = (name, make) => (size) => () =>
    parseWrapper([name, ...make(size)], "/w", where);
  const rows = [
    [
      "a long flag cluster",
      wrapper("sudo", (size) => [`-${"n".repeat(size)}`]),
    ],
    [
      "a long unknown cluster",
      wrapper("sudo", (size) => [`-${"Z".repeat(size)}`]),
    ],
    [
      "a long unknown long option",
      wrapper("sudo", (size) => [`--${"x".repeat(size)}`]),
    ],
    ["a long value", wrapper("sudo", (size) => ["-u", "x".repeat(size), "ls"])],
    [
      "many options",
      wrapper("sudo", (size) => [...Array(size / 2).fill("-n"), "ls"]),
    ],
    [
      "many long options",
      wrapper("sudo", (size) => [...Array(size / 4).fill("--ab"), "ls"]),
    ],
    [
      "many assignments",
      wrapper("env", (size) => [...Array(size / 2).fill("A=1"), "ls"]),
    ],
    [
      "a long split string",
      wrapper("env", (size) => ["-S", "a ".repeat(size / 2), "ls"]),
    ],
    [
      "a long quoted rest word",
      wrapper("env", (size) => ["-S", "x", "a b".repeat(size / 3)]),
    ],
    [
      "a long chain",
      (size) => () => stripReadings(Array(size / 2).fill("sudo"), "/w"),
    ],
    [
      "a long chain of xargs",
      (size) => () => stripReadings(Array(size / 2).fill("xargs"), "/w"),
    ],
    [
      "a long chain of xargs and nice",
      (size) => () =>
        stripReadings(
          [...Array(size / 4).fill("xargs"), ...Array(size / 4).fill("nice")],
          "/w",
        ),
    ],
    [
      "many xargs options",
      wrapper("xargs", (size) => [...Array(size / 2).fill("-t"), "rm"]),
    ],
    [
      "many flock options after the file",
      wrapper("flock", (size) => ["f", ...Array(size / 2).fill("-n"), "ls"]),
    ],
    [
      "a long watch command line",
      wrapper("watch", (size) => ["a ".repeat(size / 2)]),
    ],
    [
      "a long chain of mixed wrappers",
      (size) => () =>
        stripReadings(
          Array(size / 2)
            .fill("env")
            .concat("ls"),
          "/w",
        ),
    ],
    [
      "an unknown option before many words",
      (size) => () =>
        stripReadings(["sudo", "-Z", ...Array(size / 2).fill("x")], "/w"),
    ],
    [
      "many redirects",
      (size) => () => stripReadings(Array(size / 2).fill(">f"), "/w"),
    ],
  ];
  for (const [name, prepare] of rows) {
    test(`${name} grows linearly`, () => {
      assertLinear(prepare);
    });
  }
});

describe("spawned hook", () => {
  const kit = `${ws}/.agents/kit.json`;
  const stacked = `${"sudo -n ".repeat(120)}rm -rf ~`;
  const SPAWNED = [
    ["sudo -u around a home delete", "sudo -u root rm -rf ~", "deny"],
    ["sudo -E around a force push", "sudo -E git push -f origin main", "deny"],
    ["an absolute env around a delete", "/usr/bin/env rm -rf ~", "deny"],
    ["env -S around a delete", `env -S ${quoteSingle("rm -rf ~")}`, "deny"],
    ["time -o onto a kit file", `/usr/bin/time -o ${kit} ls`, "deny"],
    [
      "sudo -D into the repository root",
      `sudo -D ${ws}/alpha rm -rf .`,
      "deny",
    ],
    ["a hundred and twenty stacked wrappers around a delete", stacked, "deny"],
    ["an unknown option before a payload", "sudo -Z x; rm -rf ~", "deny"],
    ["an unknown option before a harmless command", "sudo -Z ls", "ask"],
    ["sudoedit onto a kit file", `sudoedit ${kit}`, "deny"],
    ["nice -n around a home delete", "nice -n 5 rm -rf ~", "deny"],
    [
      "timeout around a force push",
      "timeout 5 git push -f origin main",
      "deny",
    ],
    ["flock -c around a delete", `flock ${ws}/lock -c 'rm -rf ~'`, "deny"],
    ["xargs feeding a delete", "xargs rm -rf", "ask"],
    [
      "env -S with an escaped separator",
      String.raw`env -S 'rm\_-rf\_${"$"}{HOME}'`,
      "ask",
    ],
    [
      "env -S with an escape before a delete",
      String.raw`env -S 'ls\_-l'; rm -rf ~`,
      "deny",
    ],
  ];
  spawnedCases(world, SPAWNED);
});
