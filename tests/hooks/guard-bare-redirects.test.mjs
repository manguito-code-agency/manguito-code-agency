import { after, describe, test } from "node:test";
import { makeHookWorld } from "../helpers/hooks-fixture.mjs";
import { assertSpawnedDecision } from "../helpers/spawned-guard.mjs";

const world = makeHookWorld();
after(() => world.cleanup());

const PASS_BY_PATH = {
  "claude-bash": "empty",
  "claude-powershell": "empty",
  antigravity: "allow",
};

const bash = [
  ["&>x", "pass"],
  ["&>>x", "pass"],
  [">x", "pass"],
  ["2>&1", "pass"],
  ["< x", "pass"],
  ["&>", "pass"],
  [">", "pass"],
  ["&> /dev/null", "pass"],
  ["true && &>x", "pass"],
  ["true &&&>>x", "pass"],
  ["make &&&>build.log", "pass"],
  ["a ;&>x", "pass"],
  ["a & &>x", "pass"],
  ["a ||&>x", "pass"],
  ["&> x; &> y", "pass"],
  ["exec &> log.txt", "pass"],
  ["exec &>>/var/log/x.log", "pass"],
  ["exec > >(tee -a log) 2>&1", "pass"],
  ["sudo &>x", "pass"],
  ["env &>x", "pass"],
  ["nohup &>x", "pass"],
  ["time &>x", "pass"],
  ["! &>x", "pass"],
  ["A=1 &>x", "pass"],
  ["&>a x=1 &>b y=1 &>c", "pass"],
  ["(&>x)", "pass"],
  ["(cd a && make) &> build.log", "pass"],
  ["{ make; make test; } &> build.log", "pass"],
  ["for f in a b; do echo $f; done &> out.log", "pass"],
  ["while true; do &>x; done", "pass"],
  ["if true; then ls; fi &>/dev/null", "pass"],
  ["case a in a) &>x;; esac", "pass"],
  ["f(){ &>x; }; f", "pass"],
  ['bash -c "exec &> x"', "pass"],
  ["(ls) &>log", "pass"],
  ["{ ls; pwd; } &>log", "pass"],
  ["if true; then ls; fi &>>log", "pass"],
  ["&>x &>y ls", "pass"],
  ["exec &>log; if true; then rm -rf ~; fi", "deny"],
  ["&>x; if true; then rm -rf ~; fi", "deny"],
  ["exec &> .agents/kit.json", "deny"],
  ["{ ls; } &> .mcp.json", "deny"],
  ["&> .claude/settings.json", "deny"],
];

const cmd = [
  ['cmd /c ">x"', "pass"],
  ['cmd /c "&>x"', "pass"],
  ['cmd /c ">"', "pass"],
  ['cmd /c "<"', "pass"],
  ['cmd /c "2>&1"', "pass"],
  ['cmd /c "dir & >nul"', "pass"],
  ['cmd //c ">>x 2>&1"', "pass"],
];

const powershell = [
  ["&>x", "pass"],
  [">x", "pass"],
  [">> a.log", "pass"],
  ["*> log.txt", "pass"],
  ["2>&1", "pass"],
  ["dir; >x", "pass"],
  ["dir && >x", "pass"],
  ["& >x", "pass"],
  [". >x", "pass"],
  ["& { dir } *> x", "pass"],
  ["if ($true) { dir } > x", "pass"],
  ["foreach ($i in 1) { $i } >> x", "pass"],
  ["function f {} > x", "pass"],
  ["*> .mcp.json", "deny"],
];

const TABLES = [
  ["claude-bash", [...bash, ...cmd]],
  ["antigravity", [...bash, ...cmd]],
  ["claude-powershell", [...powershell, ...cmd]],
];

describe("redirects with no command answer inside the kill budget", () => {
  for (const [path, rows] of TABLES) {
    for (const [command, expected] of rows) {
      test(`${path}: ${command}`, () => {
        const decision = expected === "pass" ? PASS_BY_PATH[path] : expected;
        assertSpawnedDecision(world, path, command, decision);
      });
    }
  }
});
