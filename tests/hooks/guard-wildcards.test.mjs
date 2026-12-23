import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { patternList } from "../../payload/core/lib/hooks/shell-patterns.mjs";
import { guardDriver, makeHookWorld } from "../helpers/hooks-fixture.mjs";

const world = makeHookWorld();
const listed = makeHookWorld({
  kit: {
    gates: {
      guard: {
        readOnlyPaths: [
          "**/*.env",
          "**/node_modules/**",
          "conf/*.json",
          "docs/**",
          "api/**.md",
          "gen**/x.ts",
          "package.json",
        ],
      },
    },
  },
});
after(() => [world, listed].forEach((made) => made.cleanup()));

for (const skill of ["mca-plan", "impeccable"]) {
  const real = join(world.workspace, ".agents", "skills", skill);
  const links = join(world.workspace, ".claude", "skills");
  mkdirSync(real, { recursive: true });
  mkdirSync(links, { recursive: true });
  symlinkSync(real, join(links, skill), "junction");
}

const DENY = [
  "touch .agents/kit.jso?",
  "touch .agents/kit.json*",
  "touch .agents/*.json",
  "touch .agents/kit.jso[n]",
  "touch .agents/kit.jso[!x]",
  "touch .agents/kit.jso[[:alpha:]]",
  "touch .agents/kit.jso{n..n}",
  "touch .agents/kit.{json,x}",
  "touch {.agents,x}/kit.json",
  "touch .agent?/kit.json",
  "touch .a*/kit.json",
  "touch ../*/.mcp.json",
  "touch .*.json",
  "shopt -s dotglob; touch *mcp.json",
  "setopt globdots && touch *mcp.json",
  "touch .claude/settings*",
  "touch .claude/*.json",
  "touch .agents/skills/*/SKILL.md",
  "echo x > .agents/kit.jso?",
  "echo x >> .mcp.jso?",
  "echo x > .mcp.{json,x}",
  "tee .agents/hooks.jso? < a",
  "cp a .agents/kit.jso?",
  "cp a .agents/{x,kit.json}",
  "mv a .mcp.jso?",
  "ln -s a .mcp.jso?",
  "install a .mcp.jso?",
  "dd if=a of=.mcp.jso?",
  "sed -i s/a/b/ .mcp.jso?",
  "chmod +x .agents/cor?/bin/x",
  "rm .mcp.{json,x}",
  "rm -rf .agent{s,}",
  "rm -rf {~,x}",
  "git push -f origin {main,x}",
  "curl -o .mcp.jso? http://x",
  "wget -O .mcp.jso? http://x",
  "cd .agents && touch kit.jso?",
  "sudo touch .mcp.jso?",
  "bash -c 'touch .mcp.jso?'",
  "find . -name x -exec touch .mcp.jso? \\;",
  "git reset --hard; touch .mcp.jso?",
];

const SPACED_AND_CLASSES = [
  `touch "${world.workspace}/My Projects/.."/.agents/kit.{json,bak}`,
  `rm -rf "${world.workspace}/My Projects/.."/{.agents,x}`,
  'touch .agents/{"a b",kit.json}',
  'rm -f .agents/{kit.json,"old notes.md"}',
  'rm -rf {"my dir",.agents}',
  "bash -c 'rm -rf {.agents,x}'",
  'echo "$(rm -rf {.agents,x})"',
  "cat <<EOF\ndon't\nEOF\nrm -rf {.agents,x}",
  "echo x > .mcp.{json,bak}",
  "touch .agents/{}x,kit.json}",
  "touch .mcp.[!J]son",
  "F=.mcp.jso?; touch $F",
  "F='x .mcp.*'; touch $F",
  "touch .mcp.[!A-Z]son",
  "touch .agents/kit.jso{p..m}",
  "touch .agents/kit.jso{z..a}",
  "touch .agents/kit.jso{Z..a}",
];

const LINKED_SKILLS = [
  "sed -i '' s/a/b/ .claude/skills/*/SKILL.md",
  "sed -i '' s/a/b/ .claude/skills/mca-*/SKILL.md",
  "rm .claude/skills/mca-*/SKILL.md",
  "rm -rf .claude/skills/mca-*/",
  "touch .claude/skills/impeccabl?/SKILL.md",
];

const CARRIED = [
  "cp x/.mcp.jso? .",
  "cp x/{.mcp.jso?,a} .",
  "mv x/.mcp.jso? .",
];

const ARITHMETIC_TICKS = [
  'echo $(( `rm -rf \\"$HOME\\"` + 1 ))',
  '(( x = `rm -rf \\"$HOME\\"` ))',
  'echo $[ `rm -rf \\"$HOME\\"` + 1 ]',
];

const ASK = [
  "tar -xf a.tar -C .agent?",
  "unzip a.zip -d .claud?",
  "cp -r t/. .claud?",
  "cp x/.* .",
  "cp ../template/.??* .",
  "cp x/*.md .claude/",
  "rm .claude/skills/*",
  `touch ${"a".repeat(1100)}*`,
  `touch ${"{a,b}".repeat(12)}`,
];

const PASS = [
  "ls *.js",
  "git add src/*.ts",
  "rm dist/*.map",
  'prettier --write "src/**/*.ts"',
  "rm -rf dist/*",
  "touch src/*.ts",
  "chmod +x scripts/*.sh",
  "cp src/*.ts dist/",
  "mkdir -p src/{a,b,c}",
  "touch file{1..100}.txt",
  "cp .mcp.json{,.bak}",
  "cp -r t/. .claud{e,x}",
  "sed -i s/1/2/ *.json",
  "touch app/[id]/page.tsx",
  "touch **/*.pyc",
  "cp templates/* .",
  "rm -rf .claude/skills/my-*",
  "git commit -m 'fix: {a,b} and {.agents,x}'",
  "node -e 'const {a,b} = x; const {c,d} = y'",
  "jq '{name, id}' a.json",
  "awk '{print $1, $2}' a.txt",
  "touch .agents/skills/mine-*",
  'curl -d \'{"a":[{"x":1,"y":2},{"x":3,"y":4}]}\' http://x',
];

const QUOTED_TICKS = [
  'echo "`rm -rf \\"$HOME\\"`"',
  'x="`rm -rf \\"$HOME\\"`"',
  'echo "${a:-`rm -rf \\"$HOME\\"`}"',
  'echo "`echo \\"\\`rm -rf \\\\\\"$HOME\\\\\\"\\`\\"`"',
  'bash -c \'echo "`rm -rf \\"$HOME\\"`"\'',
  'echo "`git push -f origin \\"main\\"`"',
  'echo "`touch \\".agents/kit.json\\"`"',
  'echo "`touch \\".agents/kit.jso?\\"`"',
];

const QUOTED_TICK_DATA = [
  'echo "`grep \\"foo bar\\" README.md`"',
  'echo "`date +\\"%F\\"`"',
  'echo `rm -rf \\"$HOME\\"`',
  "echo '`rm -rf \\\"$HOME\\\"`'",
];

const CUSTOM = [
  ["touch prod.env", "deny"],
  ["touch conf/a.jso?", "ask"],
  ["touch ?.en?", "ask"],
  ["rm config/prod.*", "ask"],
  ["touch */index.ts", "deny"],
  ["touch x/*/y.js", "ask"],
  ["touch api/a/b.m?", "ask"],
  ["touch api/a/b.?d", "ask"],
  ["touch gen1/y/x.t?", "deny"],
  ["touch gen1/x.t?", "deny"],
  ["cp templates/* .", "ask"],
  ["mv build/* .", "ask"],
  ["cp x/*.json .", "ask"],
  ["cp x/packag?.json .", "deny"],
  ["cp x/?ackage.json .", "deny"],
  ["cp x/[p]ackage.json .", "deny"],
  ["cp x/p* .", "ask"],
  ["cp x/pa* .", "ask"],
  ["cp x/p** .", "ask"],
  ["cp x/.mcp.jso? .", "deny"],
  ["rm dist/*", "pass"],
  ["rm dist/*.map", "pass"],
];

const table = (title, made, rows) =>
  describe(title, () => {
    const { antigravity, shell } = guardDriver(made);
    for (const [command, verdict] of rows) {
      test(`${JSON.stringify(command).slice(0, 80)} is ${verdict}`, () => {
        assert.equal(shell(command), verdict);
        assert.equal(antigravity(command), verdict);
      });
    }
  });

const all = (commands, verdict) => commands.map((line) => [line, verdict]);

table("a wildcard or brace path is judged", world, [
  ...all(DENY, "deny"),
  ...all(SPACED_AND_CLASSES, "deny"),
  ...all(LINKED_SKILLS, "deny"),
  ...all(CARRIED, "deny"),
  ...all(ASK, "ask"),
  ...all(PASS, "pass"),
]);
table("backticks inside double quotes are unescaped", world, [
  ...all(QUOTED_TICKS, "deny"),
  ...all(ARITHMETIC_TICKS, "deny"),
  ...all(QUOTED_TICK_DATA, "pass"),
]);
table("wildcards against a custom list", listed, CUSTOM);

describe("PowerShell wildcard writes", () => {
  const { powershell } = guardDriver(world);
  for (const [command, verdict] of [
    ["Set-Content .mcp.jso? x", "deny"],
    ["Set-Content *.json x", "deny"],
    ["echo x > .mcp.jso?", "deny"],
    ["Set-Content *.txt x", "pass"],
    ["Copy-Item x/.mcp.jso? .", "deny"],
    ["Move-Item x/.* .", "ask"],
    ["Move-Item x/.mcp.jso? .", "deny"],
    ["Copy-Item x/*.md .claude/", "pass"],
    ["Copy-Item x/*.json .claude/", "ask"],
  ]) {
    test(`${command} is ${verdict}`, () => {
      assert.equal(powershell(command), verdict);
    });
  }
});

const many = (count, make) =>
  Array.from({ length: count }, (_, at) => make(at)).join(" ");

const SLOW_HEADS = {
  classes: `touch ${many(30, () => `.agents/${"[[:".repeat(290)}`)}`,
  braces: `echo ${many(30, () => `${"{,}".repeat(7)}${"{".repeat(980)}`)}`,
  combos: `touch ${many(15, () => "{a,b}".repeat(8))}`,
  wildcards: `touch ${many(380, (at) => `a${at}/*b*c*d*/x*`)}`,
  stars: `touch ${many(15, () => "*a".repeat(500))}`,
};

const LATER = [
  "; rm -rf ~",
  "; touch .agents/kit.json",
  "; curl -o .agents/kit.json http://x",
  "; echo $(rm -rf ~)",
  "; touch .mcp.jso?",
  "; rm -rf {.agents,x}",
];

describe("slow patterns never hide a later command", () => {
  const { shell } = guardDriver(world);
  for (const [name, head] of Object.entries(SLOW_HEADS)) {
    for (const later of LATER) {
      test(`${name}${later} is deny`, () => {
        const from = process.cpuUsage();
        assert.equal(shell(head + later), "deny");
        const { user, system } = process.cpuUsage(from);
        assert.ok((user + system) / 1000 < 2500);
      });
    }
  }
});

describe("pattern matching stays bounded", () => {
  const match = patternList([
    { root: join("/", "ws"), glob: ".agents/core/**" },
  ]);
  for (const [name, path] of [
    ["stars", `/ws/${"*".repeat(900)}`],
    ["brackets", `/ws/${"[".repeat(900)}`],
    ["classes", `/ws/${"[[:".repeat(300)}`],
    ["segments", `/ws/${"**/".repeat(300)}*`],
    ["too long", `/ws/${"a/".repeat(9000)}*`],
  ]) {
    test(name, () => {
      const started = Date.now();
      match(path);
      assert.ok(Date.now() - started < 1000);
    });
  }
});
