const PREFIXES = new Set(["builtin", "command", "exec"]);
const DETACHED = new Set(["|", "|&", "&"]);
const CONTINUING = new Set(["&&", "||", "|", "|&"]);

const REDIRECT =
  /^(?:\d+|\{[A-Za-z_][A-Za-z0-9_]*\})?(&>>|&>|>>|>\||<>|<<<|<<-|<<|>&|<&|>|<)(.*)$/;
const DUPLICATE = new Set([">&", "<&"]);
const OPEN_DESCRIPTOR = /^(?:[012]|-)$/;
export const LEAVES = new Set(["exit", "return"]);
const TOGGLES = new Set(["enable", "disable"]);
const EXPANDED_OPERAND = /[$`*?[]/;
const NULLABLE = new Set([">", ">>", "<", "&>", "&>>", ">|", "<>"]);
const PLAIN_OPERAND = /^[^*?[{$`<>]*$/;
const NULL_DEVICES = ["/dev/null"];
const NO_NAMES = new Set();

export const MAX_STATES = 8;

function harmlessRedirect(operator, target, nullDevices) {
  if (target === undefined) return false;
  if (DUPLICATE.has(operator)) return OPEN_DESCRIPTOR.test(target);
  return NULLABLE.has(operator) && nullDevices.includes(target);
}

function operandCount(words, nullDevices) {
  let count = 0;
  for (let at = 0; at < words.length; at += 1) {
    const word = words[at];
    if (/[<>]/.test(word)) {
      if (word.startsWith("{")) return Infinity;
      const redirect = REDIRECT.exec(word);
      if (redirect === null) return Infinity;
      const detached = redirect[2] === "";
      const target = detached ? words[at + 1] : redirect[2];
      if (detached) at += 1;
      if (!harmlessRedirect(redirect[1], target, nullDevices)) return Infinity;
    } else if (word === "$?" || PLAIN_OPERAND.test(word)) {
      count += 1;
    } else {
      return Infinity;
    }
  }
  return count;
}

export function partitionStates(states, before) {
  const live = [];
  const held = [];
  for (const state of states) {
    const skipped =
      state.parked === true ||
      (before === "&&" && state.status === "failed") ||
      (before === "||" && state.status === "ok");
    if (skipped) held.push(state);
    else live.push(state);
  }
  return { live, held };
}

export function skippable(before, state) {
  return before === "||" && (state.status ?? null) === null;
}

export function startsList(before) {
  return !CONTINUING.has(before);
}

export function shadowedLeaves(tokens) {
  const first = PREFIXES.has(tokens[0]) ? 1 : 0;
  if (!TOGGLES.has(tokens[first])) return [];
  return tokens.slice(first + 1).flatMap((word) => {
    if (LEAVES.has(word)) return [word];
    return EXPANDED_OPERAND.test(word) ? [...LEAVES] : [];
  });
}

export function departure({
  before,
  status,
  tokens,
  after,
  nested,
  inFunction,
  nullDevices = NULL_DEVICES,
  disabled = NO_NAMES,
}) {
  if (before !== "||" || status !== "failed" || nested) return "stay";
  if (DETACHED.has(after)) return "stay";
  const first = PREFIXES.has(tokens[0]) ? 1 : 0;
  const name = tokens[first];
  if (name !== "exit" && !(name === "return" && inFunction)) return "stay";
  if (disabled.has(name)) return "stay";
  if (operandCount(tokens.slice(first + 1), nullDevices) > 1) return "stay";
  return name;
}

export function unwound(state, opens, closes) {
  if (opens === 0 && closes === 0) return state;
  const stack = [...state.stack];
  for (let n = 0; n < opens; n += 1) stack.push(state.cwd);
  let cwd = state.cwd;
  for (let n = 0; n < closes; n += 1) cwd = stack.pop() ?? cwd;
  return { ...state, cwd, stack, old: closes > 0 ? null : (state.old ?? null) };
}

export function mergeStates(states, extra, keyOf) {
  const byKey = new Map();
  for (const state of [...states, ...extra]) {
    const key = keyOf(state);
    const prior = byKey.get(key);
    if (prior === undefined) {
      byKey.set(key, state);
    } else {
      const phantom = prior.phantom === true && state.phantom === true;
      byKey.set(key, { ...prior, phantom });
    }
  }
  return [...byKey.values()];
}

export function keepStates(states, shielded = []) {
  const shield = new Set(shielded);
  const rank = (state) => {
    if (state.phantom !== true) return 0;
    return shield.has(state) ? 1 : 2;
  };
  return [...states]
    .sort((left, right) => rank(left) - rank(right))
    .slice(0, MAX_STATES);
}

export function forkReason(reason, move) {
  return `${reason} The command reaches it when \`${move}\` fails and the shell keeps going: use \`${move} && …\` or give the path in the command.`;
}
