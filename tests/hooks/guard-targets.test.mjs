import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { createShellChecker } from "../../payload/core/lib/hooks/guard-shell.mjs";
import { guardDriver, makeHookWorld } from "../helpers/hooks-fixture.mjs";

const world = makeHookWorld();
after(() => world.cleanup());
const { antigravity, powershell, shell } = guardDriver(world);
writeFileSync(
  join(world.workspace, "alpha", ".git", "HEAD"),
  "ref: refs/heads/main\n",
);
const URL = "https://example.com/x";
const SETTINGS_URL = "https://example.com/settings.json";

const downloads = [
  [`curl -o .claude/settings.json ${URL}`, "deny"],
  [`curl -o.mcp.json ${URL}`, "deny"],
  [`curl --output .agents/kit.json ${URL}`, "deny"],
  [`curl --output=.agents/kit.json ${URL}`, "deny"],
  [`curl -sSfLo .claude/settings.local.json ${URL}`, "deny"],
  [`curl --output-dir .claude -o settings.json ${URL}`, "deny"],
  [`curl -H 'a: b' ${URL} -o .agents/hooks.json 2>/dev/null`, "deny"],
  [`wget -O .claude/settings.json ${URL}`, "deny"],
  [`wget -qO.mcp.json ${URL}`, "deny"],
  [`wget --output-document .agents/kit.json ${URL}`, "deny"],
  [`wget --output-document=.agents/kit.json ${URL}`, "deny"],
  [`sudo curl -o .claude/settings.json ${URL}`, "deny"],
  [`wget -P .claude ${SETTINGS_URL}`, "deny"],
  [`wget -qP.claude ${SETTINGS_URL}`, "deny"],
  [`wget --directory-prefix=.claude ${SETTINGS_URL}?v=1`, "deny"],
  [`cd .claude && curl -O ${SETTINGS_URL}`, "deny"],
  [`cd .claude && wget ${SETTINGS_URL}`, "deny"],
  [`curl --output-dir .claude -O ${SETTINGS_URL}`, "deny"],
  [`curl -D .claude/settings.json ${URL}`, "deny"],
  [`curl -c .mcp.json ${URL}`, "deny"],
  [`curl --trace .mcp.json ${URL}`, "deny"],
  [`curl --stderr .agents/kit.json ${URL}`, "deny"],
  [`curl --etag-save .mcp.json ${URL}`, "deny"],
  [`curl --libcurl .mcp.json ${URL}`, "deny"],
  [`wget -o .mcp.json ${URL}`, "deny"],
  [`wget -a .mcp.json ${URL}`, "deny"],
  [`wget --save-cookies .mcp.json ${URL}`, "deny"],
  [`wget -e output_document=.mcp.json ${URL}`, "deny"],
  [
    `curl --output-dir .claude ${URL} -o settings.json --next --output-dir z ${URL} -o y`,
    "deny",
  ],
  [`cd .claude && wget -O /tmp/x ${SETTINGS_URL}`, "pass"],
  [`cd .claude && wget --spider ${SETTINGS_URL}`, "pass"],
  [`cd .claude && curl ${SETTINGS_URL}`, "pass"],
  [`wget -P vendor-dl ${SETTINGS_URL}`, "pass"],
  [`curl -sS -D - ${URL}`, "pass"],
  [`curl --header 'Referer: ${URL}/.mcp.json' -O ${URL}`, "pass"],
  [`wget --referer ${URL}/.mcp.json ${URL}`, "pass"],
  [`curl --key ./.mcp.json -O ${URL}`, "pass"],
  [`curl --user a/.mcp.json -O ${URL}`, "pass"],
  [`curl --upload-file ./.mcp.json -O ${URL}`, "pass"],
  [`curl -o out.json ${URL}`, "pass"],
  [`curl -o .agents/notes.json ${URL}`, "pass"],
  [`curl -s -o - ${URL}`, "pass"],
  [`curl -d -o.mcp.json ${URL}`, "pass"],
  [`wget -qO- ${URL}`, "pass"],
  [`wget -o fetch.log ${URL}`, "pass"],
  [`cd /somewhere-else; curl -o kit.json ${URL}`, "pass"],
];

const MANY_STARTS = Array.from({ length: 220 }, (_, at) => `d${at}`).join(" ");

const found = [
  [String.raw`find . -exec rm -rf ~ \;`, "deny"],
  ["find .agents -delete", "deny"],
  ["find ~ -delete", "deny"],
  ["find .agents -exec rm {} +", "deny"],
  [String.raw`find .claude -execdir rm -rf {} \;`, "deny"],
  [String.raw`find . -ok rm -rf ~ \;`, "deny"],
  [String.raw`find . -okdir git push --force origin main \;`, "deny"],
  ["find .agents -mindepth 1 -delete", "deny"],
  ["find .agents -delete -name x", "deny"],
  ["find -L .agents -maxdepth 1 -delete", "deny"],
  [String.raw`find . -exec sudo rm -rf ~ \;`, "deny"],
  [String.raw`find . -name x -exec rm -rf ~ \;`, "deny"],
  [String.raw`find . -exec true \; -exec rm -rf ~ \;`, "deny"],
  ["find . -name '*.log' -delete", "pass"],
  ["find . -name '*.log' -exec rm {} +", "pass"],
  ["find dist -delete", "pass"],
  ["find . -type f -exec grep -l x {} +", "pass"],
  ["find . -exec prettier --write {} +", "pass"],
  ["find . -type d -name node_modules -prune -exec rm -rf {} +", "pass"],
  [String.raw`find . -type f -exec sed -i s/a/b/ {} \;`, "pass"],
  ["find . -newer a -print", "pass"],
  ["find /tmp/build -exec rm -rf {} +", "pass"],
  [String.raw`find ~ -exec sh -c 'test -d {} && rm -rf {}' \;`, "deny"],
  ["find .agents/core -exec sed -i s/a/b/ {} +", "deny"],
  [
    String.raw`find .claude/settings.json -type f -exec truncate -s 0 {} \;`,
    "deny",
  ],
  [String.raw`find .claude -type f -exec cp x {} \;`, "deny"],
  [String.raw`find .agents -type f -exec tee {} \;`, "deny"],
  [String.raw`find .agents -type f -exec unlink {} \;`, "deny"],
  [String.raw`find .agents -type f -exec mv {} /tmp \;`, "deny"],
  [String.raw`find . -type f -exec sh -c 'rm -f {}' \;`, "deny"],
  [String.raw`find . -maxdepth 1 -exec mv {} old/ \;`, "deny"],
  [String.raw`find . -maxdepth 1 -type f -exec mv {} old/ \;`, "pass"],
  [String.raw`find . -type f -exec mv {} {}.bak \;`, "pass"],
  [String.raw`find .agents -type f -exec cat {} \;`, "pass"],
  ["find . -type f -exec chmod 644 {} +", "pass"],
  [`find ${MANY_STARTS} -exec rm {} +`, "ask"],
  [`find ${MANY_STARTS} -exec rm {} +; rm -rf ~`, "deny"],
];

const fed = [
  ["xargs < list.txt rm -f", "ask"],
  ["xargs -n1 < list.txt rm", "ask"],
  ["cat list.txt | xargs 2>/dev/null rm -f", "ask"],
  ["xargs<list.txt rm", "ask"],
  ["ls | xargs 2>/dev/null bash", "ask"],
  ["timeout 2>/dev/null 5 rm -rf ~", "deny"],
  ["nice -n 2>log 5 rm -rf ~", "deny"],
  ["FOO=1 timeout 2>/dev/null 5 rm -rf ~", "deny"],
  ["xargs < list.txt grep x", "pass"],
  ["ls | xargs -n1 echo 2>/dev/null", "pass"],
  ["timeout 2>/dev/null 5 ls", "pass"],
  ["timeout 5 pnpm test 2>&1 | tail -n 5", "pass"],
];

const typed = [
  ["find . -type f -delete", "deny"],
  ["find ~ -type f -delete", "deny"],
  ["find / -type d -delete", "pass"],
  ["find .agents -type f -delete", "deny"],
  ["find .claude -type l -delete", "deny"],
  ["find . -type d -delete", "pass"],
  ["find . -type l -delete", "deny"],
  ["find . -type d,l -delete", "deny"],
  ["find .agents -type l -delete", "deny"],
  ["find .agents/core -type l -delete", "deny"],
  ["find ~ -type l -delete", "deny"],
  ["find / -type l -delete", "deny"],
  ["find . -type l -exec rm {} \\;", "deny"],
  ["find . -type l -exec unlink {} \\;", "deny"],
  ["find .agents -type l -exec unlink {} +", "deny"],
  ["find .agents/core -type l -exec unlink {} \\;", "deny"],
  ["find node_modules/.bin -type l -delete", "pass"],
  ["find dist -type l -delete", "pass"],
  ["find dist -type l -exec unlink {} \\;", "pass"],
  ["find . -type d,f -delete", "deny"],
  ["find . -maxdepth 1 -type f -delete", "deny"],
  ["find . ! -type d -delete", "deny"],
  ["find . -not -type l -delete", "deny"],
  ["find . -type d -o -delete", "deny"],
  ["find . -delete -type d", "deny"],
  ["find . -type d -exec rm -rf {} +", "deny"],
  ["find .claude/settings.json -type f,l -delete", "deny"],
  ["find . -type f -exec rm {} +", "deny"],
  [String.raw`find ~ -type f -exec sudo rm -f {} \;`, "deny"],
  ["cd alpha && find . -type f -delete", "deny"],
  ["cd alpha/src && find . -type f -delete", "pass"],
  ["find dist -type f -delete", "pass"],
  ["find /tmp/build -type f -exec rm {} +", "pass"],
  ["find . -type f -name '*.log' -delete", "pass"],
  ["find . -type f -size +1M -delete", "pass"],
  ["find . -type s -delete", "pass"],
  ["find . -type f -exec grep rm {} +", "pass"],
];

const redirected = [
  ["cp x .claude/settings.json 2>/dev/null", "deny"],
  ["cp x .claude/settings.json 2> >(tee err.log)", "deny"],
  ["cp x .claude/settings.json > >(tee out.log) 2>&1", "deny"],
  ["cd alpha && git push -f > >(tee a b)", "deny"],
  ["cp x .claude/settings.json # c", "deny"],
  ["ln -s x .mcp.json # c", "deny"],
  ["git -C alpha push -f # c", "deny"],
  ["cp x notes 2> >(tee e) # copy", "pass"],
  ["diff <(sort a) <(sort b) # compare", "pass"],
  ["cp x .claude/settings.json >log", "deny"],
  ["cp x .claude/settings.json > log", "deny"],
  ["ln -sf x .mcp.json 2>&1", "deny"],
  ["install x .claude/settings.json 2>/dev/null", "deny"],
  ["rsync x .claude/settings.json &>log", "deny"],
  ["cp templates/*.md .claude/ 2>/dev/null", "ask"],
  ["rsync -a up/ .agents/ >/dev/null 2>&1", "ask"],
  ["&>log mv x .agents/kit.json", "deny"],
  ["&>log tee .claude/settings.json", "deny"],
  ["&>log dd of=.mcp.json if=x", "deny"],
  ["&>log cd .agents && rm kit.json", "deny"],
  ["&>log cd alpha && git push -f", "deny"],
  ["tar -xzf p.tgz -C 2>/dev/null .claude", "ask"],
  ["unzip p.zip -d >log .claude", "ask"],
  ["git clone https://github.com/a/b 2>/dev/null .agents", "ask"],
  ["git 2>/dev/null push --force origin main", "deny"],
  ["git >log push origin :main", "deny"],
  ["git 2>/dev/null reset --hard", "ask"],
  ['cmd /c ">nul del .mcp.json"', "deny"],
  ['cmd /c "del >nul .mcp.json"', "deny"],
  ['cmd /c "rename <in x .mcp.json"', "deny"],
  ['cmd /c "rename x >nul 2>&1 .mcp.json"', "deny"],
  ['cmd /c "ren >nul .mcp.json y"', "deny"],
  ['cmd /c "ren >nul"', "ask"],
  ["cp x notes.txt 2>/dev/null", "pass"],
  ["cp .claude/settings.json backup.json >log 2>&1", "pass"],
  ["git log >out.txt 2>&1", "pass"],
];

const rows = [...downloads, ...found, ...typed, ...fed, ...redirected];

describe("download, find and redirected command targets", () => {
  for (const [command, expected] of rows) {
    test(`bash: ${command}`, () => {
      assert.equal(shell(command), expected);
    });
    test(`Antigravity: ${command}`, () => {
      assert.equal(antigravity(command), expected);
    });
  }

  for (const [command, expected] of [
    ["find . -delete", "deny"],
    ["find . -type f -delete", "deny"],
    ["find dist -delete", "pass"],
    ["find . -name '*.log' -delete", "pass"],
    ["find . -type d -delete", "pass"],
    [`curl.exe -o .claude/settings.json ${URL}`, "deny"],
    [`curl.exe --output .mcp.json ${URL}`, "deny"],
    [`curl.exe -o out.json ${URL}`, "pass"],
  ]) {
    test(`PowerShell: ${command}`, () => {
      assert.equal(powershell(command), expected);
    });
  }
});

describe("a refused find says how to narrow it", () => {
  const check = createShellChecker(
    {
      config: {},
      workspace: world.workspace,
      homedir: world.home,
      repoDirs: () => [],
    },
    () => null,
    () => null,
  );
  for (const [command, dialect] of [
    ["find . -type f -delete", "bash"],
    ["find . -type f -exec rm {} +", "bash"],
    ["find . -delete", "powershell"],
  ]) {
    test(`${dialect}: ${command}`, () => {
      const found = check(command, world.workspace, dialect);
      assert.match(found.message, /Add a test such as -name/);
    });
  }
});
