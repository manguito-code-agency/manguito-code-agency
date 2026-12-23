import { HIDDEN } from "../printable.mjs";
import { parseJsonObject } from "../json-object.mjs";

export const STAGED_REASONS = [
  "offline",
  "signed-out",
  "permission",
  "plan-limit",
  "provider-error",
];
const ENTRY = /^[A-Za-z0-9._-]{1,200}$/;
const TOOL = /^[A-Za-z0-9_-]{1,64}$/;
const HIDDEN_CHARS = new RegExp(HIDDEN.source, "gu");

export function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

const text = (value) => typeof value === "string";
const count = (value) => Number.isInteger(value) && value >= 0;
const entry = (value) => text(value) && ENTRY.test(value);
const optional = (test) => (value) => value === undefined || test(value);

function isCall(value, { connectors }) {
  return (
    isObject(value) &&
    Object.keys(value).every((key) =>
      ["connector", "tool", "arguments"].includes(key),
    ) &&
    text(value.tool) &&
    TOOL.test(value.tool) &&
    connectors.some(
      ({ name, deny = [] }) =>
        name === value.connector && !deny.includes(value.tool),
    ) &&
    isObject(value.arguments)
  );
}

const SHAPES = {
  done: { data: isObject },
  staged: {
    entry,
    reason: (value) => STAGED_REASONS.includes(value),
    n: optional(count),
    target: optional(text),
    detail: optional(text),
  },
  agent: { entry, call: isCall, remaining: optional(count) },
  refused: { reason: text },
  unsupported: {},
};

export const SUCCESS = ["done", "staged", "agent"];

export function parseReply(output, allowed) {
  const parsed = parseJsonObject(output);
  if (!parsed.ok) return null;
  const { status, ...rest } = parsed.value;
  if (!Object.hasOwn(SHAPES, status)) return null;
  const shape = SHAPES[status];
  const known = Object.keys(rest).every((key) => Object.hasOwn(shape, key));
  const sound = Object.entries(shape).every(([key, test]) =>
    test(rest[key], allowed),
  );
  return known && sound ? parsed.value : null;
}

const escaped = (char) =>
  Array.from(
    { length: char.length },
    (_, at) => `\\u${char.charCodeAt(at).toString(16).padStart(4, "0")}`,
  ).join("");

export function replyLine(reply) {
  return `${JSON.stringify(reply).replace(HIDDEN_CHARS, escaped)}\n`;
}
