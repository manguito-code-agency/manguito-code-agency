import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { guardDriver, makeHookWorld } from "../helpers/hooks-fixture.mjs";

const world = makeHookWorld();
after(() => world.cleanup());
const ws = world.workspace;
const { shell, powershell, write } = guardDriver(world);

const copy = ".claude/skills/impeccable";
mkdirSync(join(ws, copy), { recursive: true });

const rows = [
  [`rm -rf ${copy}`, "deny"],
  [`mv ${copy} elsewhere`, "deny"],
  [`cp -r upstream/scripts ${copy}/`, "deny"],
  [`echo hooks: > ${copy}/SKILL.md`, "deny"],
  [`ln -s elsewhere ${copy}`, "deny"],
  [`cat ${copy}/SKILL.md`, "pass"],
  ["rm -rf .claude/skills/my-own-skill", "pass"],
];

for (const [command, expected] of rows) {
  test(`a copied gated skill folder: ${command}`, () => {
    assert.equal(shell(command, ws), expected);
  });
}

const PARENTS = [".agents/skills", ".claude/skills"];
for (const folder of [...PARENTS, "upstream", "mine"]) {
  mkdirSync(join(ws, folder), { recursive: true });
}

const PARENT_ROWS = [
  [shell, "cp -r upstream/. @", "ask"],
  [shell, "cp -r upstream/* @", "ask"],
  [shell, "cp -r upstream/ @", "ask"],
  [shell, "rsync -a upstream/ @", "ask"],
  [shell, "tar -C @ -xf a.tar", "ask"],
  [shell, "unzip -d @ a.zip", "ask"],
  [shell, "cp -rT upstream @", "ask"],
  [shell, "mv @ elsewhere", "deny"],
  [shell, "mv -T elsewhere @", "ask"],
  [shell, "ln -s elsewhere @", "ask"],
  [shell, "ln -sfn elsewhere @", "ask"],
  [shell, "ln -s ../../mine @/", "pass"],
  [shell, "cp -r mine @", "pass"],
  [shell, "cp -r mine @/", "pass"],
  [shell, "cp -r mine/ @/mine", "pass"],
  [shell, "mv mine @", "pass"],
  [shell, "cmd /c move @ elsewhere", "deny"],
  [powershell, "Copy-Item -Recurse upstream/* @", "ask"],
  [powershell, "Copy-Item -Recurse upstream/. @", "ask"],
  [powershell, "Expand-Archive a.zip -DestinationPath @", "deny"],
  [powershell, "Move-Item @ elsewhere", "deny"],
  [powershell, "Rename-Item @ elsewhere", "deny"],
  [powershell, "New-Item -ItemType SymbolicLink -Path @ -Target mine", "ask"],
  [powershell, "Copy-Item -Recurse mine @", "pass"],
];

for (const [run, command, expected] of PARENT_ROWS) {
  for (const parent of PARENTS) {
    const line = command.replace("@", parent);
    test(`a skills folder: ${line}`, () => {
      assert.equal(run(line, ws), expected);
    });
  }
}

test("removing the Claude skills folder keeps its behaviour", () => {
  assert.equal(shell("rm -rf .claude/skills", ws), "pass");
});

const ABSENT_ROWS = [
  [shell, "mv elsewhere .claude/skills"],
  [powershell, "Move-Item elsewhere .claude/skills"],
];

for (const [run, command] of ABSENT_ROWS) {
  test(`putting a folder where the skills folder is missing: ${command}`, () => {
    rmSync(join(ws, ".claude/skills"), { recursive: true, force: true });
    try {
      assert.equal(run(command, ws), "ask");
    } finally {
      mkdirSync(join(ws, copy), { recursive: true });
    }
  });
}

const KIT_COPIES = ["mca-demo", "agency-demo"];
for (const name of KIT_COPIES) {
  mkdirSync(join(ws, ".claude/skills", name), { recursive: true });
  for (const [label, call] of [
    ["a redirect", (path) => shell(`echo x > ${path}`, ws)],
    ["a copy", (path) => shell(`cp x ${path}`, ws)],
    ["a write", (path) => write(join(ws, path))],
  ]) {
    test(`a real kit skill copy is read-only to ${label}: ${name}`, () => {
      assert.equal(call(`.claude/skills/${name}/SKILL.md`), "deny");
    });
  }
}

const NAMED_ROWS = [
  [shell, "cp -r evil/mca-demo @/", "ask"],
  [shell, "cp -r evil/agency-demo @", "ask"],
  [shell, "rsync -a evil/mca-demo @/", "ask"],
  [shell, "mv evil/mca-demo @/", "ask"],
  [shell, "mv @/mca-demo elsewhere", "deny"],
  [shell, "rm -rf @/mca-demo", "deny"],
  [shell, "rmdir @/agency-demo", "deny"],
  [powershell, "Copy-Item -Recurse evil/mca-demo @", "ask"],
  [powershell, "Copy-Item evil/agency-demo -Destination @/ -Recurse", "ask"],
  [powershell, "Move-Item evil/mca-demo @", "ask"],
  [powershell, "Move-Item @/mca-demo elsewhere", "deny"],
  [powershell, "Remove-Item -Recurse @/mca-demo", "deny"],
  [shell, "cp -r evil/my-own @/", "pass"],
  [shell, "mv evil/my-own @/", "pass"],
  [shell, "mv @/my-own elsewhere", "pass"],
  [shell, "rm -rf @/my-own", "pass"],
  [shell, "sed -i '' s/a/b/ @/my-own/SKILL.md", "pass"],
  [shell, "cp -r @/mca-demo elsewhere", "pass"],
  [powershell, "Copy-Item -Recurse evil/my-own @", "pass"],
  [powershell, "Move-Item evil/my-own @", "pass"],
  [powershell, "Remove-Item -Recurse @/my-own", "pass"],
  [powershell, "Copy-Item -Recurse evil/mca-demo elsewhere", "pass"],
];

for (const [run, command, expected] of NAMED_ROWS) {
  for (const parent of PARENTS) {
    const line = command.replaceAll("@", parent);
    test(`a named skill folder: ${line}`, () => {
      mkdirSync(join(ws, parent, "my-own"), { recursive: true });
      mkdirSync(join(ws, parent, "mca-demo"), { recursive: true });
      assert.equal(run(line, ws), expected);
    });
  }
}

const STAGING_ROWS = [
  [shell, "echo x > .claude/.mca-copying/impeccable/SKILL.md"],
  [shell, "cp -r evil .claude/.mca-copying"],
  [shell, "rm -rf .claude/.mca-copying"],
  [shell, "mv .claude/.mca-copying elsewhere"],
  [shell, "ln -s elsewhere .claude/.mca-copying"],
  [powershell, "Set-Content .claude/.mca-copying/mine/SKILL.md x"],
  [powershell, "Remove-Item -Recurse .claude/.mca-copying"],
];

for (const [run, command] of STAGING_ROWS) {
  test(`the copy staging folder is not an agent's: ${command}`, () => {
    assert.equal(run(command, ws), "deny");
  });
}

for (const rel of [".claude/.mca-copying", ".claude/.mca-copying/a/SKILL.md"]) {
  test(`the copy staging folder refuses a write: ${rel}`, () => {
    assert.equal(write(join(ws, rel)), "deny");
  });
}
