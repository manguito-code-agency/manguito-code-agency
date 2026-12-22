import { lstatSync, readlinkSync } from "node:fs";
import { dirname, isAbsolute, join, relative, sep } from "node:path";

const MAX_HOPS = 40;
const SEPARATOR = sep === "/" ? "/" : /[\\/]/;

function follower(mainDir, changed, links) {
  const written = new Set(changed.map((path) => path.toLowerCase()));
  const targets = new Map(
    [...links].map(([path, target]) => [path.toLowerCase(), target]),
  );
  return (rel) => {
    const key = rel.toLowerCase();
    if (written.has(key)) return targets.get(key) ?? null;
    const path = join(mainDir, rel);
    try {
      return lstatSync(path).isSymbolicLink() ? readlinkSync(path) : null;
    } catch {
      return null;
    }
  };
}

function leaves(mainDir, rel, target, follow) {
  let stack = dirname(rel) === "." ? [] : dirname(rel).split("/");
  let queue = [];
  let hops = 0;
  const enter = (next) => {
    let steps = next;
    if (isAbsolute(next)) {
      steps = relative(mainDir, next);
      stack = [];
      if (isAbsolute(steps)) return false;
    }
    queue = [...steps.split(SEPARATOR), ...queue];
    return true;
  };
  if (!enter(target)) return true;
  while (queue.length > 0) {
    const part = queue.shift();
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (stack.pop() === undefined) return true;
      continue;
    }
    stack.push(part);
    const next = follow(stack.join("/"));
    if (next === null) continue;
    stack.pop();
    hops += 1;
    if (hops > MAX_HOPS || !enter(next)) return true;
  }
  return stack.some((part) => part.toLowerCase() === ".git");
}

export function escapingLinks({ mainDir, changed, links }) {
  if (links.size === 0) return [];
  const follow = follower(mainDir, changed, links);
  return [...links.keys()].filter((rel) =>
    leaves(mainDir, rel, links.get(rel), follow),
  );
}
