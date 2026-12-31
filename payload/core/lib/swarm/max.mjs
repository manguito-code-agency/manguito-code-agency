export const MIN_AGENTS = 2;
export const MAX_AGENTS = 16;
export const DEFAULT_AGENTS = 4;

export const isAgentCount = (value) =>
  Number.isInteger(value) && value >= MIN_AGENTS && value <= MAX_AGENTS;

export function agentCount(value, label, fallback = DEFAULT_AGENTS) {
  if (value === undefined) return { max: fallback, note: null };
  if (isAgentCount(value)) return { max: value, note: null };
  if (Number.isInteger(value) && value > MAX_AGENTS) {
    return {
      max: MAX_AGENTS,
      note: `${label} is above ${MAX_AGENTS}; using ${MAX_AGENTS}`,
    };
  }
  return {
    max: fallback,
    note: `${label} must be a whole number from ${MIN_AGENTS} to ${MAX_AGENTS}; using ${fallback}`,
  };
}

export function agentLimit(kit, said) {
  const own = agentCount(
    kit?.rules?.workflow?.maxAgents,
    "rules.workflow.maxAgents",
  );
  return said === undefined
    ? own
    : agentCount(said, "max in the list file", own.max);
}
