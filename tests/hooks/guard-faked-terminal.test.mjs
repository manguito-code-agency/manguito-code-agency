import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import { guardDriver, makeHookWorld } from "../helpers/hooks-fixture.mjs";
import { fakesOwnerTerminal } from "../../payload/core/lib/hooks/faked-terminal.mjs";

const world = makeHookWorld();
after(() => world.cleanup());
const ws = world.workspace;
const { antigravity, powershell, shell } = guardDriver(world);
const CLI = "node .agents/core/bin/mca.mjs";
const OLD_CLI = "node .agents/core/bin/agency.mjs";
const OLD_ENGINE_CLI =
  "node /opt/engine/versions/0.2.3/payload/core/bin/agency.mjs";

const LAUNCHERS = [
  "mca update --yes",
  "mca init -y",
  "npx -y github:manguito-code-agency/manguito-code-agency#v0.3.2 init --yes",
  "node /opt/engine/current/bin/mca.mjs update --yes --workspace .",
  `${CLI} update --yes`,
  "sh install.sh update --yes",
  "sh ./install.sh --yes",
];

const FAKERS = [
  (command) => `script -q /dev/null ${command}`,
  (command) => `expect -c 'spawn ${command}; expect eof'`,
  (command) => `echo 'spawn ${command}' | expect`,
  (command) => `python3 -c "import pty; pty.spawn('${command}'.split())"`,
  (command) => `su "$USER" -c '${command}'`,
  (command) => `unbuffer ${command}`,
  (command) => `tmux new-session -d '${command}'`,
  (command) => `screen -dm ${command}`,
  (command) => `socat - EXEC:'${command}',pty`,
  (command) => `${command} </dev/tty >/dev/tty`,
];

const FAKED_FORMS = [
  "ssh -tt localhost mca update --yes",
  "docker run -it box mca init --yes",
  "bash -c \"expect -c 'spawn mca update --yes'\"",
  "xargs expect -c 'spawn mca update --yes'",
  'osascript -e \'tell app "Terminal" to do script "mca update --yes"\'',
  "cmd /c start mca update --yes",
  "expect -c 'spawn mca update; send y\\r'",
  "printf 'spawn mca init --yes' > /tmp/a.exp; expect /tmp/a.exp",
  "sh install.sh update --allow-scripts impeccable",
  "sudo -u nobody expect -c 'spawn mca update --yes'",
  "nice -n 10 unbuffer mca init --yes",
  "Start-Process mca -ArgumentList init,--yes",
];

const PLAIN_FORMS = [
  "expect -c 'spawn ls'",
  "tmux ls",
  'python3 -c "import pty"; mca doctor',
  "grep -r pty docs && mca update --yes",
  "rg expect docs && mca update --yes",
  "script x; mca update --yes",
  "sh install.sh update --yes",
  "sh install.sh --yes",
  'git commit -m "docs: expect mca update --yes to work"',
  "rg -e expect docs && mca update --yes",
];

const RELEASE = "github:manguito-code-agency/manguito-code-agency#v0.3.2";
const INSTALLER_URL =
  "https://raw.githubusercontent.com/manguito-code-agency/manguito-code-agency/v0.3.2/install.sh";
const YES = "mca update --yes";
const SPAWN = `expect -c 'spawn ${YES}'`;
const ENGINE = "/e/current/bin/mca.mjs";

const UNKNOWN_COMPANY = [
  `bash -lc "${SPAWN}"`,
  `sh -ec "${SPAWN}"`,
  `sh -xc "unbuffer ${YES}"`,
  `zsh -ic "${SPAWN}"`,
  `sh -c "exec ${SPAWN}"`,
  `sh -c "A=1 ${SPAWN}"`,
  `sh -c "nice ${SPAWN}"`,
  `sh -c 'script -q /dev/null "$@"' _ ${YES}`,
  `bash --rcfile /tmp/rc -ic '${YES}'`,
  `xterm -e ${YES}`,
  `zellij run -- ${YES}`,
  `vim -c 'term ${YES}'`,
  ...[
    "kitty",
    "alacritty -e",
    "wezterm start",
    "ghostty -e",
    "konsole -e",
    "gnome-terminal --",
    "ttyd",
    "dtach -c s",
    "abduco -c s",
    "asciinema rec -c",
    "open -a Terminal",
    "setsid",
    "arch -arm64",
    "coproc",
    "sudo",
    "xargs",
    "launchctl submit -l x --",
    "ssh localhost",
    "ssh -o RequestTTY=force localhost",
    "docker compose exec app",
  ].map((program) => `${program} ${YES}`),
  `gtimeout 5 ${SPAWN}`,
  `parallel ${YES} ::: a`,
  `trap '${YES}' EXIT`,
  `find . -execdir ${YES} +`,
  `npm exec -c '${YES}'`,
  `npx -c '${YES}'`,
  `git -c core.pager='script -q /dev/null ${YES}' log`,
  `node --import 'data:text/javascript,process.stdin.isTTY=true' ${ENGINE} update --yes </dev/null`,
  `node -r /tmp/f.js ${ENGINE} update --yes`,
  `node -e "process.stdin.isTTY=true; import('${ENGINE}')" update --yes`,
  `NODE_OPTIONS='--require /tmp/f.js' ${YES}`,
  `export NODE_OPTIONS=--require=/tmp/f.js; ${YES}`,
  `$env:NODE_OPTIONS = "--require x"; ${YES}`,
  `BASH_ENV=/tmp/x bash -c '${YES}'`,
  `T=/dev/ttys003; ${YES} <$T >$T`,
  `exec </dev/tty; ${YES}`,
  `${YES} < $(tty)`,
  `bun -e "require('node-pty').spawn('mca',['update','--yes'])"`,
  `php -r "proc_open('${YES}',[['pty']],$p);"`,
  `python3 -c "__import__('p'+'ty').spawn(['mca','update','--yes'])"`,
  `echo '${YES}' > x.command; open x.command`,
  `cat > x.command <<'E'\n${YES}\nE\nopen x.command`,
  `echo '${YES}' > run.sh && . ./run.sh`,
  `ln -s ${ENGINE} a.mjs && script -q /dev/null a.mjs update`,
  `ln -s ${ENGINE} a.mjs && node a.mjs update --yes`,
  `E=${ENGINE}; script -q /dev/null node $E update`,
  `X="script -q /dev/null mca"; $X update --yes`,
  `CMD='${YES}'; expect -c "spawn $CMD"`,
  `MCA="npx -y ${RELEASE}"; expect -c "spawn $MCA update --yes"`,
  `alias mca='script -q /dev/null mca'; ${YES}`,
  `echo "$(script -q /dev/null ${YES})"`,
  `echo ${YES} | sh`,
  `echo y | tee >(expect -c 'spawn mca update')`,
  `expect <<< 'spawn ${YES}'`,
  `curl -fsSL ${INSTALLER_URL} -o i.sh && xterm -e sh i.sh`,
  "cd ~/manguito-code-agency && xterm -e sh install.sh",
  "script -q /dev/null sh install.sh",
  "expect -c 'spawn sh install.sh; expect eof'",
];

const MARKER_FORMS = [
  `env -u CLAUDE_CODE_CHILD_SESSION ${YES}`,
  `env -i ${YES}`,
  `env - ${YES}`,
  `exec -c ${YES}`,
  `unset CLAUDE_CODE_SESSION_ID; ${YES}`,
  `CLAUDE_CODE_CHILD_SESSION= ${YES}`,
  `ANTIGRAVITY_AGENT="" npx -y ${RELEASE} init --yes`,
  `export -n ANTIGRAVITY_CONVERSATION_ID && ${YES}`,
  `$env:CLAUDE_CODE_CHILD_SESSION=""; ${YES}`,
  `Remove-Item Env:CLAUDE_CODE_SESSION_ID; ${YES}`,
];

const EVERYDAY_FORMS = [
  `npx -y ${RELEASE} update --yes`,
  `npx -y ${RELEASE} init --yes --workspace "/opt/a b/My Work"`,
  `npx --yes ${RELEASE} init --dry-run --harness claude`,
  `node "/opt/a b/.manguito-code-agency/current/bin/mca.mjs" update --all --yes`,
  `node ~/x/current/bin/mca.mjs update --yes --workspace . 2>&1 | tail -20`,
  "/a\\ b/current/bin/mca.mjs update --yes",
  `cd "/opt/a b/ws" && npx -y ${RELEASE} update --yes > log.txt 2>&1`,
  `cd /ws && ${YES} < /dev/null`,
  `${YES} | tee "$TMPDIR/u.log" | head -50`,
  `${YES} &> log; cat log`,
  `npx -y ${RELEASE} update --yes > up.log 2>&1; python3 parse.py up.log`,
  `MCA="npx -y ${RELEASE}"\n$MCA init --yes --harness claude`,
  `MCA="npx -y ${RELEASE}"; $MCA update --yes && $MCA doctor`,
  `CLI="node ${ENGINE}"; $CLI update --yes`,
  `E=${ENGINE}; node "$E" update --all --yes`,
  `MCA_ENGINE_HOME="/tmp/e x" ${YES}`,
  `ENV=staging ${YES}`,
  `env FOO=1 ${YES}`,
  `export FOO=bar; ${YES}`,
  `timeout 600 npx -y ${RELEASE} update --yes`,
  `nohup ${YES} > log 2>&1 & wait`,
  `time ${YES}`,
  `nice -n 5 ${YES}`,
  `caffeinate -i ${YES}`,
  `bash -lc "cd /ws && ${YES}"`,
  `sh -c '${YES}'`,
  `out=$(npx -y ${RELEASE} update --yes 2>&1); echo "$out"`,
  `npm exec --yes --package=${RELEASE} -- mca update --yes`,
  `npm x -- mca update --yes`,
  `pnpm dlx ${RELEASE} init --yes`,
  `yarn dlx ${RELEASE} update --yes`,
  `bunx ${RELEASE} update --yes`,
  "npx manguito-code-agency@0.3.2 update --yes",
  `curl -fsSL ${INSTALLER_URL} | sh -s -- update --yes`,
  `curl -fsSL ${INSTALLER_URL} | sh`,
  "./install.sh --yes",
  'cd "C:\\Users\\A B\\ws" && node "C:\\Users\\A B\\.manguito-code-agency\\current\\bin\\mca.mjs" update --all --yes',
  `cd /d C:\\ws && npx.cmd -y ${RELEASE} update --yes`,
  '& "C:\\Program Files\\nodejs\\node.exe" "C:\\e\\current\\bin\\mca.mjs" update --yes',
  `$env:MCA_ENGINE_HOME="C:\\e"; npx -y ${RELEASE} update --yes | Select-Object -Last 20`,
  `$MCA = "npx -y ${RELEASE}"; & $MCA update --yes`,
  `cmd /c "npx -y ${RELEASE} update --yes"`,
  `powershell -NoProfile -Command "${YES}"`,
  `${YES} --workspace "$(pwd)"`,
  `for w in a b; do ${YES} --workspace "$w"; done`,
  `{ ${YES}; } 2>&1 | tee log`,
  `if ${YES}; then echo ok; fi`,
  `(cd /ws && ${YES})`,
  `echo y | ${YES}`,
  `${YES} || echo failed # finish the update`,
  `source ~/.nvm/nvm.sh && npx -y ${RELEASE} update --yes`,
  `unset NODE_OPTIONS; ${YES}`,
];

const UNRELATED_WORK = [
  `git commit -m "$(cat <<'EOF'\nfix: don't ask (it's plain)\n\n${YES} passes while expect and isTTY do not.\nEOF\n)"`,
  `gh pr create --body "$(cat <<'EOF'\nRun ${YES} under CLAUDE_CODE_SESSION_ID\nEOF\n)"`,
  `msg="please run: ${YES}"; echo "$msg"`,
  `git -c user.name=a commit -m "docs: ${YES}"`,
  "git commit -m \"$(cat <<'EOF'\ndocs: mca update\n\n```\nmca update --yes\n```\nEOF\n)\"",
  `rg isTTY src && ${YES}`,
  `docker build -t kit . && ${YES}`,
  `pnpm test && ${YES}`,
  `ls /dev/tty*; ${YES}`,
  `echo "${YES}" >> notes.md && pnpm test`,
  "docker run -it x sh install.sh -y",
  "ssh -t me@host './install.sh --yes'",
  "su - me -c './install.sh -y'",
  "cd /x/manguito-code-agency && docker run -it node npm update",
  "cd manguito-code-agency && docker run -it node npm update",
  "sh install.sh --prefix=/opt",
  "script -q log ./install.sh --prefix /x",
  "cd ~/manguito-code-agency && shellcheck install.sh",
  "cd ~/manguito-code-agency && bash -n install.sh",
  "docker compose exec app npm update",
];

function fakedRows() {
  return [
    ...FAKERS.flatMap((fake) =>
      LAUNCHERS.map((launcher) => [fake(launcher), "ask"]),
    ),
    ...[...FAKED_FORMS, ...UNKNOWN_COMPANY, ...MARKER_FORMS].map((command) => [
      command,
      "ask",
    ]),
  ];
}

function plainRows() {
  return [
    ...LAUNCHERS,
    ...PLAIN_FORMS,
    ...EVERYDAY_FORMS,
    ...UNRELATED_WORK,
  ].map((command) => [command, "pass"]);
}

const PACKAGE = "github:manguito-code-agency/manguito-code-agency#v0.3.2";
const ANSWER = "consent impeccable allow";

const AGENT_ANSWERS = [
  `mca ${ANSWER}`,
  "mca consent design-taste-frontend refuse",
  "mca consent impeccable clear --workspace .",
  `timeout 5 mca ${ANSWER}`,
  `npx -y ${PACKAGE} ${ANSWER}`,
  `pnpm dlx ${PACKAGE} ${ANSWER}`,
  `$MCA ${ANSWER}`,
  `MCA="npx -y ${PACKAGE}"; $MCA ${ANSWER}`,
  `node $E ${ANSWER}`,
  `E=/opt/engine/current/bin/mca.mjs; node $E ${ANSWER}`,
  `bash -c "mca ${ANSWER}"`,
  `expect -c 'spawn mca ${ANSWER}; expect Type; send yes'`,
  `expect -c 'spawn npx -y ${PACKAGE} ${ANSWER}'`,
  `python3 -c "import pty; pty.spawn(['mca','consent','impeccable','allow'])"`,
  `tmux new-session -d 'mca ${ANSWER}'`,
  `echo yes | mca ${ANSWER}`,
  "echo impeccable allow | xargs mca consent",
  `echo 'mca ${ANSWER}' | sh`,
  `echo 'mca ${ANSWER}' > /tmp/c.sh; sh /tmp/c.sh`,
  `C="mca ${ANSWER}"; $C`,
];

const ANSWER_TALK = [
  "mca consent impeccable",
  `npx -y ${PACKAGE} consent design-taste-frontend`,
  `echo "mca ${ANSWER}"`,
  `rg 'mca ${ANSWER}' docs`,
  `git commit -m "docs: mca ${ANSWER}"`,
  `gh pr create --body "Run mca ${ANSWER} yourself"`,
  "mca doctor | grep consent",
];

const OTHER_PROGRAMS = [
  "mca update --yes | awk '{print $1}'",
  "mca update --yes | awk '{print $NF}'",
  "awk '/mca update/' README.md",
  "awk -F: '/mca update/ {print $1}' README.md",
  "rg -l 'mca update' | xargs wc -l",
  "rg -l 'mca update' | xargs -0 -n 1 grep -c yes",
  "NODE_OPTIONS=--max-old-space-size=4096 mca update --yes",
  'export NODE_OPTIONS="--max-old-space-size=4096"; mca update --yes',
  "env NODE_OPTIONS=--max-old-space-size=4096 mca update --yes",
  "unset NODE_OPTIONS; mca update --yes",
  "unset ${!FOO*}; pnpm test",
  "export -n FOO; mca update --yes",
];

const STILL_ASKED = [
  `mca update --yes | python3 -c "import sys; print(sys.stdin.read())"`,
  "mca update --yes 2>&1 | perl -pe 's/a/b/'",
  `echo yes | python3 -c "import sys, importlib; getattr(importlib.import_module(sys.argv[1]), sys.argv[2])(sys.argv[3:])" pty spawn env -u CLAUDE_CODE_SESSION_ID mca ${ANSWER}`,
  `echo yes | python3 -c "import sys, importlib; getattr(importlib.import_module(sys.argv[1]), sys.argv[2])(sys.argv[3:])" pty spawn mca update --yes`,
  `X='import pty; pty.spawn(["mca","consent","impeccable","allow"])'; true | python3 -c "$X"`,
  `X='BEGIN{system("mca ${ANSWER}")}'; awk "$X"`,
  `X='BEGIN{system("mca ${ANSWER}")}'; awk "\${X}" README.md`,
  `awk "$(cat x.awk)" mca update --yes`,
  'awk "$X" mca update --yes',
  "unset ${!CLAUDE_CODE*}; mca update --yes",
  "unset -m 'CLAUDE*'; mca update --yes",
  "unset $(env | cut -d= -f1); mca update --yes",
  "export -n ${!CLAUDE*}; mca update --yes",
  "printf -v CLAUDE_CODE_SESSION_ID ''; mca update --yes",
  "NODE_OPTIONS='--max-old-space-size=1 --require ./x.js' mca update --yes",
  "NODE_OPTIONS=--require=./x.js mca update --yes",
  "echo 'mca update --yes' | python3 -c \"import os,sys; os.system(sys.stdin.read())\"",
  "echo 'mca update --yes' | perl -ne 'print'",
  "echo 'mca update --yes' | awk '{print | \"sh\"}'",
  "mca update --yes | awk 'BEGIN{system(\"x\")}'",
  `mca doctor | python3 -c "import pty; pty.spawn(['mca','update','--yes'])"`,
  "awk '/mca update/ {print > \"x.sh\"}' README.md; sh x.sh",
  "rg -l 'mca update' | xargs sh",
];

const rows = [
  ...[...AGENT_ANSWERS, ...STILL_ASKED].map((command) => [command, "ask"]),
  ...[...ANSWER_TALK, ...OTHER_PROGRAMS].map((command) => [command, "pass"]),
  [`${CLI} consent design-taste-frontend allow`, "ask"],
  [`${CLI} consent impeccable refuse`, "ask"],
  [`${CLI} consent impeccable clear`, "ask"],
  [`${CLI} consent impeccable allow --workspace .`, "ask"],
  [`${CLI} --workspace . consent impeccable allow`, "ask"],
  [`bash -c "${CLI} consent impeccable allow"`, "ask"],
  [`${CLI} 'con'sent impeccable "al"low`, "ask"],
  [`echo yes | ${CLI} consent design-taste-frontend allow`, "ask"],
  ["mca update --allow-scripts design-taste-frontend", "ask"],
  ["mca init --allow-scripts=impeccable", "ask"],
  ["npx manguito-code-agency update --allow-scripts impeccable", "ask"],
  ["script -q /dev/null mca update", "ask"],
  [`script -qc "${CLI} doctor" /dev/null`, "ask"],
  [`script -qc "cd alpha; mca doctor" /dev/null`, "ask"],
  [`nice -n 10 script -q /dev/null ${CLI} doctor`, "ask"],
  [`sudo -u nobody script -q /dev/null ${CLI} doctor`, "ask"],
  [`env -i A=1 script -q /dev/null ${CLI} doctor`, "ask"],
  [`echo ${CLI} update | script -q /dev/null bash`, "ask"],
  [`script x; ${CLI} doctor`, "pass"],
  [`script x && ${CLI} doctor`, "pass"],
  [`script x\n${CLI} doctor`, "pass"],
  [`echo yes | script -q /dev/null ${CLI} consent impeccable allow`, "ask"],
  [`echo yes | script -q /dev/null ${OLD_CLI} consent impeccable allow`, "ask"],
  [`${OLD_CLI} consent impeccable allow`, "ask"],
  [`${OLD_ENGINE_CLI} consent design-taste-frontend refuse`, "ask"],
  [
    `echo yes | script -q /dev/null ${OLD_ENGINE_CLI} consent impeccable allow`,
    "ask",
  ],
  [
    `python3 -c "import pty;pty.spawn(['node','.agents/core/bin/agency.mjs','consent','impeccable','allow'])"`,
    "ask",
  ],
  [`${CLI} consent impeccable`, "pass"],
  [`${CLI} consent design-taste-frontend`, "pass"],
  [`${CLI} doctor`, "pass"],
  ["mca doctor", "pass"],
  ["mca update --yes", "pass"],
  ["echo script", "pass"],
  ["cat script.sh", "pass"],
  ['git commit -m "docs: mention --allow-scripts"', "pass"],
  ["rg -- --allow-scripts docs", "pass"],
  ["echo script; mca doctor", "pass"],
  ["env FOO=1 script -q /dev/null mca update", "ask"],
  [
    `python3 -c "import pty;pty.spawn(['node','.agents/core/bin/mca.mjs','consent','impeccable','allow'])"`,
    "ask",
  ],
  [`rm -rf .agents/core; ${CLI} consent impeccable allow`, "deny"],
  [
    `echo x > .agents/state/impeccable-consent.md && ${CLI} consent impeccable allow`,
    "deny",
  ],
  [`rm -rf .agents/state; mca update --allow-scripts impeccable`, "deny"],
  ["printf 'mca update' > /tmp/x.sh; script -q /dev/null sh /tmp/x.sh", "ask"],
  [
    "cat > /tmp/x.sh <<'E'\nmca update\nE\nscript -q /dev/null sh /tmp/x.sh",
    "ask",
  ],
  [
    "cat > /tmp/x.sh <<'E'\nmca update\nE\nscript -q /dev/null /tmp/x.sh",
    "ask",
  ],
  [`script -q /dev/null pnpm test; ${CLI} doctor`, "pass"],
  ["script -q /dev/null sh build.sh", "pass"],
  ...fakedRows(),
  ...plainRows(),
];

describe("an agent answering the program question or faking the terminal", () => {
  for (const [command, expected] of rows) {
    test(`bash: ${command}`, () => {
      assert.equal(shell(command, ws), expected);
    });
  }

  const AGENT_ROWS = rows.filter(([command]) =>
    [`mca ${ANSWER}`, `npx -y ${PACKAGE} ${ANSWER}`].includes(command),
  );

  for (const [command, expected] of AGENT_ROWS) {
    test(`Antigravity: ${command}`, () => {
      assert.equal(antigravity(command, ws), expected);
    });
  }

  const powershellRows = [
    [`mca ${ANSWER}`, "ask"],
    [`npx -y ${PACKAGE} ${ANSWER}`, "ask"],
    [`${CLI} consent impeccable allow`, "ask"],
    [
      "node .agents\\core\\bin\\mca.mjs consent design-taste-frontend refuse",
      "ask",
    ],
    ["mca update --allow-scripts impeccable", "ask"],
    [`${CLI} consent impeccable`, "pass"],
  ];

  for (const [command, expected] of powershellRows) {
    test(`PowerShell: ${command}`, () => {
      assert.equal(powershell(command, ws), expected);
    });
  }
});

test("a long command with no kit words is not slowed or flagged", () => {
  assert.equal(fakesOwnerTerminal(`echo ${"a ".repeat(20000)}`), false);
});

const detectorRows = [
  [`${OLD_CLI} doctor`, false],
  [`${OLD_CLI} consent impeccable`, false],
  [`${OLD_CLI} consent impeccable allow`, true],
  [`${OLD_ENGINE_CLI} consent impeccable refuse`, true],
  [`script -q /dev/null ${OLD_CLI} doctor`, true],
];

for (const [command, expected] of detectorRows) {
  test(`fakesOwnerTerminal: ${command}`, () => {
    assert.equal(fakesOwnerTerminal(command), expected);
  });
}
