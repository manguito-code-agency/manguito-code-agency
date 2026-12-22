import { helpersMap } from "./roles.mjs";
import { mapTools } from "./targets/shared.mjs";

const HELPER_TOOLS = {
  claude: new Set([
    "Read",
    "Grep",
    "Glob",
    "LS",
    "NotebookRead",
    "Bash",
    "PowerShell",
    "WebFetch",
    "WebSearch",
  ]),
  antigravity: new Set([
    "read_file",
    "grep_search",
    "find_by_name",
    "list_dir",
    "run_command",
    "search_web",
    "read_url_content",
  ]),
};

export function assertHelperTools(kit, targets, roles) {
  const helpers = new Set(Object.values(helpersMap(roles)).flat());
  for (const { id } of targets) {
    for (const role of roles.filter((item) => helpers.has(item.name))) {
      const tool = mapTools(kit, id, role.data.tools, role.name).find(
        (name) => !HELPER_TOOLS[id]?.has(name),
      );
      if (tool !== undefined) {
        throw new Error(
          `role ${role.name}: a helper may not get the ${tool} tool; kit.json tools.${id} maps one of its tools to it`,
        );
      }
    }
  }
}
