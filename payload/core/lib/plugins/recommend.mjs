import { existsSync } from "node:fs";
import { join } from "node:path";
import { resolveProgram } from "./check-run.mjs";

const PREDICATES = {
  gitRemoteHost: (host, facts) => facts.hosts.has(host.toLowerCase()),
  connector: (name, facts) => facts.connectors.has(name),
  stack: (tag, facts) => facts.stacks.has(tag),
  tool: (name, facts) => resolveProgram(name, facts).ok,
  path: (value, facts) => existsSync(join(facts.homedir, value.slice(2))),
  never: () => false,
  any: (list, facts) => list.some((item) => recommends(item, facts)),
  all: (list, facts) => list.every((item) => recommends(item, facts)),
};

export function recommends(predicate, facts) {
  if (predicate === undefined) return false;
  const [[name, value]] = Object.entries(predicate);
  return PREDICATES[name](value, facts);
}
