import { parseJsonObject } from "../../payload/core/lib/json-object.mjs";

export { parseJsonObject };

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

export function renderJson(value) {
  return `${JSON.stringify(value, null, 2)}\n`;
}

const UNSAFE_SEGMENTS = new Set(["__proto__", "constructor", "prototype"]);

function splitPath(dotted) {
  const keys = dotted.split(".");
  if (keys.some((key) => key === "" || UNSAFE_SEGMENTS.has(key))) {
    throw new Error(`unsafe key path: ${dotted}`);
  }
  return keys;
}

export function getPath(root, dotted) {
  let node = root;
  for (const key of splitPath(dotted)) {
    if (!isObject(node) || !Object.hasOwn(node, key)) return { found: false };
    node = node[key];
  }
  return { found: true, value: node };
}

export function setPath(root, dotted, value) {
  const keys = splitPath(dotted);
  let node = root;
  for (const key of keys.slice(0, -1)) {
    if (!isObject(node[key])) node[key] = {};
    node = node[key];
  }
  node[keys.at(-1)] = value;
}

export function deletePath(root, dotted) {
  const keys = splitPath(dotted);
  const chain = [root];
  for (const key of keys.slice(0, -1)) {
    const next = chain.at(-1)?.[key];
    if (!isObject(next)) return;
    chain.push(next);
  }
  delete chain.at(-1)[keys.at(-1)];
  for (let index = chain.length - 1; index > 0; index -= 1) {
    if (Object.keys(chain[index]).length > 0) break;
    delete chain[index - 1][keys[index - 1]];
  }
}

export function manualSnippet(manual) {
  const root = {};
  for (const [key, value] of manual) setPath(root, key, clone(value));
  return renderJson(root);
}

export function mergeOwned(
  current,
  desired,
  previous = {},
  { restorable = () => false } = {},
) {
  const keys = previous.keys ?? [];
  const prior = previous.prior ?? {};
  const value = clone(current);
  const nextPrior = {};
  const owned = [];
  const manual = [];
  for (const [key, wanted] of desired) {
    const existing = getPath(value, key);
    if (keys.includes(key)) {
      if (key in prior) nextPrior[key] = prior[key];
    } else if (existing.found) {
      nextPrior[key] = clone(existing.value);
    }
    setPath(
      value,
      key,
      typeof wanted === "function"
        ? wanted(existing.found ? existing.value : undefined)
        : wanted,
    );
    owned.push(key);
  }
  for (const key of keys) {
    if (owned.includes(key)) continue;
    const found = getPath(value, key);
    const back =
      key in prior &&
      restorable(key, prior[key], found.found ? found.value : undefined);
    if (back) setPath(value, key, clone(prior[key]));
    else {
      deletePath(value, key);
      if (key in prior) manual.push([key, prior[key]]);
    }
  }
  return {
    value,
    keys: owned,
    prior: Object.keys(nextPrior).length > 0 ? nextPrior : null,
    manual,
  };
}

export function releaseOwned(current, previous, restorable) {
  const { value, manual } = mergeOwned(current, [], previous, { restorable });
  return { value, manual };
}

function stringList(value) {
  return Array.isArray(value)
    ? value.filter((item) => typeof item === "string")
    : [];
}

function parentsBlock(root, dotted) {
  let node = root;
  for (const key of splitPath(dotted).slice(0, -1)) {
    if (!Object.hasOwn(node, key)) return false;
    node = node[key];
    if (!isObject(node)) return true;
  }
  return false;
}

export function mergeOwnedItems(
  current,
  path,
  desired,
  previous = {},
  { insist = false } = {},
) {
  const value = clone(current);
  const found = getPath(value, path);
  const untouchable =
    parentsBlock(value, path) || (found.found && !Array.isArray(found.value));
  if (untouchable) {
    return {
      value,
      items: stringList(previous.items?.[path]),
      declined: stringList(previous.declined?.[path]),
      removed: [],
    };
  }
  const list = found.found ? found.value : [];
  const wanted = [...new Set(stringList(desired))];
  const recorded = [...new Set(stringList(previous.items?.[path]))];
  const declined = insist
    ? []
    : [...new Set(stringList(previous.declined?.[path]))];
  const owned = [];
  const removed = [];
  for (const item of recorded) {
    const at = list.lastIndexOf(item);
    if (at === -1) {
      if (!insist && wanted.includes(item) && !declined.includes(item)) {
        declined.push(item);
      }
    } else if (wanted.includes(item)) {
      owned.push(item);
    } else {
      list.splice(at, 1);
      removed.push(item);
    }
  }
  for (const item of wanted) {
    if (owned.includes(item) || declined.includes(item)) continue;
    if (list.includes(item)) continue;
    list.push(item);
    owned.push(item);
  }
  if (list.length > 0 || found.found) setPath(value, path, list);
  if (list.length === 0 && removed.length > 0) deletePath(value, path);
  return { value, items: owned, declined, removed };
}

export function releaseOwnedItems(current, path, previous = {}) {
  const { value, removed } = mergeOwnedItems(current, path, [], previous);
  return { value, removed };
}

export function isEmptyObject(value) {
  return isObject(value) && Object.keys(value).length === 0;
}

const CHAINING = /[;&|<>`$()\r\n]/;

function runsOnlyKit(command, shellForm) {
  if (command === shellForm) return true;
  if (!command.startsWith(`${shellForm} `)) return false;
  return !CHAINING.test(command.slice(shellForm.length));
}

function isMarkedCommand(hook, marker) {
  const { command, args } = hook ?? {};
  if (command === "node" && Array.isArray(args)) {
    return args[0] === marker.script && args[1] === (marker.verb ?? "hook");
  }
  return (
    typeof command === "string" &&
    marker.shellForm !== undefined &&
    runsOnlyKit(command, marker.shellForm)
  );
}

function isKitCommand(hook, markers) {
  return markers.some((marker) => isMarkedCommand(hook, marker));
}

function holdsKitCommand(group, markers) {
  return (
    Array.isArray(group?.hooks) &&
    group.hooks.some((hook) => isKitCommand(hook, markers))
  );
}

function withoutKit(list, markers) {
  return list.flatMap((group) => {
    if (!holdsKitCommand(group, markers)) return [group];
    const kept = group.hooks.filter((hook) => !isKitCommand(hook, markers));
    return kept.length === 0 ? [] : [{ ...group, hooks: kept }];
  });
}

function placeKit(list, groups, markers) {
  const at = list.findIndex((group) => holdsKitCommand(group, markers));
  const rest = withoutKit(list, markers);
  rest.splice(at === -1 ? rest.length : at, 0, ...groups);
  return rest;
}

export function mergeHooks(root, groups, markers) {
  const value = clone(root);
  if (value.hooks !== undefined && !isObject(value.hooks)) return value;
  const hooks = value.hooks ?? {};
  for (const event of Object.keys(hooks)) {
    if (!Array.isArray(hooks[event])) continue;
    const list = placeKit(hooks[event], groups[event] ?? [], markers);
    if (list.length === 0) delete hooks[event];
    else hooks[event] = list;
  }
  for (const [event, list] of Object.entries(groups)) {
    if (!(event in hooks)) hooks[event] = clone(list);
  }
  if (Object.keys(hooks).length === 0) delete value.hooks;
  else value.hooks = hooks;
  return value;
}
