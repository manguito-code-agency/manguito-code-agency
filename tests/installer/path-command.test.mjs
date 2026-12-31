import { afterEach, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
} from "node:fs";
import { homedir as realHome } from "node:os";
import { delimiter, dirname, join } from "node:path";
import {
  addPathCommand,
  kitLaunchers,
  offerPathCommand,
  pathCommandOff,
  pathCommandStatus,
  pathHost,
  pathRows,
  turnPathOn,
  userPathRegistry,
} from "../../src/installer/path-command.mjs";
import { readyBlock } from "../../src/commands/setup.mjs";
import { makeSandbox } from "../helpers/installer-fixture.mjs";
import { snapshotTree } from "../helpers/mca-fixture.mjs";
import { posixOnly, unprivilegedPosixOnly } from "../helpers/platform.mjs";

const REAL_FILES = [
  ".zshrc",
  ".bashrc",
  ".bash_profile",
  ".profile",
  ".local/bin/mca",
  ".local/bin/mca-kit",
  ".config/fish/conf.d/mca.fish",
  ".config/mca/.path-command.json",
];

const realStamps = () =>
  REAL_FILES.map((rel) => {
    const stat = lstatSync(join(realHome(), rel), { throwIfNoEntry: false });
    return `${rel} ${stat?.mtimeMs} ${stat?.size}`;
  });

let box;
let home;
let engine;
let before;
let lines;

beforeEach(() => {
  before = realStamps();
  box = makeSandbox("mca-path-");
  home = box.mkdir("home");
  engine = fakeEngine("engine");
  lines = [];
});

afterEach(() => {
  box.cleanup();
  assert.deepEqual(realStamps(), before, "the real home changed");
});

function fakeEngine(name, version = "one") {
  box.write(
    `${name}/versions/${version}/bin/mca.mjs`,
    `console.log([${JSON.stringify(version)}, process.env.MCA_ENGINE_HOME ?? "-", ...process.argv.slice(2)].join("|"));\n`,
  );
  rmSync(box.path(name, "current"), { force: true });
  symlinkSync(join("versions", version), box.path(name, "current"));
  return box.path(name);
}

const host = (env = {}, extra = {}) =>
  pathHost({
    env: { SHELL: "/bin/zsh", PATH: "/usr/bin", ...env },
    homedir: home,
    platform: "linux",
    ...extra,
  });

const print = (line) => lines.push(line);
const printed = () => lines.join("\n");
const inHome = (rel) => join(home, rel);
const read = (rel) => readFileSync(inHome(rel), "utf8");
const exists = (rel) =>
  lstatSync(inHome(rel), { throwIfNoEntry: false }) !== undefined;
const add = (on, name = "mca") => addPathCommand(on, { engine, name });

const chooser = (...answers) => {
  const asked = [];
  const choose = async (question) => {
    asked.push(question);
    return answers[asked.length - 1] ?? null;
  };
  return { asked, choose };
};

const offer = (on, answers) =>
  offerPathCommand(on, { engine, choose: answers.choose, print });

const program = (rel) => {
  const path = box.write(rel, "#!/bin/sh\necho other\n");
  chmodSync(path, 0o755);
  return path;
};

const SHELLS = [
  ["zsh", {}, [".zshrc"]],
  ["zsh with ZDOTDIR", { ZDOTDIR: "dots" }, ["dots/.zshrc"]],
  ["bash", { SHELL: "/bin/bash" }, [".bashrc", ".profile"]],
  [
    "bash with a login file",
    { SHELL: "/bin/bash" },
    [".bashrc", ".bash_login"],
    { ".bash_login": "mine\n" },
  ],
  ["fish", { SHELL: "/usr/bin/fish" }, [".config/fish/conf.d/mca.fish"]],
];

describe("shell files", posixOnly("shell launchers"), () => {
  for (const [name, env, files, seeded = {}] of SHELLS) {
    test(`${name}: one marked block, a second run changes nothing, off restores`, () => {
      for (const [rel, text] of Object.entries(seeded)) {
        box.write(`home/${rel}`, text);
      }
      const start = snapshotTree(home);
      const on = host(env);
      assert.equal(add(on).ok, true);
      for (const rel of files) {
        assert.equal(read(rel).split("# >>> mca").length, 2, rel);
      }
      assert.equal(statSync(inHome(".local/bin/mca")).mode & 0o777, 0o755);
      const installed = snapshotTree(home);
      const stamp = statSync(inHome(files[0])).mtimeMs;
      assert.deepEqual(add(on), { ok: true, lines: [] });
      assert.deepEqual(snapshotTree(home), installed);
      assert.equal(statSync(inHome(files[0])).mtimeMs, stamp);
      pathCommandOff(on);
      for (const rel of files) {
        assert.equal(exists(rel), Object.hasOwn(seeded, rel), rel);
      }
      for (const [rel, text] of Object.entries(seeded)) {
        assert.equal(read(rel), text);
      }
      assert.equal(exists(".local/bin/mca"), false);
      assert.equal(start.has(".zshrc"), false);
    });
  }

  const KEPT = [
    ["no last line end", "export A=1"],
    ["Windows line ends", "export A=1\r\nexport B=2\r\n"],
    ["bytes that are not UTF-8", Buffer.from([0x23, 0xff, 0xfe, 0x0a])],
    ["a byte order mark", "\ufeffexport A=1\n"],
    ["empty", ""],
  ];
  for (const [name, content] of KEPT) {
    test(`a linked .zshrc (${name}) stays a link with its content and mode`, () => {
      const target = box.write("home/dotfiles/zshrc", content);
      chmodSync(target, 0o640);
      symlinkSync("dotfiles/zshrc", inHome(".zshrc"));
      const original = readFileSync(target);
      const on = host();
      add(on);
      assert.equal(readlinkSync(inHome(".zshrc")), "dotfiles/zshrc");
      const changed = readFileSync(target);
      assert.deepEqual(changed.subarray(0, original.length), original);
      assert.equal(statSync(target).mode & 0o777, 0o640);
      pathCommandOff(on);
      assert.equal(readlinkSync(inHome(".zshrc")), "dotfiles/zshrc");
      assert.deepEqual(readFileSync(target), original);
      assert.equal(statSync(target).mode & 0o777, 0o640);
    });
  }

  test("text added after the block stays when the block goes", () => {
    box.write("home/.zshrc", "first");
    const on = host();
    add(on);
    box.write("home/.zshrc", `${read(".zshrc")}later\n`);
    pathCommandOff(on);
    assert.equal(read(".zshrc"), "first\nlater\n");
  });

  test(
    "a .zshrc that cannot be written gets the line printed",
    unprivilegedPosixOnly("file modes"),
    () => {
      chmodSync(box.write("home/.zshrc", "locked\n"), 0o444);
      const { ok, lines: said } = add(host());
      assert.equal(ok, true);
      assert.match(said.join("\n"), /could not be changed\. Add this/);
      assert.equal(read(".zshrc"), "locked\n");
    },
  );

  const UNTOUCHED = [
    ["the folder is already on PATH", () => ({ PATH: inHome(".local/bin") })],
    ["the shell is unknown", () => ({ SHELL: "/bin/tcsh" })],
  ];
  for (const [name, env] of UNTOUCHED) {
    test(`no shell file is touched when ${name}`, () => {
      add(host(env()));
      assert.deepEqual(
        [...snapshotTree(home).keys()].filter((rel) => rel.startsWith(".z")),
        [],
      );
      assert.equal(exists(".local/bin/mca"), true);
    });
  }
});

const OTHERS = [
  ["earlier on PATH", () => dirname(program("early/mca"))],
  ["later on PATH", () => ["/usr/bin", dirname(program("late/mca"))].join(":")],
  ["in our own folder", () => dirname(program("home/.local/bin/mca"))],
  [
    "a dangling link in our own folder",
    () => {
      box.mkdir("home/.local/bin");
      symlinkSync("/nowhere/mca", inHome(".local/bin/mca"));
      return "/usr/bin";
    },
  ],
];

describe("another program named mca", posixOnly("shell launchers"), () => {
  for (const [name, setUp] of OTHERS) {
    test(`${name} is noticed and never overwritten`, async () => {
      const on = host({ PATH: setUp() });
      const snapshot = snapshotTree(box.root);
      assert.equal(add(on).ok, false);
      assert.deepEqual(snapshotTree(box.root), snapshot);

      const answers = chooser("yes", "mca-kit");
      await offer(on, answers);
      assert.match(printed(), /Another program named mca is already here/);
      assert.deepEqual(
        answers.asked[1].rows.map((row) => row.value),
        ["mca-kit", "skip"],
      );
      assert.equal(exists(".local/bin/mca-kit"), true);
      for (const [rel, value] of snapshot) {
        if (rel.endsWith("/mca")) {
          assert.equal(snapshotTree(box.root).get(rel), value);
        }
      }
    });
  }

  test("the temporary npx folders are not counted", () => {
    const npx = dirname(program("cache/_npx/ab/node_modules/.bin/mca"));
    const local = dirname(program("repo/node_modules/.bin/mca"));
    assert.equal(add(host({ PATH: `${npx}:${local}` })).ok, true);
  });

  test("one that shows up later is named by status and by setup", async () => {
    add(host());
    const on = host({ PATH: dirname(program("late/mca")) });
    assert.match(pathCommandStatus(on).join("\n"), /Another program named mca/);
    await offer(on, chooser());
    assert.match(printed(), /another program named mca/);
  });
});

describe("the question", posixOnly("shell launchers"), () => {
  test("yes adds it and a second setup asks nothing", async () => {
    const answers = chooser("yes");
    await offer(host(), answers);
    assert.equal(answers.asked.length, 1);
    assert.match(answers.asked[0].rows[0].detail, /marked lines in ~\/\.zshrc/);
    const installed = snapshotTree(home);
    lines = [];
    await offer(host(), answers);
    assert.equal(answers.asked.length, 1);
    assert.equal(printed(), "");
    assert.deepEqual(snapshotTree(home), installed);
  });

  const DECLINED = [
    ["no is remembered", ["no"], 1],
    ["skipping the other name is remembered", ["yes", "skip"], 1, true],
    ["closing the question is not remembered", [null], 2],
  ];
  for (const [name, replies, asked, taken] of DECLINED) {
    test(name, async () => {
      const env = taken ? { PATH: dirname(program("early/mca")) } : {};
      const first = chooser(...replies);
      await offer(host(env), first);
      const second = chooser("no");
      await offer(host(env), second);
      assert.equal(exists(".local/bin/mca"), false);
      assert.equal(second.asked.length, asked - 1);
    });
  }

  test("a launcher for another engine is left alone with a note", async () => {
    add(host());
    const snapshot = snapshotTree(home);
    const answers = chooser();
    await offerPathCommand(host(), {
      engine: fakeEngine("second"),
      choose: answers.choose,
      print,
    });
    assert.equal(answers.asked.length, 0);
    assert.match(printed(), /runs the kit at .*\/engine\. To use this one/);
    assert.deepEqual(snapshotTree(home), snapshot);
  });

  test("turning it on again points it at the engine in use", async () => {
    add(host());
    const second = fakeEngine("second");
    await turnPathOn(host(), { engine: second, choose: null, print });
    assert.deepEqual(
      kitLaunchers(host()).map((item) => item.engine),
      [second],
    );
  });
});

const launch = (env = {}) =>
  spawnSync(inHome(".local/bin/mca"), ["status", "two words"], {
    env: { PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, ...env },
    encoding: "utf8",
  });

describe("the launcher", posixOnly("shell launchers"), () => {
  test("follows an engine update and keeps the engine for a custom folder", () => {
    engine = fakeEngine("it's here");
    add(host());
    assert.equal(launch().stdout, `one|${engine}|status|two words\n`);
    fakeEngine("it's here", "two");
    assert.equal(launch().stdout, `two|${engine}|status|two words\n`);
    assert.equal(
      launch({ MCA_ENGINE_HOME: "/mine" }).stdout,
      "two|/mine|status|two words\n",
    );
  });

  test("leaves MCA_ENGINE_HOME alone for the default engine", () => {
    engine = fakeEngine("home/Documents/Projects/.manguito-code-agency");
    add(host());
    assert.equal(launch().stdout, "one|-|status|two words\n");
  });

  const GONE = [
    [
      "the engine",
      () => rmSync(engine, { recursive: true }),
      {},
      /the kit is no longer at /,
    ],
    ["Node", () => {}, { PATH: "/nowhere" }, /Node\.js was not found/],
  ];
  for (const [name, remove, env, said] of GONE) {
    test(`says what to do when ${name} is gone`, () => {
      add(host());
      remove();
      const done = launch(env);
      assert.equal(done.status, 1);
      assert.match(done.stderr, said);
    });
  }

  const LOGINS = [
    ["/bin/zsh", ["-l", "-i"]],
    ["/bin/bash", ["-l", "-i"]],
    ["/bin/bash", ["-i"]],
  ];
  for (const [shell, flags] of LOGINS) {
    const skip = existsSync(shell) ? {} : { skip: `${shell} is missing` };
    test(`a new ${shell} ${flags.join(" ")} finds mca`, skip, () => {
      box.mkdir("home/elsewhere");
      add(host({ SHELL: shell }));
      const done = spawnSync(shell, [...flags, "-c", "mca status"], {
        cwd: inHome("elsewhere"),
        env: {
          HOME: home,
          PATH: [dirname(process.execPath), "/usr/bin", "/bin"].join(delimiter),
        },
        encoding: "utf8",
      });
      assert.equal(done.stdout, `one|${engine}|status\n`, done.stderr);
    });
  }
});

function fakeRegistry(value, kind = "ExpandString") {
  const writes = [];
  let current = { value, kind };
  return {
    writes,
    read: () => ({ ...current }),
    write(next) {
      writes.push(next);
      current = next;
    },
    value: () => current.value,
  };
}

const windows = (registry, env = {}) =>
  host(
    { LOCALAPPDATA: box.path("home/local"), ...env },
    { platform: "win32", registry },
  );
const binDir = () => box.path("home/local", "mca", "bin");

const USER_PATHS = [
  ["keeps %NAME% parts", "%USERPROFILE%\\x;C:\\y", "ExpandString"],
  ["keeps a last semicolon", "C:\\y;", "String"],
  ["keeps empty parts", "C:\\y;;C:\\z", "ExpandString"],
  ["starts an empty value", "", "ExpandString"],
];

describe("Windows with a stand-in registry", posixOnly("paths"), () => {
  for (const [name, value, kind] of USER_PATHS) {
    test(`the user PATH ${name} on the way in and out`, () => {
      const registry = fakeRegistry(value, kind);
      const on = windows(registry);
      assert.equal(add(on).ok, true);
      assert.equal(registry.writes[0].kind, kind);
      assert.ok(registry.value().includes(binDir()));
      assert.ok(registry.value().startsWith(value));
      add(on);
      assert.equal(registry.writes.length, 1);
      pathCommandOff(on);
      assert.equal(registry.value(), value);
      assert.equal(existsSync(binDir()), false);
    });
  }

  test("writes a cmd file and a Git Bash file, the profile as a name", () => {
    engine = fakeEngine("home/kit");
    add(windows(fakeRegistry("")));
    const cmd = read("local/mca/bin/mca.cmd");
    assert.match(cmd, /^@echo off\r\nrem mca launcher/);
    assert.match(cmd, /set "MCA_KIT_ENGINE=%USERPROFILE%\/kit"\r\n/);
    assert.match(read("local/mca/bin/mca"), /^#!\/bin\/sh\n/);
    assert.equal(kitLaunchers(windows(fakeRegistry("")), engine).length, 2);
  });

  test("the cmd file takes Node from the PATH only, by its full path", () => {
    add(windows(fakeRegistry("")));
    const cmd = read("local/mca/bin/mca.cmd");
    assert.doesNotMatch(cmd, /(^|\n|& |\| )(where|node)[ .]/);
    assert.match(cmd, /\n"%MCA_KIT_NODE%" "%MCA_KIT_ENGINE%/);
    assert.match(
      cmd,
      /for %%D in \("%MCA_KIT_PATH:;=" "%"\) do call :findnode/,
    );
    assert.match(cmd, /\n:findnode\r\n/);
  });

  test("an entry the user added is not removed", () => {
    const registry = fakeRegistry(`${binDir()}\\`);
    const on = windows(registry);
    add(on);
    pathCommandOff(on);
    assert.equal(registry.writes.length, 0);
  });

  const UNSAFE = ["50%", "a&b", 'say"so'];
  for (const name of UNSAFE) {
    test(`an engine path with ${name} gets the line printed`, () => {
      const registry = fakeRegistry("C:\\y");
      engine = box.path(name);
      const { ok, lines: said } = add(windows(registry));
      assert.equal(ok, false);
      assert.match(said.join("\n"), /Run it as: node /);
      assert.equal(registry.writes.length, 0);
      assert.equal(existsSync(binDir()), false);
    });
  }

  const BROKEN = [
    [
      "cannot be read",
      () => {
        throw new Error("blocked");
      },
    ],
    ["has an unexpected type", () => ({ value: "x", kind: "MultiString" })],
  ];
  for (const [name, broken] of BROKEN) {
    test(`a user PATH that ${name} is never written`, () => {
      const registry = { ...fakeRegistry(""), read: broken };
      const said = add(windows(registry)).lines.join("\n");
      assert.match(said, /Add this folder to it yourself/);
      assert.equal(registry.writes.length, 0);
    });
  }

  test("values reach PowerShell through the environment only", () => {
    const calls = [];
    const registry = userPathRegistry({ SystemRoot: "C:\\W" }, (...call) => {
      calls.push(call);
      return { status: 0, stdout: "none\r\n" };
    });
    const value = "C:\\a';Remove-Item x;'";
    assert.deepEqual(registry.read(), { value: "", kind: "ExpandString" });
    registry.write({ value, kind: "String" });
    const [, args, options] = calls[1];
    assert.equal(args.join(" ").includes(value), false);
    assert.equal(options.env.MCA_PATH_VALUE, value);
    assert.equal(options.env.MCA_PATH_KIND, "String");
  });
});

describe("pathRows", () => {
  const CASES = [
    [
      "a new install",
      [
        "Added ~/.local/bin/mca",
        "Added a few marked lines for mca to ~/.zshrc",
        'For this terminal, run: export PATH="$PATH:$HOME/.local/bin"',
        "Open a new terminal, then type: mca status",
      ],
      [
        [
          "Added",
          ["~/.local/bin/mca", "a few marked lines for mca to ~/.zshrc"],
          undefined,
        ],
        ["Here, run", ['export PATH="$PATH:$HOME/.local/bin"'], true],
        ["New terminal", ["mca status"], undefined],
      ],
    ],
    ["a failure stays as lines", ["mca could not be written to /x."], null],
  ];
  for (const [name, lines, wanted] of CASES) {
    test(name, () => {
      const rows = pathRows(lines)?.map((row) => [
        row.label,
        row.values,
        row.whole,
      ]);
      assert.deepEqual(rows ?? null, wanted);
    });
  }
});

describe("the Ready box", () => {
  const CASES = [
    ["mca is found here", {}, ["Next", "Later"]],
    ["mca needs a new terminal", { later: true }, ["Next", "Later", "Note"]],
    ["mca is not installed", { onPath: false }, ["Next", "Later"]],
    [
      "a plugin still needs its setup",
      { todo: ["mca plugin pings setup: finish pings"] },
      ["Next", "Then", "Later"],
    ],
  ];
  for (const [name, facts, labels] of CASES) {
    test(name, () => {
      const { rows } = readyBlock({
        workspace: "shop",
        engine: "/engine",
        harnesses: ["Claude Code"],
        onPath: true,
        later: false,
        todo: [],
        ...facts,
      });
      assert.deepEqual(
        rows.map((row) => row.label),
        labels,
      );
    });
  }
});
