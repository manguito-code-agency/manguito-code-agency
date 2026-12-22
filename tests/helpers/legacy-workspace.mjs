import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  lstatSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { sha256, treeHash } from "../../payload/core/lib/digest.mjs";
import { extractBlock } from "../../payload/core/lib/compiler/managed-block.mjs";
import { fixtureText } from "./config-fixture.mjs";
import { forgeLock } from "./lock-forge.mjs";
import { jsonText } from "./platform.mjs";

const BLOCK_FILES = ["AGENTS.md", "CLAUDE.md"];
const JSON_FILES = [".claude/settings.json", ".agents/hooks.json"];
const SKILL_ROOTS = [".agents/skills", ".claude/skills"];

function rewrite(file, change) {
  writeFileSync(file, change(readFileSync(file, "utf8")));
}

function renameSkill(ws, root, name) {
  const from = join(ws, root, name);
  const to = join(ws, root, name.replace(/^mca-/, "agency-"));
  if (!lstatSync(from).isSymbolicLink()) {
    renameSync(from, to);
    return;
  }
  const target = readlinkSync(from).replaceAll("/mca-", "/agency-");
  rmSync(from);
  symlinkSync(target, to);
}

export function legacyOldPath(path) {
  return path.replace(/\/mca-/, "/agency-");
}

export function plantLegacyNames(world) {
  const { ws } = world;
  for (const root of SKILL_ROOTS) {
    const names = readdirSync(join(ws, root)).filter((name) =>
      name.startsWith("mca-"),
    );
    for (const name of names) renameSkill(ws, root, name);
  }
  const core = join(ws, ".agents/core");
  const coreCopied = !lstatSync(core).isSymbolicLink();
  if (coreCopied) {
    writeFileSync(join(core, "bin/agency.mjs"), "old engine cli\n");
  }
  rewrite(join(ws, ".claude/settings.json"), (text) =>
    text.replaceAll("bin/mca.mjs", "bin/agency.mjs"),
  );
  rewrite(join(ws, ".agents/hooks.json"), (text) =>
    text
      .replaceAll('"mca-', '"agency-')
      .replaceAll("bin/mca.mjs", "bin/agency.mjs"),
  );
  for (const file of ["AGENTS.md", "CLAUDE.md"]) {
    rewrite(join(ws, file), (text) =>
      text
        .replaceAll("mca:begin", "agency:begin")
        .replaceAll("mca:end", "agency:end"),
    );
  }
  forgeLock(world, (lock) => {
    for (const entry of lock.entries) {
      if (/\/skills\/mca-/.test(entry.path)) {
        entry.path = legacyOldPath(entry.path);
        if (entry.target)
          entry.target = entry.target.replaceAll("/mca-", "/agency-");
      }
      if (entry.mode === "copied") {
        entry.sha256 = treeHash(join(ws, entry.path));
      }
      if (BLOCK_FILES.includes(entry.path)) {
        entry.sha256 = sha256(
          extractBlock(readFileSync(join(ws, entry.path), "utf8")),
        );
      }
      if (JSON_FILES.includes(entry.path)) {
        entry.sha256 = sha256(readFileSync(join(ws, entry.path), "utf8"));
      }
      for (const field of ["items", "declined"]) {
        for (const [path, rules] of Object.entries(entry[field] ?? {})) {
          entry[field][path] = rules.map((rule) =>
            rule.replaceAll("bin/mca.mjs", "bin/agency.mjs"),
          );
        }
      }
      if (entry.path === ".agents/hooks.json") {
        entry.keys = entry.keys.map((key) => key.replace(/^mca-/, "agency-"));
      }
    }
  });
}

export function plantEditedOldCore(world) {
  const core = join(world.ws, ".agents/core");
  rmSync(join(core, "bin/mca.mjs"));
  appendFileSync(join(core, "WORKFLOW.md"), "\nmy edit\n");
}

export function hookScriptPaths(world) {
  const claude = Object.values(world.json(".claude/settings.json").hooks)
    .flat()
    .flatMap((group) => group.hooks)
    .filter((hook) => hook.command === "node")
    .map((hook) => hook.args[0].replace("${CLAUDE_PROJECT_DIR}/", ""));
  const groups = world.json(".agents/hooks.json");
  delete groups.helpers;
  const antigravity = Object.values(groups)
    .flatMap((events) => Object.values(events).flat())
    .flatMap((item) => item.hooks ?? [item])
    .map((hook) => `.agents/${hook.command.split(" ")[1].slice(2)}`);
  return [...new Set([...claude, ...antigravity])];
}

export function spawnHookCli(world, script, harness = "claude") {
  const input = fixtureText("claude-pre-tool-force-push.json").replaceAll(
    "__WS__",
    jsonText(world.ws),
  );
  return spawnSync(
    process.execPath,
    [
      join(world.ws, script),
      "hook",
      "--harness",
      harness,
      "--event",
      "pre-tool",
    ],
    {
      cwd: world.ws,
      input,
      encoding: "utf8",
      env: {
        PATH: process.env.PATH,
        HOME: world.home,
        MCA_ENGINE_HOME: world.engine,
        MCA_HOOKS_DIR: join(world.home, "queue"),
      },
    },
  );
}
