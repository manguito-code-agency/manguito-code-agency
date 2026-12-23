import { after, test } from "node:test";
import assert from "node:assert/strict";
import { guardDriver, makeHookWorld } from "../helpers/hooks-fixture.mjs";
import { nativePath, slashPath } from "../helpers/platform.mjs";

const world = makeHookWorld();
after(() => world.cleanup());
const ws = world.workspace;
const typedWs = slashPath(ws);
const { shell, powershell } = guardDriver(world);
const CLI = ".agents/core/bin/mca.mjs";

const alpha = `${ws}/alpha`;

const keywordCases = [
  ["builtin cd", `builtin cd alpha && node ${CLI} doctor`, ws, "ask"],
  [
    "command builtin cd",
    `command builtin cd alpha && node ${CLI} doctor`,
    ws,
    "ask",
  ],
  ["a cd in a brace group", `{ cd alpha; } && node ${CLI} doctor`, ws, "ask"],
  [
    "a cd and the CLI in a brace group",
    `{ cd alpha && node ${CLI} doctor; }`,
    ws,
    "ask",
  ],
  [
    "a cd as an if condition",
    `if cd alpha; then node ${CLI} doctor; fi`,
    ws,
    "ask",
  ],
  ["a cd after a bang", `! cd alpha; node ${CLI} doctor`, ws, "ask"],
  [
    "a cd in a for body",
    `for d in alpha; do cd alpha; done; node ${CLI} doctor`,
    ws,
    "ask",
  ],
  [
    "a cd in a case clause",
    `case x in x) cd alpha;; esac; node ${CLI} doctor`,
    ws,
    "ask",
  ],
  [
    "a cd in an if body after another command",
    `if true; then echo; cd alpha; fi; node ${CLI} doctor`,
    ws,
    "ask",
  ],
  ["a cd through eval", `eval cd alpha && node ${CLI} doctor`, ws, "ask"],
  [
    "a cd through a quoted eval",
    `eval 'cd alpha' && node ${CLI} doctor`,
    ws,
    "ask",
  ],
  ["a cd inside eval", `eval 'cd alpha; node ${CLI} doctor'`, ws, "ask"],
  [
    "a cd through a function",
    `f(){ cd alpha; }; f; node ${CLI} doctor`,
    ws,
    "ask",
  ],
  [
    "a cd through a function in an if",
    `f(){ cd alpha; }; if true; then f; fi; node ${CLI} doctor`,
    ws,
    "ask",
  ],
  [
    "a cd through a function called twice",
    `f(){ cd alpha; }; f; f; node ${CLI} doctor`,
    ws,
    "ask",
  ],
  [
    "a function whose body runs the CLI",
    `cd alpha; f(){ node ${CLI} doctor; }; f`,
    ws,
    "ask",
  ],
  [
    "a subshell function that runs the CLI",
    `f() ( cd alpha; node ${CLI} doctor ); f`,
    ws,
    "ask",
  ],
  [
    "a cd that a later else undoes",
    `if true; then cd ..; else node ${CLI} doctor; fi`,
    alpha,
    "ask",
  ],
  [
    "a cd back that an if may skip",
    `if true; then cd ..; fi; node ${CLI} doctor`,
    alpha,
    "ask",
  ],
  [
    "a cd back that a later command in an if makes",
    `if true; then echo; cd ..; fi; node ${CLI} doctor`,
    alpha,
    "ask",
  ],
  [
    "a cd back in a case clause",
    `case x in x) cd ..;; esac; node ${CLI} doctor`,
    alpha,
    "ask",
  ],
  [
    "a loop that runs the CLI before it moves",
    `while true; do node ${CLI} doctor; cd alpha; done`,
    ws,
    "ask",
  ],
  [
    "a for loop that runs the CLI before it moves",
    `for d in a b; do node ${CLI} doctor; cd alpha; done`,
    ws,
    "ask",
  ],
  [
    "a loop that moves through a function",
    `f(){ cd alpha; }; while true; do node ${CLI} doctor; f; done`,
    ws,
    "ask",
  ],
  [
    "a function that shadows cd",
    `cd(){ true; }; cd ..; node ${CLI} doctor`,
    alpha,
    "ask",
  ],
  [
    "a cd back through a function",
    `f(){ cd ..; }; f; node ${CLI} doctor`,
    alpha,
    "ask",
  ],
  [
    "a cd back in a brace group",
    `{ cd ..; }; node ${CLI} doctor`,
    alpha,
    "ask",
  ],
  [
    "builtin cd back to the root",
    `builtin cd .. && node ${CLI} doctor`,
    alpha,
    "ask",
  ],
  [
    "the CLI in a brace group from the root",
    `{ node ${CLI} doctor; }`,
    ws,
    "pass",
  ],
  [
    "the CLI in an if from the root",
    `if true; then node ${CLI} doctor; fi`,
    ws,
    "pass",
  ],
  [
    "the CLI in a for from the root",
    `for x in a; do node ${CLI} doctor; done`,
    ws,
    "pass",
  ],
  [
    "the CLI in a function from the root",
    `f(){ node ${CLI} doctor; }; f`,
    ws,
    "pass",
  ],
  [
    "an if that never moves",
    `if true; then echo hi; fi; node ${CLI} doctor`,
    ws,
    "pass",
  ],
  [
    "a loop that never moves",
    `for x in a; do echo $x; done; node ${CLI} doctor`,
    ws,
    "pass",
  ],
  [
    "another script after a loop that moves",
    `for d in a; do cd alpha; done; node scripts/build.mjs`,
    ws,
    "pass",
  ],
  [
    "another script after a cd in an if",
    `if true; then cd alpha; fi; node scripts/build.mjs`,
    ws,
    "pass",
  ],
  [
    "a folder with the CLI below it",
    "cd alpha/.agents && node core/bin/mca.mjs doctor",
    ws,
    "ask",
  ],
  [
    "a folder with the CLI two levels down",
    "cd alpha/.agents/core && node bin/mca.mjs doctor",
    ws,
    "ask",
  ],
  [
    "the CLI's own folder",
    "cd alpha/.agents/core/bin && node mca.mjs doctor",
    ws,
    "ask",
  ],
  [
    "the CLI's own folder by dot",
    "cd alpha/.agents/core/bin && node ./mca.mjs doctor",
    ws,
    "ask",
  ],
  [
    "the root's own kit folder",
    "cd .agents && node core/bin/mca.mjs doctor",
    ws,
    "pass",
  ],
  [
    "the root's own CLI folder",
    "cd .agents/core/bin && node mca.mjs doctor",
    ws,
    "pass",
  ],
  [
    "a relative CLI from a child kit folder",
    "node core/bin/mca.mjs doctor",
    `${ws}/alpha/.agents`,
    "ask",
  ],
  [
    "a bare CLI from a child CLI folder",
    "node mca.mjs doctor",
    `${ws}/alpha/.agents/core/bin`,
    "ask",
  ],
  [
    "a relative CLI from the root's kit folder",
    "node core/bin/mca.mjs doctor",
    `${ws}/.agents`,
    "pass",
  ],
  [
    "a script of the same name in a child repo",
    "cd alpha && node scripts/mca.mjs doctor",
    ws,
    "pass",
  ],
  [
    "an unknown folder and a partial path",
    "cd $R && node core/bin/mca.mjs doctor",
    ws,
    "ask",
  ],
  [
    "an unknown folder and a bare name",
    "cd $R && node mca.mjs doctor",
    ws,
    "ask",
  ],
  [
    "an unknown folder and an unrelated script",
    "cd $R && node scripts/build.mjs",
    ws,
    "pass",
  ],
  [
    "an unknown folder and an upward path",
    "cd $R && node ../core/bin/mca.mjs doctor",
    ws,
    "ask",
  ],
  [
    "an unknown folder and the root's absolute copy",
    `cd $R && node ${typedWs}/${CLI} doctor`,
    ws,
    "pass",
  ],
];

const powershellFolderCases = [
  [
    "a subexpression target",
    `cd (Join-Path . alpha); node ${CLI} doctor`,
    ws,
    "ask",
  ],
  [
    "a subexpression target in Set-Location",
    `Set-Location (Join-Path . alpha); node ${CLI} doctor`,
    ws,
    "ask",
  ],
  ["a wildcard target", `cd al*; node ${CLI} doctor`, ws, "ask"],
  ["a cd to the previous folder", `cd -; node ${CLI} doctor`, ws, "ask"],
  ["a bare cd", `cd; node ${CLI} doctor`, ws, "ask"],
  ["a provider path", `cd Env:\\; node ${CLI} doctor`, ws, "ask"],
  ["an unknown parameter", `cd -StackName x; node ${CLI} doctor`, ws, "ask"],
  ["a second path", `cd alpha beta; node ${CLI} doctor`, ws, "ask"],
  ["a tilde user", `cd ~someone; node ${CLI} doctor`, ws, "ask"],
  ["a variable target", `sl "$X"; node ${CLI} doctor`, ws, "ask"],
  [
    "Push-Location with a subexpression",
    `Push-Location (Get-Location); node ${CLI} doctor`,
    ws,
    "ask",
  ],
  [
    "a plain target back to the root",
    `cd ..; node ${CLI} doctor`,
    alpha,
    "pass",
  ],
  ["a plain dot target", `cd .; node ${CLI} doctor`, ws, "pass"],
  ["a quoted plain target", "cd 'alpha'; node scripts/build.mjs", ws, "pass"],
  [
    "a -Path target back to the root",
    `cd -Path ..; node ${CLI} doctor`,
    alpha,
    "pass",
  ],
  [
    "Push-Location with no path",
    `Push-Location; node ${CLI} doctor`,
    ws,
    "pass",
  ],
  [
    "a relative CLI from a child kit folder",
    "node core/bin/mca.mjs doctor",
    `${ws}/alpha/.agents`,
    "ask",
  ],
];

const cases = [
  [
    "a stray 0.2.x copy at the workspace path",
    "node .agents/core/bin/agency.mjs doctor",
    ws,
    "ask",
  ],
  [
    "a stray 0.2.x copy by absolute path",
    `node ${typedWs}/.agents/core/bin/agency.mjs doctor`,
    ws,
    "ask",
  ],
  ["the workspace copy from the root", `node ${CLI} git check x`, ws, "pass"],
  [
    "the workspace copy by absolute path",
    `node ${typedWs}/${CLI} git check x`,
    `${ws}/alpha`,
    "pass",
  ],
  [
    "a relative copy from a child repo",
    `node ${CLI} git check x`,
    `${ws}/alpha`,
    "ask",
  ],
  [
    "a cd into a child repo first",
    `cd alpha && node ${CLI} git check alpha --for ship`,
    ws,
    "ask",
  ],
  [
    "a dot-slash copy from a child repo",
    `node ./${CLI} doctor`,
    `${ws}/alpha`,
    "ask",
  ],
  [
    "a child repo copy by absolute path",
    `node ${typedWs}/alpha/${CLI} doctor`,
    ws,
    "ask",
  ],
  [
    "a cd back to the root",
    `cd alpha && cd .. && node ${CLI} doctor`,
    ws,
    "pass",
  ],
  [
    "another script in a child repo",
    "node scripts/build.mjs",
    `${ws}/alpha`,
    "pass",
  ],
  [
    "--require before the script",
    `node --require x ${CLI} doctor`,
    `${ws}/alpha`,
    "ask",
  ],
  [
    "-r before the script",
    `node -r ./x.cjs ${CLI} doctor`,
    `${ws}/alpha`,
    "ask",
  ],
  [
    "--import before the script",
    `node --import x ${CLI} doctor`,
    `${ws}/alpha`,
    "ask",
  ],
  [
    "--env-file before the script",
    `node --env-file .env ${CLI} doctor`,
    `${ws}/alpha`,
    "ask",
  ],
  ["--require from the root", `node --require x ${CLI} doctor`, ws, "pass"],
  ["--require into a child repo", `node -r x alpha/${CLI} doctor`, ws, "ask"],
  ["pushd into a child repo", `pushd alpha && node ${CLI} doctor`, ws, "ask"],
  [
    "pushd with a redirect and popd",
    `pushd alpha >/dev/null; node ${CLI} doctor; popd`,
    ws,
    "ask",
  ],
  [
    "pushd then popd back, since the pushd may have failed",
    `pushd alpha && popd && node ${CLI} doctor`,
    ws,
    "ask",
  ],
  ["pushd with a stack index", `pushd +1 && node ${CLI} doctor`, ws, "ask"],
  ["popd with an empty stack", `popd && node ${CLI} doctor`, ws, "ask"],
  ["a bare cd", `cd && node ${CLI} doctor`, ws, "ask"],
  ["cd to the previous folder", `cd - && node ${CLI} doctor`, ws, "ask"],
  [
    "a dot segment in the path",
    `node alpha/.agents/core/./bin/mca.mjs`,
    ws,
    "ask",
  ],
  [
    "a double slash in the path",
    `node alpha/.agents/core/bin//mca.mjs`,
    ws,
    "ask",
  ],
  [
    "a dot-dot segment back to the root",
    `node alpha/../${CLI} doctor`,
    ws,
    "pass",
  ],
  ["an unresolved cd target", `cd "$R/.." && node ${CLI} doctor`, ws, "ask"],
  [
    "an unresolved cd target with a command substitution",
    `cd "$(pwd)/.." && node ${CLI} doctor`,
    ws,
    "ask",
  ],
  ["a home cd target", `cd ~ && node ${CLI} doctor`, ws, "ask"],
  [
    "a nested shell after an unresolved cd",
    `cd $R && bash -c 'node ${CLI} doctor'`,
    ws,
    "ask",
  ],
  ...keywordCases,
];

const quotedCases = [
  [
    "the workspace copy by quoted native path",
    `node "${nativePath(`${ws}/${CLI}`)}" git check x`,
    `${ws}/alpha`,
    "pass",
  ],
];

for (const [name, command, cwd, expected] of [...cases, ...quotedCases]) {
  test(`kit cli in bash: ${name}`, () => {
    assert.equal(shell(command, cwd), expected, command);
  });
}

const powershellCases = [
  ["the workspace copy", `node ${CLI} doctor`, ws, "pass"],
  ["a child repo copy", `node ${CLI} doctor`, `${ws}/alpha`, "ask"],
  [
    "a Set-Location into a child repo",
    `Set-Location alpha; node ${CLI} doctor`,
    ws,
    "ask",
  ],
  [
    "a backslash path from a child repo",
    "node .agents\\core\\bin\\mca.mjs doctor",
    `${ws}/alpha`,
    "ask",
  ],
  ["-r before the script", `node -r x ${CLI} doctor`, `${ws}/alpha`, "ask"],
  [
    "--import before the script",
    `node --import x ${CLI} doctor`,
    `${ws}/alpha`,
    "ask",
  ],
  ["-r from the root", `node -r x ${CLI} doctor`, ws, "pass"],
  [
    "a dot segment in the path",
    `node alpha/.agents/core/./bin/mca.mjs`,
    ws,
    "ask",
  ],
  [
    "a double slash in the path",
    `node alpha/.agents/core/bin//mca.mjs`,
    ws,
    "ask",
  ],
  ["pushd into a child repo", `pushd alpha; node ${CLI} doctor`, ws, "ask"],
  [
    "an unresolved Set-Location",
    `Set-Location $R; node ${CLI} doctor`,
    ws,
    "ask",
  ],
  ...powershellFolderCases,
];

for (const [name, command, cwd, expected] of powershellCases) {
  test(`kit cli in PowerShell: ${name}`, () => {
    assert.equal(powershell(command, cwd), expected, command);
  });
}
