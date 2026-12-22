import { claudeHooks } from "../hooks/claude.mjs";
import {
  assemble,
  generatedBy,
  mapEffort,
  mapTier,
  mapTools,
  ruleFile,
} from "./shared.mjs";

export const id = "claude";
export const rulesDir = ".claude/rules";
export const skillsDir = ".claude/skills";

const preamble =
  "Harness: Claude Code. Spawn a specialist with the `Agent` tool (`subagent_type` is the role name) and a complete, self-contained brief. Use only the tools this file lists.";

export function rolePath(name) {
  return `.claude/agents/${name}.md`;
}

export function renderRole(role, config) {
  const { data } = role;
  const model = mapTier(config, id, data.tier);
  const effort = mapEffort(config, id, data.effort);
  const entries = { name: role.name, description: data.description };
  if (model) entries.model = model;
  if (effort) entries.effort = effort;
  entries.tools = [
    ...mapTools(config, id, data.tools, role.name),
    ...(role.mcpTools ?? []),
  ].join(", ");
  if (role.preload?.length > 0) entries.skills = role.preload;
  if (data.alwaysOn === false) entries.omitClaudeMd = true;
  entries["generated-by"] = generatedBy;
  return {
    path: rolePath(role.name),
    content: assemble(entries, preamble, role),
  };
}

export function renderPathRule(rule) {
  if (rule.patterns.length === 0) return null;
  const paths = rule.patterns.map((item) => `  - ${JSON.stringify(item)}`);
  return ruleFile(rulesDir, rule, ["paths:", ...paths]);
}

export function renderHooks() {
  return claudeHooks();
}

export function entrypoints(config) {
  const lines = ["@AGENTS.md"];
  if (config.rules?.memory?.enabled !== false) {
    lines.push("@.agents/memory/MEMORY.md");
  }
  return {
    files: [{ path: "CLAUDE.md", block: lines.join("\n") }],
    links: [".claude/agents"],
  };
}
