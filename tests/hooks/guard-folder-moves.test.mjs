import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import { quoteSingle } from "../../payload/core/lib/guard-check/generate.mjs";
import { guardDriver, makeHookWorld } from "../helpers/hooks-fixture.mjs";
import { defineRows, harnessesFor } from "../helpers/guard-tables.mjs";

const world = makeHookWorld();
after(() => world.cleanup());
const ws = world.workspace;
const driver = guardDriver(world);
const { shell, powershell, antigravity } = driver;
const HARNESSES = harnessesFor(driver);
const CLI = ".agents/core/bin/mca.mjs";
const KIT = `${ws}/.agents/kit.json`;

describe("PowerShell folder moves the guard cannot follow still block rooted targets", () => {
  const MOVES = [
    ["a bare cd", "cd"],
    ["a subexpression", "cd (pwd)"],
    ["a wildcard", "cd x*"],
    ["the previous folder", "cd -"],
    ["a provider drive", "cd Env:"],
    ["a variable", "cd $x"],
    ["a pushd to a wildcard", "pushd x*"],
    ["a Set-Location to a wildcard", "Set-Location x*"],
  ];
  const PAYLOADS = [
    ["a home delete", "Remove-Item -Recurse -Force ~"],
    ["a short-flag home delete", "rm -r -fo ~"],
    [
      "a home delete through USERPROFILE",
      "Remove-Item -Recurse $env:USERPROFILE",
    ],
    ["a workspace delete", `Remove-Item -Recurse -Force ${ws}`],
    ["a kit write", `Set-Content ${KIT} x`],
    ["a kit redirect", `echo x > ${KIT}`],
    ["a kit move", `Move-Item ${ws}/.agents b`],
    ["a kit rename", `Rename-Item ${ws}/.agents b`],
  ];
  for (const [moveName, move] of MOVES) {
    for (const [payloadName, payload] of PAYLOADS) {
      const command = `${move}; ${payload}`;
      test(`${payloadName} after ${moveName} on Claude PowerShell`, () => {
        assert.equal(powershell(command), "deny");
      });
      test(`${payloadName} after ${moveName} in a nested pwsh from bash`, () => {
        assert.equal(shell(`pwsh -c ${quoteSingle(command)}`), "deny");
      });
      test(`${payloadName} after ${moveName} in a nested pwsh on Antigravity`, () => {
        assert.equal(antigravity(`pwsh -c ${quoteSingle(command)}`), "deny");
      });
    }
  }

  test("a relative write after a folder the guard cannot follow still asks", () => {
    assert.equal(powershell("cd x* && Set-Content .agents/kit.json x"), "ask");
  });

  test("a relative write after a cd that may not move is denied", () => {
    assert.equal(powershell("cd x*; Set-Content .agents/kit.json x"), "deny");
  });

  test("a cd the guard cannot follow keeps harmless commands passing", () => {
    assert.equal(powershell("cd x*; Get-ChildItem"), "pass");
  });
});

describe("pushd that may fail does not hide a protected path", () => {
  const ROWS = [
    ["a kit write", "pushd nosuchdir; touch .agents/kit.json", "deny"],
    ["a kit folder delete", "pushd nosuchdir; rm -rf .agents", "deny"],
    ["a settings folder delete", "pushd nosuchdir; rm -rf .claude", "deny"],
    ["a quiet pushd", "pushd /tmp >/dev/null; rm -rf .agents", "deny"],
    ["a nested shell", 'bash -c "pushd nosuchdir; rm -rf .agents"', "deny"],
    ["a popd", "popd; rm -rf .agents", "deny"],
    ["pushd then popd", "pushd alpha; popd; touch .agents/kit.json", "deny"],
    [
      "pushd to a child repo kit CLI",
      `pushd alpha && node ${CLI} doctor`,
      "ask",
    ],
    [
      "pushd and popd before the kit CLI",
      `pushd alpha && popd && node ${CLI} doctor`,
      "ask",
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

describe("a cd to a pattern may not move at all", () => {
  const ROWS = [
    ["a star", "cd x*; touch .agents/kit.json", "deny"],
    ["a question mark", "cd x?; rm -rf .agents", "deny"],
    ["a bracket", "cd [x]; rm -rf .agents", "deny"],
    ["a pushd star", "pushd x*; rm -rf .agents", "deny"],
    ["a quiet star", "cd x* >/dev/null; rm -rf .agents", "deny"],
    [
      "a star behind a keyword",
      "if true; then cd x*; fi; rm -rf .agents",
      "deny",
    ],
    ["a star in a function", "f(){ cd x*; }; f; rm -rf .agents", "deny"],
    ["a star in a nested shell", "bash -c 'cd x*; rm -rf .agents'", "deny"],
    ["a plain name", "cd alpha; ls", "pass"],
  ];
  for (const [name, command, expected] of ROWS) {
    for (const [harness, run] of HARNESSES) {
      test(`${name} on ${harness}`, () => {
        assert.equal(run(command), expected);
      });
    }
  }
});

describe("a function that moves folders is followed through eval", () => {
  const ROWS = [
    [
      "eval of a folder function",
      `f(){ cd alpha; }; eval f; node ${CLI} doctor`,
      "ask",
    ],
    [
      "eval of a function and the kit CLI",
      `f(){ cd alpha; }; eval 'f; node ${CLI} doctor'`,
      "ask",
    ],
    ["eval of a function that deletes", "f(){ rm -rf ~; }; eval f", "deny"],
  ];
  for (const [name, command, expected] of ROWS) {
    for (const [harness, run] of HARNESSES) {
      test(`${name} on ${harness}`, () => {
        assert.equal(run(command), expected);
      });
    }
  }
});

describe("CDPATH makes a relative cd unknowable", () => {
  const ROWS = [
    [
      "an inline assignment",
      `CDPATH=alpha cd .agents; node core/bin/mca.mjs doctor`,
      "ask",
    ],
    [
      "an export",
      `export CDPATH=alpha; cd .agents; node core/bin/mca.mjs doctor`,
      "ask",
    ],
    [
      "an assignment then pushd",
      `CDPATH=alpha; pushd .agents; node core/bin/mca.mjs doctor`,
      "ask",
    ],
    [
      "a dot-relative target",
      `export CDPATH=alpha; cd ./.agents; node core/bin/mca.mjs doctor`,
      "pass",
    ],
    ["no CDPATH", `cd .agents; node core/bin/mca.mjs doctor`, "pass"],
    ["CDPATH with a parent target", "export CDPATH=alpha; cd ..; ls", "pass"],
    [
      "CDPATH with an absolute target",
      `export CDPATH=alpha; cd ${ws}; ls`,
      "pass",
    ],
  ];
  for (const [name, command, expected] of ROWS) {
    test(`${name}: ${command}`, () => {
      assert.equal(shell(command), expected);
    });
  }
});

describe("a relative kit target in a folder the guard cannot place", () => {
  defineRows(
    HARNESSES,
    [
      ["the previous folder", "cd -; rm -rf .agents", "ask"],
      [
        "the previous folder, followed",
        "cd ../..; cd alpha; cd -; rm -rf .agents",
        "deny",
      ],
      [
        "the previous folder, followed, for a write",
        "cd ../..; cd alpha; cd -; touch .agents/kit.json",
        "deny",
      ],
      ["OLDPWD", "cd $OLDPWD; rm -rf .agents", "ask"],
      ["a braced OLDPWD", "cd ${OLDPWD} && rm -rf .agents", "ask"],
      [
        "an eval of a function",
        "f(){ cd ../..; }; eval f; rm -rf .agents",
        "ask",
      ],
      ["an eval of pushd", "eval 'pushd ../..'; rm -rf .agents", "ask"],
      ["CDPATH", "CDPATH=x cd .agents && rm -rf core", "ask"],
      ["a bracket target", "cd .[.] && rm -rf .agents", "ask"],
      ["a glob target", "cd ../../.ag*; rm -rf core", "ask"],
      ["a nested shell", "bash -c 'cd -; rm -rf .agents'", "ask"],
      ["a kit file", "cd $X && touch kit.json", "ask"],
      ["a hooks file", "cd $X && rm hooks.json", "ask"],
      ["a path under the kit", "cd $X && rm -rf core/lib", "ask"],
      ["a redirect", "cd $X && echo x > .agents/kit.json", "ask"],
      ["a copy", "cd $X && cp a .claude/settings.json", "ask"],
      ["a move", "cd $X && mv .agents old", "ask"],
      ["a glob that could match", "cd $X && rm -rf .ag*", "ask"],
      ["a class that could match", "cd $X && rm -rf .[a]gents", "ask"],
      ["a brace list", "cd $X; rm -rf {.agents,x}", "ask"],
      ["a brace that could end the name", "cd $X; rm -rf .agent{s,}", "ask"],
      ["a brace list of other names", "cd $X; rm -rf {src,dist}", "pass"],
      [
        "a variable folder and a build folder",
        "cd $X; rm -rf node_modules",
        "pass",
      ],
      ["a variable folder and a source folder", "cd $X; rm -rf src", "pass"],
      [
        "a variable folder and a nested core folder",
        "cd $X; rm -rf src/core",
        "pass",
      ],
      ["a variable folder and a plain write", "cd $X; touch notes.txt", "pass"],
      ["a variable folder and a read", "cd $X; ls .agents", "pass"],
      [
        "a variable folder and a read of the kit",
        "cd $X && cat .agents/kit.json",
        "pass",
      ],
      ["a known folder", "cd ..; rm -rf build", "pass"],
      [
        "OLDPWD set by assignment",
        `cd ..; OLDPWD=${ws}; cd -; rm -rf .agents`,
        "ask",
      ],
      [
        "OLDPWD exported",
        `cd ..; export OLDPWD=${ws}; cd -; rm -rf .agents`,
        "ask",
      ],
      [
        "OLDPWD read",
        `cd ..; read OLDPWD <<< ${ws}; cd -; rm -rf .agents`,
        "ask",
      ],
      [
        "OLDPWD declared",
        `cd ..; declare -x OLDPWD=${ws}; cd $OLDPWD; rm -rf .agents`,
        "ask",
      ],
      [
        "OLDPWD printed into",
        `cd ..; printf -v OLDPWD ${ws}; cd -; rm -rf .agents`,
        "ask",
      ],
      [
        "OLDPWD evaluated",
        `cd ..; eval "OLDPWD=${ws}"; cd -; rm -rf .agents`,
        "ask",
      ],
      [
        "OLDPWD in a nested shell",
        `bash -c 'cd ..; OLDPWD=${ws}; cd -; rm -rf .agents'`,
        "ask",
      ],
      ["a followed cd -", "cd ..; cd -; rm -rf .agents", "pass"],
      [
        "a followed cd - into the kit",
        "cd ..; cd -; rm -rf ../../.agents",
        "deny",
      ],
      ["a read of OLDPWD", "cd ..; echo $OLDPWD; cd -; rm -rf .agents", "pass"],
    ],
    `${ws}/alpha/src`,
  );
});
