import { after, describe } from "node:test";
import { quoteSingle } from "../../payload/core/lib/guard-check/generate.mjs";
import { guardDriver, makeHookWorld } from "../helpers/hooks-fixture.mjs";
import { defineRows, harnessesFor, nest } from "../helpers/guard-tables.mjs";

const world = makeHookWorld();
after(() => world.cleanup());
const driver = guardDriver(world);
const { shell, powershell } = driver;
const HARNESSES = harnessesFor(driver);
const SUBFOLDER = `${world.workspace}/alpha/src`;
const POWERSHELLS = [
  ["Claude PowerShell", (command, cwd) => powershell(command, cwd)],
  [
    "a nested pwsh from bash",
    (command, cwd) => shell(`pwsh -c ${quoteSingle(command)}`, cwd),
  ],
];

const SKIPPED_BY_OR = [
  ["a succeeding command", "ls || cd dist && rm -rf *", "deny"],
  ["a true", "true || cd dist && rm -rf *", "deny"],
  ["a test", "[ -d dist ] || cd dist && rm -rf *", "deny"],
  ["a negated command", "! ls || cd dist && rm -rf *", "deny"],
  ["a kit delete", "ls || cd dist && rm -rf .agents", "deny"],
  ["a kit write", "ls || cd dist && touch .agents/kit.json", "deny"],
  ["a longer chain", "ls || cd dist && ls && rm -rf *", "deny"],
  ["a subshell", "(ls || cd dist && rm -rf *)", "deny"],
  ["a brace group", "{ ls || cd dist && rm -rf *; }", "deny"],
  ["a nested shell", "bash -c 'ls || cd dist && rm -rf *'", "deny"],
  [
    "two nested shells",
    nest("bash -c", "ls || cd dist && rm -rf *", 2),
    "deny",
  ],
  ["a function", "f(){ ls || cd dist && rm -rf *; }; f", "deny"],
  ["a function that skips", "f(){ ls || cd dist; }; f && rm -rf *", "deny"],
  ["a redirected cd", "ls || cd dist >/dev/null && rm -rf *", "deny"],
  ["an and after a test", "[ -d dist ] && cd dist && rm -rf *", "pass"],
  ["an and chain", "ls && cd dist && rm -rf *", "pass"],
  ["two cds joined by an or", "cd dist || cd out && rm -rf *", "pass"],
  ["a test and two cds", "test -d x && cd x || cd y && rm -rf *", "pass"],
  ["a harmless command", "ls || cd dist && make", "pass"],
];

const REDIRECT_OPERANDS = [
  ["a bare cd and a null stdout", "cd >/dev/null && rm -rf *", "deny"],
  ["a bare cd and a copied stderr", "cd 2>&1 && rm -rf *", "deny"],
  ["a bare cd and a null stderr", "cd 2>/dev/null && rm -rf *", "deny"],
  ["a bare cd and a detached stdout", "cd > /dev/null && rm -rf *", "deny"],
  ["a bare cd and a detached stderr", "cd 2> /dev/null && rm -rf *", "deny"],
  ["a bare cd and a copied stdout", "cd >&2 && rm -rf *", "deny"],
  ["a bare cd and both streams", "cd >/dev/null 2>&1 && rm -rf *", "deny"],
  ["a flag and a null stdout", "cd -P >/dev/null && rm -rf *", "deny"],
  ["the previous folder", "cd - >/dev/null && rm -rf *", "deny"],
  ["a kit delete", "cd >/dev/null && rm -rf .agents", "deny"],
  ["a pushd and a null stdout", "pushd >/dev/null && rm -rf *", "deny"],
  ["a popd and a null stdout", "popd >/dev/null && rm -rf *", "deny"],
  ["a folder after a redirect", "cd 2>&1 dist && rm -rf *", "pass"],
  ["a folder after a null stdout", "cd >/dev/null dist && rm -rf *", "pass"],
  ["a folder after a detached stderr", "cd 2> /dev/null dist && ls", "pass"],
  ["a folder before a redirect", "cd dist >/dev/null && rm -rf *", "pass"],
  ["a folder before a detached one", "cd dist > /dev/null && rm -rf *", "pass"],
  ["a folder before both streams", "cd dist >/dev/null 2>&1 && ls", "pass"],
  ["a folder before a here-string", "cd dist <<< x && rm -rf *", "pass"],
  ["a harmless line", "cd >/dev/null; ls", "pass"],
];

const EVERYDAY = [
  ["a test run", "cd sub && pnpm test", "pass"],
  ["a status", "cd repo && git status", "pass"],
  ["a cd up", "cd .. ; ls", "pass"],
  ["a folder made first", "mkdir out && cd out && make", "pass"],
  ["a subshell", "(cd x && make)", "pass"],
  ["a quiet cd", "cd dist >/dev/null && make", "pass"],
  ["a quiet cd that exits", "cd dist 2>/dev/null || exit 1; make", "pass"],
  ["a pushd and a popd", "pushd dist && make && popd", "pass"],
  [
    "a quiet pushd and popd",
    "pushd dist >/dev/null; make; popd >/dev/null",
    "pass",
  ],
  [
    "a cd and the way back",
    "cd dist >/dev/null && make && cd - >/dev/null",
    "pass",
  ],
];

describe("a cd that an or can skip does not move the next command", () => {
  defineRows(HARNESSES, SKIPPED_BY_OR);
});

describe("a cd that an or can skip from a subfolder start", () => {
  defineRows(
    HARNESSES,
    [
      ["a kit delete", "ls || cd dist && rm -rf ../../.agents", "deny"],
      ["an and chain", "ls && cd .. && rm -rf ../.agents", "deny"],
      ["a harmless line", "ls || cd dist && rm -rf build", "pass"],
    ],
    SUBFOLDER,
  );
});

describe("redirect words are not the folder of a cd", () => {
  defineRows(HARNESSES, REDIRECT_OPERANDS);
});

describe("redirect words are not the folder of a cd from a subfolder start", () => {
  defineRows(
    HARNESSES,
    [["a bare cd", "cd >/dev/null && rm -rf ../../.agents", "deny"]],
    SUBFOLDER,
  );
});

describe("everyday folder changes stay silent", () => {
  defineRows(HARNESSES, EVERYDAY);
});

describe("a cd that an or can skip in PowerShell", () => {
  defineRows(POWERSHELLS, [
    [
      "a succeeding command",
      "ls || cd dist && Remove-Item -Recurse -Force *",
      "deny",
    ],
    [
      "a test",
      "Test-Path dist || cd dist && Remove-Item -Recurse -Force *",
      "deny",
    ],
    [
      "a kit delete",
      "ls || cd dist && Remove-Item -Recurse -Force .agents",
      "deny",
    ],
    ["a pushd", "ls || pushd dist && Remove-Item -Recurse -Force *", "deny"],
    ["an and chain", "ls && cd dist && Remove-Item -Recurse -Force *", "pass"],
    [
      "two cds joined by an or",
      "cd dist || cd out && Remove-Item -Recurse -Force *",
      "pass",
    ],
    ["a harmless command", "ls || cd dist && Get-ChildItem", "pass"],
    ["a plain and", "cd dist && Remove-Item -Recurse -Force *", "pass"],
    ["a quiet cd", "cd dist > $null && Remove-Item -Recurse -Force *", "pass"],
  ]);
});
