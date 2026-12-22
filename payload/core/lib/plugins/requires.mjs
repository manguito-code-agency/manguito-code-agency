import { isIPv4 } from "node:net";
import { isUnprintable } from "../printable.mjs";
import { CHECK_TIMEOUT_MS, resolveProgram, runProgram } from "./check-run.mjs";
import { MANIFEST_LIMITS, SYSTEM_NAMES, UNPRINTABLE } from "./manifest.mjs";
import { cleanText, compareVersions } from "./registry.mjs";
import { asciiHosts, fit, fitAll } from "./screen.mjs";

const VERSION_TEXT = /(\d{1,9})\.(\d{1,9})(?:\.(\d{1,9}))?/;
const PRIVATE_V4 = /^(127|10|192\.168|172\.(1[6-9]|2\d|3[01]))\./;
const PRIVATE_V6 = /^\[(::1|f[cd][0-9a-f]{2}:[0-9a-f:]*)\]$/;
const CHOICE_REPLIES = {
  r: "recheck",
  "re-check": "recheck",
  recheck: "recheck",
  s: "skip",
  skip: "skip",
  c: "cancel",
  cancel: "cancel",
};
const CHOICE_TRIES = 3;
export const CHOICE_QUESTION =
  "[r]e-check / [s]kip this plugin / [c]ancel all:";

const HARNESS_STEP = {
  claude: (connector) =>
    `Claude Code: run /mcp and sign in to ${connector}, then answer r`,
  antigravity: (connector) =>
    `Antigravity: sign in to ${connector} in its MCP settings, then answer r`,
};

const LABELS = {
  tool: (item) => `${item.name} ${item.min} or newer`,
  auth: (item) => item.name,
  mcp: (item) => `sign-in for connector ${item.connector}`,
  config: (item) => `setting ${item.key}`,
};

export const requirementLabel = (requirement) =>
  LABELS[requirement.kind](requirement);

export function systemProblem(systems, platform) {
  if (systems === undefined || systems.includes(SYSTEM_NAMES[platform])) {
    return null;
  }
  return `not for this OS (it runs on ${systems.join(", ")})`;
}

export function applies({ os, when }, values, platform) {
  if (os !== undefined && !os.includes(platform)) return false;
  if (when === undefined) return true;
  return Object.hasOwn(values, when.config) && values[when.config] === when.is;
}

function isWebAddress(value) {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  const web = url.protocol === "https:" || url.protocol === "http:";
  return web && url.username === "" && url.password === "";
}

const isLocalHost = (host) =>
  host === "localhost" ||
  (isIPv4(host) && PRIVATE_V4.test(host)) ||
  PRIVATE_V6.test(host);

function urlProblem(value, { secure }) {
  if (!isWebAddress(value)) {
    return "must be an http or https address without a sign-in";
  }
  const { protocol, hostname } = new URL(value);
  if (!secure || protocol === "https:" || isLocalHost(hostname)) return null;
  return "must use https (plain http only for localhost or a private network address)";
}

const FORMS = {
  choice: (value, { choices }) =>
    choices.includes(value) ? null : `must be one of ${choices.join(", ")}`,
  slug: (value) =>
    /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(value)
      ? null
      : "must be letters, digits, - and _",
  url: urlProblem,
  email: (value) =>
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)
      ? null
      : "must be an email address",
  text: () => null,
};

export function configProblem(requirement, value) {
  if (typeof value !== "string" || value === "") return "has no value";
  const max = requirement.max ?? MANIFEST_LIMITS.string;
  if (value.length > max) return `is longer than ${max} characters`;
  const hidden =
    UNPRINTABLE.test(value) ||
    [...value].some((char) => isUnprintable(char, { keepTab: false }));
  if (hidden) return "holds a control or invisible character";
  return FORMS[requirement.type](value, requirement);
}

const isConfig = (requirement) => requirement.kind === "config";

function configsFirst(requires) {
  return [
    ...requires.filter(isConfig),
    ...requires.filter((requirement) => !isConfig(requirement)),
  ];
}

export function effectiveValues(requires, values, platform) {
  const kept = {};
  for (const requirement of requires.filter(isConfig)) {
    const { key } = requirement;
    if (!applies(requirement, kept, platform)) continue;
    if (!Object.hasOwn(values, key)) continue;
    if (configProblem(requirement, values[key]) === null) {
      kept[key] = values[key];
    }
  }
  return kept;
}

function runFailure({ failed, timedOut, status }, timeoutMs) {
  if (failed) return "could not be started";
  if (timedOut) return `did not finish within ${timeoutMs / 1000} s`;
  if (status === null) return "was ended by a signal";
  return status === 0 ? null : `exited with code ${status}`;
}

const met = { ok: true };
const unmet = (reason) => ({ ok: false, reason });
const triple = (parts) => parts.map((part) => Number(part ?? 0)).join(".");

async function runNamed(name, args, context) {
  const found = resolveProgram(name, context);
  if (!found.ok) return found;
  const result = await runProgram(found.file, args, context);
  const failure = runFailure(result, context.timeoutMs ?? CHECK_TIMEOUT_MS);
  return failure === null
    ? { ok: true, output: result.output }
    : unmet(`${name} ${failure}`);
}

const CHECKS = {
  async tool({ name, versionArg, min }, context) {
    const ran = await runNamed(name, [versionArg], context);
    if (!ran.ok) return ran;
    const version = VERSION_TEXT.exec(ran.output);
    if (version === null) return unmet(`${name} printed no version number`);
    const found = triple(version.slice(1));
    const wanted = min.split(".");
    const needed = triple([wanted[0], wanted[1], wanted[2]]);
    return compareVersions(found, needed) >= 0
      ? met
      : unmet(`found ${name} ${found}`);
  },
  async auth({ check: [name, ...args] }, context) {
    const ran = await runNamed(name, args, context);
    return ran.ok ? met : unmet(`not signed in: ${ran.reason}`);
  },
  mcp: async () => unmet("only you can confirm a sign-in in your harness"),
  async config(requirement, { values }) {
    const problem = configProblem(requirement, values[requirement.key]);
    return problem === null ? met : unmet(problem);
  },
};

export function checkRequirement(requirement, context) {
  return CHECKS[requirement.kind](requirement, context);
}

function entryLines(entry) {
  return [
    ["Link", entry?.link],
    ["Run", entry?.command],
  ]
    .filter(([, text]) => text !== undefined)
    .map(([label, text]) => `${label}: ${asciiHosts(cleanText(text, 300))}`);
}

export function settingFlag(plugin, { key, choices }) {
  return `--plugin-config ${plugin}.${key}=<${choices?.join("|") ?? "value"}>`;
}

export function helpLines(requirement, { plugin, platform, harnesses }) {
  const { kind, help } = requirement;
  if (kind === "config") {
    return [`Set it with ${settingFlag(plugin, requirement)}`];
  }
  if (kind !== "mcp") return entryLines(help?.[platform] ?? help?.any);
  return harnesses.flatMap((harness) => [
    HARNESS_STEP[harness](requirement.connector),
    ...entryLines(help?.[harness]),
  ]);
}

function unmetEntry(plugin, requirement, reason, platform) {
  return {
    requirement,
    label: requirementLabel(requirement),
    reason,
    help: helpLines(requirement, {
      plugin: plugin.name,
      platform,
      harnesses: plugin.harnesses,
    }),
  };
}

export async function findUnmet(plugin, context, { kinds } = {}) {
  const { platform } = context;
  const values = effectiveValues(plugin.requires, plugin.values, platform);
  const found = [];
  for (const requirement of configsFirst(plugin.requires)) {
    if (kinds !== undefined && !kinds.includes(requirement.kind)) continue;
    if (!applies(requirement, values, platform)) continue;
    const result = await checkRequirement(requirement, {
      ...context,
      values: plugin.values,
    });
    if (!result.ok) {
      found.push(unmetEntry(plugin, requirement, result.reason, platform));
    }
  }
  return found;
}

export function missingLines(name, unmetList) {
  return fitAll([
    `${name} needs:`,
    ...unmetList.flatMap(({ label, reason, help }) => [
      `  ${label}: ${reason}`,
      ...help.map((line) => `    ${line}`),
    ]),
  ]);
}

async function chooseNext(ui) {
  for (let tries = 0; tries < CHOICE_TRIES; tries += 1) {
    const reply = (await ui.ask(CHOICE_QUESTION)).trim().toLowerCase();
    if (Object.hasOwn(CHOICE_REPLIES, reply)) return CHOICE_REPLIES[reply];
  }
  return "cancel";
}

async function askConfig(plugin, requirement, preset, context) {
  let value = preset;
  if (configProblem(requirement, value) !== null) {
    const choices =
      requirement.choices === undefined
        ? ""
        : ` (${requirement.choices.join(", ")})`;
    const question = `${plugin.name}: ${cleanText(requirement.prompt)}${choices}`;
    value = (await context.ui.ask(fit(question).join("\n"))).trim();
  }
  const problem = configProblem(requirement, value);
  return problem === null ? { ok: true, value } : unmet(problem);
}

async function guide(plugin, requirement, context) {
  const config = isConfig(requirement);
  const attempt = (preset) =>
    config
      ? askConfig(plugin, requirement, preset, context)
      : checkRequirement(requirement, context);
  const preset =
    config && Object.hasOwn(plugin.values, requirement.key)
      ? plugin.values[requirement.key]
      : undefined;
  let result = await attempt(preset);
  while (!result.ok) {
    const entry = unmetEntry(
      plugin,
      requirement,
      result.reason,
      context.platform,
    );
    context.ui.out(`${plugin.name} needs ${entry.label}: ${entry.reason}`);
    const help = config ? [] : entry.help.map((line) => `  ${line}`);
    for (const line of fitAll(help)) context.ui.out(line);
    const next = await chooseNext(context.ui);
    if (next !== "recheck") return { next, entry };
    result = requirement.kind === "mcp" ? met : await attempt(undefined);
  }
  if (config) context.values[requirement.key] = result.value;
  return { next: "met" };
}

async function guidePlugin(plugin, context) {
  const values = {};
  for (const requirement of configsFirst(plugin.requires)) {
    if (!applies(requirement, values, context.platform)) continue;
    const outcome = await guide(plugin, requirement, { ...context, values });
    if (outcome.next !== "met") return outcome;
  }
  return { next: "met", values };
}

async function judgePlugin(plugin, context) {
  const found = await findUnmet(plugin, context);
  if (found.length > 0) return { next: "unmet", unmet: found };
  const values = effectiveValues(
    plugin.requires,
    plugin.values,
    context.platform,
  );
  return { next: "met", values };
}

export async function settleRequirements(plugins, context) {
  const ready = [];
  const skipped = [];
  const refused = [];
  for (const plugin of plugins) {
    const outcome = context.ui
      ? await guidePlugin(plugin, context)
      : await judgePlugin(plugin, context);
    const { name } = plugin;
    if (outcome.next === "met") {
      ready.push({ name, values: outcome.values });
    } else if (outcome.next === "cancel") {
      return { outcome: "cancelled", ready: [], skipped, refused };
    } else if (outcome.next === "skip") {
      skipped.push({ name, unmet: [outcome.entry] });
    } else {
      (plugin.named ? refused : skipped).push({ name, unmet: outcome.unmet });
    }
  }
  if (refused.length === 0) {
    return { outcome: "settled", ready, skipped, refused };
  }
  return { outcome: "refused", ready: [], skipped, refused };
}
