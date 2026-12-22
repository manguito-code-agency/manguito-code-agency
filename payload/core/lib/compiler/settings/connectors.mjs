import { readFileSync } from "node:fs";
import { defaultKitPath } from "../kit.mjs";

function failure(message) {
  return Object.assign(new Error(message), { code: "CONNECTOR_INVALID" });
}

function validate(item) {
  const valid =
    item !== null &&
    typeof item === "object" &&
    /^[a-z0-9][a-z0-9-]*$/.test(item.name ?? "") &&
    typeof item.command === "string" &&
    item.command !== "" &&
    Array.isArray(item.args ?? []) &&
    (item.args ?? []).every((arg) => typeof arg === "string");
  if (!valid) throw failure("kit.json connectors is malformed");
}

export function readConnectors(kit) {
  const list = kit.connectors ?? [];
  if (!Array.isArray(list)) throw failure("kit.json connectors is malformed");
  list.forEach(validate);
  return list.map((item) => ({
    name: item.name,
    enabled: item.enabled === true,
    command: item.command,
    args: item.args ?? [],
  }));
}

export function enabledNames(connectors) {
  return connectors.filter((item) => item.enabled).map((item) => item.name);
}

let shipped = null;

function shippedConnectors() {
  shipped ??= readConnectors(JSON.parse(readFileSync(defaultKitPath, "utf8")));
  return shipped;
}

export function shippedNames() {
  return shippedConnectors().map((item) => item.name);
}

export function isShippedConnector(item) {
  return shippedConnectors().some(
    (known) =>
      known.name === item.name &&
      known.command === item.command &&
      JSON.stringify(known.args) === JSON.stringify(item.args),
  );
}

function transport(item, harness) {
  if (item.type === "http") {
    return harness === "antigravity"
      ? { serverUrl: item.url }
      : { type: "http", url: item.url };
  }
  const env = item.env === undefined ? {} : { env: item.env };
  return { command: item.command, args: item.args ?? [], ...env };
}

export function serverConfig(item, harness) {
  const config = transport(item, harness);
  return harness === "antigravity" && item.deny !== undefined
    ? { ...config, disabledTools: item.deny }
    : config;
}
