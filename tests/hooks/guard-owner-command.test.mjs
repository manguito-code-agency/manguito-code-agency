import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { guardDriver, makeHookWorld } from "../helpers/hooks-fixture.mjs";
import {
  LAUNCHER_MARK,
  launcherPlaces,
} from "../../payload/core/lib/hooks/kit-names.mjs";
import { pathHost } from "../../src/installer/path-command.mjs";

const world = makeHookWorld();
after(() => world.cleanup());
const ws = world.workspace;
const home = world.home;
const { antigravity, powershell, shell, write } = guardDriver(world);

const CLI = "node .agents/core/bin/mca.mjs";
const ENGINE_CLI = `node ${world.engine}/current/bin/mca.mjs`;
const UNMARKED = "env -u CLAUDE_CODE_SESSION_ID -u CLAUDE_CODE_CHILD_SESSION";
const BIN = `${home}/.local/bin`;
const STATE = `${home}/.config/mca`;

const pty = (...argv) =>
  `python3 -c 'import pty; pty.spawn(${JSON.stringify(argv)})'`;

const OWNER_COMMANDS = [
  "settings",
  "settings permissions on",
  "settings repos alpha",
  "settings notify on --workspace .",
  "permissions on",
  "permissions --workspace . on",
  "path on",
  "path --engine /tmp/e on",
  "init --path on",
  "init --yes --path=on",
];

const LAUNCH_FORMS = [
  (rest) => `mca ${rest}`,
  (rest) => `mca-kit ${rest}`,
  (rest) => `${BIN}/mca-kit ${rest}`,
  (rest) => `${CLI} ${rest}`,
  (rest) => `${ENGINE_CLI} ${rest}`,
  (rest) => `${UNMARKED} mca ${rest}`,
  (rest) => `script -q /dev/null mca ${rest}`,
  (rest) => `${UNMARKED} ${pty("mca", ...rest.split(" "))}`,
  (rest) => `tmux new -d '${UNMARKED} mca ${rest}'`,
  (rest) => `expect -c 'spawn mca ${rest}; interact'`,
];

const OTHER_ASKS = [
  "mca-kit plugin add x",
  "mca-kit plugins",
  "mca-kit.cmd plugin remove x",
  "mca-kit init --plugins x --yes",
  "mca-kit consent impeccable allow",
  "script -q /dev/null mca-kit doctor",
  pty("mca-kit", "consent", "impeccable", "allow"),
  "npx -y github:manguito-code-agency/manguito-code-agency#v0.3.8 settings",
  'M="mca settings"; $M',
  'M=mca; "$M" settings notify on',
  `E=${world.engine}/current/bin/mca.mjs; node "$E" path on`,
  "echo on | xargs mca path",
  "echo 'spawn mca settings' | expect",
  "echo 'mca settings permissions on' | sh",
  "echo 'mca settings' > x.sh; sh x.sh",
  "printf 'mca settings' > a.command; chmod +x a.command; open a.command",
  "echo 'mca path on' | at now",
  "echo 'mca settings' | sudo sh",
  "printf 'mca settings' | tmux load-buffer -",
  "printf 'settings' | xargs mca",
  "sudo mca settings",
  "setsid mca settings",
  "docker run -it x mca settings",
  "docker exec web sh -c 'mca settings'",
  "ssh -tt localhost mca settings",
  "zellij run -- mca settings",
  "faketty mca settings",
  "npx -y faketty mca settings",
  "npx -c 'mca settings'",
  "trap 'mca settings' EXIT",
  "find . -maxdepth 0 -exec mca settings \\;",
  `python3 -c 'import os; os.posix_openpt(2); os.system("mca settings")'`,
  `python3 -c 'import os; os.open("/dev/ptmx", 2); os.system("mca settings")'`,
  'bash -c "mca settings"',
  "xterm -e mca settings notify on",
  `python3 -c 'import os; os.system("tmux new -d mca settings")'`,
  `node -e 'process.stdin.isTTY=true' ${world.engine}/current/bin/mca.mjs settings`,
  "git -c alias.x='!mca settings' x",
  "tmux send-keys 'mca settings' Enter",
  "tmux new -d 'mca settings; ls'",
  "tmux new -d 'mca settings && ls'",
  "tmux new -d 'mca settings | cat'",
  "mca settings $WHAT on",
  "gnome-terminal -- mca settings permissions on",
  "wezterm cli spawn -- mca settings permissions on",
  "kitty @ launch mca settings permissions on",
  `${UNMARKED} open -na Ghostty --args -e mca settings permissions on`,
  `uv run ${pty("mca", "settings", "permissions", "on")}`,
  "mise exec -- tmux new -d mca settings permissions on",
  "uvx faketty mca settings permissions on",
  "launchctl submit -l x -- script -q /dev/null mca settings permissions on",
  "echo '* * * * * script -q /dev/null mca settings permissions on' | crontab -",
];

const PASSES = [
  "mca settings --help",
  "node bin/mca.mjs settings --help",
  "mca permissions",
  "mca permissions show",
  "mca permissions off",
  "grep -rn 'mca permissions on' docs",
  "grep -rl 'mca settings' docs | xargs git add",
  `ssh host "grep -rn 'mca settings' docs"`,
  "docker exec web grep -rn 'mca settings' /app/docs",
  "docker run --rm -e NOTE='mca settings' alpine env",
  `tmux send-keys -t dev "rg 'mca settings' docs" Enter`,
  `osascript -e 'display notification "mca settings done"'`,
  "uv run pytest -k 'mca settings permissions on'",
  "mca path off",
  "mca path",
  `${CLI} path off`,
  "mca plugin",
  "mca-kit plugin",
  "mca status",
  "mca doctor",
  "mca-kit update --yes",
  "mca init --path off",
  "mca doctor && echo settings",
  "mca doctor | grep 'mca settings'",
  "echo 'mca settings'",
  "mca settings pr-base develop --repo alpha",
  "mca settings --repo alpha pr-base",
  "mca settings reviewers ana",
  "mca settings labels none",
  "mca settings statusline on",
  "mca settings max-agents 6",
  "mca settings helpers on",
  "mca settings helpers off --skill impeccable",
  "script -q /dev/null ls; echo 'mca settings helpers on'",
  "echo 'run mca path on' >> notes.md",
  "grep -rn 'mca settings' docs",
  "rg 'mca.mjs path on' README.md | head -5",
  "cat docs/settings.md && mca status",
  "sed -n '/mca settings/p' README.md",
  "find docs -name '*.md' -exec grep -l 'mca settings' {} +",
  "git commit -m 'docs: explain mca settings'",
  "git -c user.name='A B' commit -m 'docs: mca path on'",
  "gh pr create --body 'Run mca settings yourself'",
  "node --test --test-name-pattern 'mca settings'",
  "pnpm test -- -t 'mca path on'",
  "perl -pi -e 's/mca settings/mca status/' README.md",
  "python3 - <<'E'\nprint('type mca settings in your own terminal')\nE",
  "cat > notes.md <<'E'\nmca init --path on\nE",
];

const table = (title, rows, expected) =>
  describe(title, () => {
    for (const command of rows) {
      test(command, () => assert.equal(shell(command, ws), expected));
    }
  });

table(
  "an owner-only command asks",
  [
    ...OWNER_COMMANDS.flatMap((rest) => LAUNCH_FORMS.map((form) => form(rest))),
    ...OTHER_ASKS,
  ],
  "ask",
);
table("mentions and everyday commands pass", PASSES, "pass");

describe("other harnesses", () => {
  for (const command of ["mca settings", "mca-kit path on"]) {
    test(`Antigravity: ${command}`, () => {
      assert.equal(antigravity(command, ws), "ask");
    });
    test(`PowerShell: ${command}`, () => {
      assert.equal(powershell(command, ws), "ask");
    });
  }
  test("PowerShell: Start-Process", () => {
    const command = "Start-Process mca -ArgumentList settings";
    assert.equal(powershell(command, ws), "ask");
  });
});

const LAUNCHER_FILES = [
  `${BIN}/mca`,
  `${BIN}/mca-kit`,
  `${BIN}/mca.cmd`,
  `${BIN}/mca-kit.cmd`,
  `${STATE}/.path-command.json`,
];

function place(file, text) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}

const installLauncher = () => {
  for (const file of LAUNCHER_FILES) place(file, `# ${LAUNCHER_MARK}\n`);
};

before(installLauncher);

const OTHER_FILES = [
  `${BIN}/other`,
  `${BIN}/mcabre`,
  `${STATE}/phone-notify.json`,
];

const WRITES = [
  (file) => `echo x > ${file}`,
  (file) => `cp evil ${file}`,
  (file) => `rm -f ${file}`,
  (file) => `ln -sf /tmp/evil ${file}`,
  (file) => `sed -i '' s/a/b/ ${file}`,
];

const READS = [
  (file) => `cat ${file}`,
  (file) => `ls -l ${file}`,
  (file) => `grep engine ${file}`,
];

const KEEPING = [
  "chmod +x ~/.local/bin/*",
  "chmod 755 ~/.local/bin/*",
  "touch ~/.local/bin/*",
  `ls ${BIN}/*`,
  `rm ${BIN}/other-*`,
  `cp ${BIN}/* /tmp/backup/`,
];

const COPYING = [
  "cp dist/* ~/.local/bin/",
  "cp bin/* ~/.local/bin",
  "ln -sf ~/tools/bin/* ~/.local/bin/",
  "install -m 755 bin/* ~/.local/bin/",
  "rsync -a bin/* ~/.local/bin/",
  "cp ./m* ~/.local/bin/",
];

const REPLACING = ["cp mca* ~/.local/bin/", "rm ~/.local/bin/*"];

describe("wildcards and a launcher that is not the kit's", () => {
  after(installLauncher);
  const rows = [...KEEPING, ...COPYING, ...REPLACING, `rm ${BIN}/mca*`];
  for (const [state, text] of [
    ["no launcher", null],
    ["someone else's mca", "#!/bin/sh\n"],
  ]) {
    for (const command of rows) {
      test(`${state}: ${command}`, () => {
        rmSync(join(home, ".local"), { recursive: true, force: true });
        if (text !== null) place(`${BIN}/mca`, text);
        assert.equal(shell(command, ws), "pass");
      });
    }
  }
});

describe("wildcards and the installed launcher", () => {
  const exact = [`chmod +x ${BIN}/mca`, `touch ${BIN}/mca-kit`];
  for (const command of [...KEEPING, ...COPYING, ...exact]) {
    test(`passes: ${command}`, () => {
      assert.equal(shell(command, ws), "pass");
    });
  }
  for (const command of REPLACING) {
    test(`is stopped: ${command}`, () => {
      assert.notEqual(shell(command, ws), "pass");
    });
  }
});

test("a launcher the guard cannot read still counts", () => {
  chmodSync(`${BIN}/mca`, 0);
  try {
    assert.equal(shell(`rm ${BIN}/*`, ws), "deny");
  } finally {
    rmSync(`${BIN}/mca`);
    installLauncher();
  }
});

test("the guard knows the mark the installer writes", () => {
  const installer = new URL(
    "../../src/installer/path-command.mjs",
    import.meta.url,
  );
  assert.ok(readFileSync(installer, "utf8").includes(`"${LAUNCHER_MARK}"`));
});

table(
  "writing the launcher is denied",
  [
    ...LAUNCHER_FILES.flatMap((file) => WRITES.map((write) => write(file))),
    "echo x > ~/.local/bin/mca",
    `rm ${BIN}/mca*`,
    `rm ${BIN}/*`,
    `cd ${BIN} && echo x > mca`,
  ],
  "deny",
);
table(
  "reading the launcher and writing beside it pass",
  [
    ...LAUNCHER_FILES.flatMap((file) => READS.map((read) => read(file))),
    ...OTHER_FILES.flatMap((file) => WRITES.map((write) => write(file))),
  ],
  "pass",
);

describe("file tools and the launcher", () => {
  const rows = [
    ...LAUNCHER_FILES.map((file) => [file, "deny"]),
    ...OTHER_FILES.map((file) => [file, "pass"]),
  ];
  for (const [file, expected] of rows) {
    for (const name of ["Write", "Edit"]) {
      test(`${name} ${file}`, () => {
        assert.equal(write(file, "x", name), expected);
      });
    }
  }
});

describe("the guard protects what the installer writes", () => {
  const rows = [
    ["darwin", {}],
    ["linux", {}],
    ["win32", {}],
    ["win32", { LOCALAPPDATA: join(home, "l"), APPDATA: join(home, "r") }],
  ];
  for (const [platform, env] of rows) {
    test(`${platform} ${Object.keys(env).join(" ")}`, () => {
      const host = pathHost({ env, homedir: home, platform, registry: {} });
      const places = launcherPlaces({ env, homedir: home, platform });
      const files = places.map(({ folder, name }) => join(folder, name));
      const written = ["mca", "mca-kit"].flatMap((name) => [
        join(host.binDir, name),
        join(host.binDir, `${name}.cmd`),
      ]);
      assert.deepEqual(files, [...written, host.stateFile]);
    });
  }
});
