import { antigravityHooks } from "../hooks/antigravity.mjs";
import {
  assemble,
  generatedBy,
  mapTier,
  mapTools,
  ruleFile,
} from "./shared.mjs";

export const id = "antigravity";
export const rulesDir = ".agents/rules";
export const skillsDir = ".agents/skills";

export const ALLOWED_TIERS = ["inherit", "flash_lite", "flash", "pro"];

export const RESERVED_NAMES = [
  "self",
  "browser",
  "research",
  "deepagent",
  "review-agent",
];

export const KNOWN_TOOLS = [
  "read_file",
  "write_file",
  "edit_file",
  "run_command",
  "search_web",
  "read_url_content",
  "invoke_subagent",
  "send_message",
  "manage_task",
  "grep_search",
  "find_by_name",
  "list_dir",
];

const preamble =
  "Harness: Antigravity. Spawn a specialist with `invoke_subagent` (`TypeName` is the role name) and a complete, self-contained brief. Omit its `Model` argument and never pass `inherit`: each role file sets its own model. Coordinate with `send_message` and `manage_task`. Search by running `rg`, `find` or `git grep` through `run_command`. Use only the tools this file lists.";

function skillsPreamble({ skills }) {
  if (skills === undefined) return preamble;
  const paths = skills.map((name) => `.agents/skills/${name}/SKILL.md`);
  return `${preamble}\n\nRead these skills first, when present: ${paths.join(", ")}`;
}

export function rolePath(name) {
  return `.agents/agents/${name}/agent.md`;
}

function checkedModel(role, config) {
  const value = mapTier(config, id, role.data.tier);
  if (value === "") return "";
  const lowered = typeof value === "string" ? value.toLowerCase() : value;
  if (!ALLOWED_TIERS.includes(lowered)) {
    throw new Error(
      `role ${role.name}: tiers.antigravity.${role.data.tier} "${String(value)}" is not one of ${ALLOWED_TIERS.join(", ")}; Antigravity skips an agent with any other model`,
    );
  }
  return lowered;
}

function checkName(role) {
  if (!RESERVED_NAMES.includes(role.name.toLowerCase())) return;
  throw new Error(
    `role ${role.name}: the name is reserved by Antigravity (${RESERVED_NAMES.join(", ")}); rename .agents/overlay/roles/${role.name}.md`,
  );
}

export function renderRole(role, config) {
  const { data } = role;
  checkName(role);
  const model = checkedModel(role, config);
  const entries = { name: role.name, description: data.description };
  if (model) entries.model = model;
  entries.mainAgent = data.tier === "deep";
  entries.subagent = true;
  entries.tools = mapTools(config, id, data.tools, role.name);
  entries["generated-by"] = generatedBy;
  return {
    path: rolePath(role.name),
    content: assemble(entries, skillsPreamble(role), role),
  };
}

export function renderPathRule(rule) {
  const onDemand = rule.globs.length === 0;
  const fields = onDemand
    ? ["trigger: model_decision"]
    : ["trigger: glob", `globs: ${JSON.stringify(rule.globs.join(", "))}`];
  if (rule.description !== null) {
    fields.push(`description: ${JSON.stringify(rule.description)}`);
  }
  return ruleFile(rulesDir, rule, fields);
}

export function renderHooks() {
  return antigravityHooks();
}

export function entrypoints() {
  return { files: [], links: [".agents/agents"] };
}
