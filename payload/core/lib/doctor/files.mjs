import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { sha256, treeHash } from "../digest.mjs";
import {
  blockFiles,
  extractBlock,
  hasLine,
} from "../compiler/managed-block.mjs";
import { isPathRulePath, planPathRules } from "../compiler/path-rules.mjs";
import { enabledTargets } from "../compiler/targets/index.mjs";
import { installedPlugins } from "./plugin-output.mjs";

const ANTIGRAVITY_CAP_BYTES = 24 * 1024;

function readText(path) {
  return existsSync(path) ? readFileSync(path, "utf8") : null;
}

export function checkLinks(add, { ws, lock }) {
  const bad = [];
  let count = 0;
  for (const entry of lock.entries) {
    const abs = join(ws, entry.path);
    if (entry.mode === "linked") {
      count += 1;
      if (!existsSync(abs)) bad.push(`${entry.path} (broken or missing)`);
    } else if (entry.mode === "copied") {
      count += 1;
      if (!existsSync(abs)) bad.push(`${entry.path} (missing)`);
      else if (treeHash(abs) !== entry.sha256)
        bad.push(`${entry.path} (edited copy)`);
    }
  }
  if (bad.length === 0)
    add("links", "ok", `${count} links and copies in place`);
  else add("links", "fail", `${bad.join("; ")}; run mca init or mca upgrade`);
}

export function checkGenerated(add, { ws, lock }) {
  const edited = [];
  const missing = [];
  for (const entry of lock.entries) {
    if (entry.mode !== "created" || Array.isArray(entry.keys)) continue;
    if (blockFiles.includes(entry.path) || isPathRulePath(entry.path)) continue;
    const abs = join(ws, entry.path);
    if (!existsSync(abs)) missing.push(entry.path);
    else if (sha256(readFileSync(abs)) !== entry.sha256)
      edited.push(entry.path);
  }
  if (missing.length > 0) {
    add("generated", "warn", `missing: ${missing.join(", ")}; run mca sync`);
  } else if (edited.length > 0) {
    add("generated", "warn", `locally edited: ${edited.join(", ")}`);
  } else add("generated", "ok", "generated files match the install record");
}

function ruleDrift(entry) {
  if (entry.skip) return entry.skip;
  if (entry.existing === null) return "missing";
  const current = entry.existing.replaceAll("\r\n", "\n");
  return current === entry.content ? null : "out of date";
}

function pluginRuleInput(ctx) {
  const plugins = installedPlugins(ctx);
  if (plugins === null) return {};
  const held = new Set(plugins.held.map((plugin) => plugin.name));
  const keep = ctx.lock.entries
    .filter((entry) => held.has(entry.plugin))
    .map((entry) => entry.path);
  return { provided: plugins.pathRules, keep: new Set(keep) };
}

export function checkPathRules(add, ctx) {
  const { ws, kit } = ctx;
  let plan;
  let targets;
  try {
    targets = enabledTargets(kit);
    plan = planPathRules({ root: ws, targets, ...pluginRuleInput(ctx) });
  } catch (error) {
    add("path-rules", "fail", error.message);
    return;
  }
  const refused = plan.entries
    .filter((entry) => entry.refused)
    .map((entry) => `${entry.path} (${entry.skip})`);
  if (refused.length > 0) {
    add("path-rules", "fail", refused.join("; "));
    return;
  }
  const drift = [
    ...plan.entries.map((entry) => [entry.path, ruleDrift(entry)]),
    ...plan.removals.map((stale) => [stale.path, "source is gone"]),
  ]
    .filter(([, why]) => why !== null)
    .map(([path, why]) => `${path} (${why})`);
  if (drift.length > 0) {
    add("path-rules", "warn", `${drift.join("; ")}; run mca sync`);
    return;
  }
  const unscoped = targets.some((target) => target.id === "claude")
    ? plan.rules.filter((rule) => rule.patterns.length === 0)
    : [];
  const note =
    unscoped.length === 0
      ? ""
      : `; no paths, so Claude Code does not get: ${unscoped.map((rule) => rule.name).join(", ")}`;
  add("path-rules", "ok", `${plan.rules.length} path rules in place${note}`);
}

export function checkMarkdown(add, { ws, kit }) {
  const agents = readText(join(ws, "AGENTS.md"));
  let block;
  try {
    block = agents === null ? null : extractBlock(agents);
  } catch (error) {
    add("agents-md", "fail", error.message);
    return;
  }
  if (block === null) {
    add("agents-md", "fail", "AGENTS.md has no managed block; run mca init");
    return;
  }
  const bytes = Buffer.byteLength(block);
  const limit = kit.budget?.alwaysOnBytes ?? 12000;
  if (bytes > limit) {
    add("budget", "fail", `AGENTS.md block is ${bytes} bytes, over ${limit}`);
  } else add("budget", "ok", `AGENTS.md block is ${bytes} of ${limit} bytes`);
  const gemini = readText(join(ws, "GEMINI.md"));
  const combined = Buffer.byteLength(agents) + Buffer.byteLength(gemini ?? "");
  if (gemini !== null && combined > ANTIGRAVITY_CAP_BYTES) {
    add(
      "gemini-size",
      "warn",
      `AGENTS.md + GEMINI.md is ${combined} bytes, over 24 KB`,
    );
  }
  if (kit.harnesses?.claude?.enabled === true) {
    const claude = readText(join(ws, "CLAUDE.md"));
    if (claude !== null && hasLine(claude, "@AGENTS.md"))
      add("claude-import", "ok", "CLAUDE.md imports @AGENTS.md");
    else
      add(
        "claude-import",
        "fail",
        "CLAUDE.md is missing the @AGENTS.md import",
      );
  }
}
