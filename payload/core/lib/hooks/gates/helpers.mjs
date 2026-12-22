import { readPlainFile, SafePathError } from "../../safe-path.mjs";

const MAP = ".agents/hooks.json";
const ECHO_LENGTH = 64;

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isNames(value) {
  return Array.isArray(value) && value.every((v) => typeof v === "string");
}

function whyUnread(error) {
  if (error instanceof SafePathError) return "is a link or not a plain file";
  if (error.code === "ENOENT") return "is missing";
  return "cannot be read";
}

function listIn(text, parent) {
  try {
    const { helpers = {} } = JSON.parse(text);
    if (!isObject(helpers)) return null;
    const list = Object.hasOwn(helpers, parent) ? helpers[parent] : [];
    return isNames(list) ? list : null;
  } catch {
    return null;
  }
}

function allowedFor(workspace, parent) {
  let text;
  try {
    text = readPlainFile(workspace, MAP);
  } catch (error) {
    return { problem: `${MAP} ${whyUnread(error)}` };
  }
  const list = listIn(text, parent);
  return list ? { list } : { problem: `${MAP} has no readable helpers map` };
}

function refusal(event, workspace) {
  if (event.unreadable) {
    return "the hook input is not readable, so this subagent may start no helper.";
  }
  const parent = event.agentType;
  if (!parent) return "a subagent with no agent_type may start no helper.";
  const { list, problem } = allowedFor(workspace, parent);
  if (problem) {
    return `${parent} may start no helper: ${problem}. Report it; \`node .agents/core/bin/mca.mjs sync\` rewrites the map.`;
  }
  if (list.length === 0) {
    return `${parent} may start no helper: ${MAP} lists none for it (helpers come from a helper role's helperOf, not from the agents tool).`;
  }
  const type = event.helperType;
  if (list.includes(type)) return null;
  const asked = type
    ? `not ${JSON.stringify(type.slice(0, ECHO_LENGTH))}`
    : "and a call without subagent_type means general-purpose";
  return `${parent} may start only ${list.join(", ")}, ${asked}.`;
}

function judge(event, { workspace, lapsed }) {
  if (lapsed) {
    return `a subagent may start no helper in an unreviewed workspace: ${lapsed.reason}.`;
  }
  try {
    return refusal(event, workspace);
  } catch {
    return "the helper list could not be checked, so no helper may start.";
  }
}

export const helpers = {
  key: "helpers",
  events: ["pre-tool"],
  run(event, ctx) {
    if (event.tool !== "agents" || !event.fromSubagent) return null;
    const why = judge(event, ctx);
    return why === null
      ? null
      : { action: "block", message: `helpers: ${why}` };
  },
};
