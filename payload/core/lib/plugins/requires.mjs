import { randomInt } from "node:crypto";
import { isIPv4 } from "node:net";
import { isUnprintable } from "../printable.mjs";
import { CHECK_TIMEOUT_MS, resolveProgram, runProgram } from "./check-run.mjs";
import {
  MANIFEST_LIMITS,
  SYSTEM_NAMES,
  UNPRINTABLE,
  isHelpLink,
} from "./manifest.mjs";
import { cleanText, compareVersions } from "./registry.mjs";
import { asciiHosts, fit, fitAll } from "./screen.mjs";

const VERSION_TEXT = /(\d{1,9})\.(\d{1,9})(?:\.(\d{1,9}))?/;
const PRIVATE_V4 = /^(127|10|192\.168|172\.(1[6-9]|2\d|3[01]))\./;
const PRIVATE_V6 = /^\[(::1|f[cd][0-9a-f]{2}:[0-9a-f:]*)\]$/;
const NEXT_TITLE = "What now?";
const nextRows = (again, stop = "Stop, change nothing") => [
  { value: "recheck", label: again, aliases: ["r", "re-check", "recheck"] },
  { value: "skip", label: "Leave this plugin out", aliases: ["s", "skip"] },
  { value: "cancel", label: stop, aliases: ["c", "cancel"] },
];
const REVIEW_ROWS = [
  { value: "use", label: "Use these", aliases: ["y", "yes"] },
  { value: "change", label: "Change them", aliases: ["change"] },
];
const GENERATED_LENGTH = 20;
const GENERATED_LETTERS = "abcdefghjkmnpqrstuvwxyz23456789";
const USUAL = "(usual choice)";

const HARNESS_STEP = {
  claude: (connector) =>
    `Claude Code: run /mcp in a new session and sign in to ${connector}`,
  antigravity: (connector) =>
    `Antigravity: sign in to ${connector} in its MCP settings`,
};

const PLAIN_NAME = /^[A-Za-z0-9 ._-]+$/;

const LABELS = {
  tool: (item) => `${item.name} ${item.min} or newer`,
  auth: ({ name }) => (PLAIN_NAME.test(name) ? name : JSON.stringify(name)),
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
  mcp: async (_requirement, { installed }) =>
    unmet(
      installed
        ? "the kit cannot check a sign-in inside your agent app, so update this plugin in your own terminal without --yes"
        : "you sign in after the install, so run this in your own terminal without --yes",
    ),
  async config(requirement, { values }) {
    const problem = configProblem(requirement, values[requirement.key]);
    return problem === null ? met : unmet(problem);
  },
};

export function checkRequirement(requirement, context) {
  return CHECKS[requirement.kind](requirement, context);
}

function entryLines(entry, plugin) {
  const link = entry?.link;
  const address =
    link === undefined || isHelpLink(link) ? link : JSON.stringify(link);
  return [
    ["link", address],
    ["run", entry?.command],
  ]
    .filter(([, text]) => text !== undefined)
    .map(
      ([label, text]) =>
        `${plugin} says, ${label}: ${asciiHosts(cleanText(text, 300))}`,
    );
}

export function settingFlag(plugin, { key, choices }) {
  return `--plugin-config ${plugin}.${key}=<${choices?.join("|") ?? "value"}>`;
}

export function helpLines(plugin, requirement, { platform, harnesses }) {
  const { kind, help } = requirement;
  if (kind === "config") {
    return [`Set it with ${settingFlag(plugin, requirement)}`];
  }
  if (kind !== "mcp") {
    return entryLines(help?.[platform] ?? help?.any, plugin);
  }
  return harnesses.flatMap((harness) => [
    HARNESS_STEP[harness](requirement.connector),
    ...entryLines(help?.[harness], plugin),
  ]);
}

const isSignIn = (requirement) => requirement.kind === "mcp";

export function signIns(requires, values, platform) {
  const kept = effectiveValues(requires, values, platform);
  return requires.filter(
    (item) => isSignIn(item) && applies(item, kept, platform),
  );
}

function unmetEntry(plugin, requirement, reason, platform) {
  return {
    requirement,
    label: requirementLabel(requirement),
    reason,
    help: helpLines(plugin.name, requirement, {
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
      installed: plugin.previous !== undefined,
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

async function chooseNext(ui, plugin, config) {
  const next = await ui.select({
    title: `${plugin.name}: ${NEXT_TITLE}`,
    rows: nextRows(config ? "Answer again" : "Check again", ui.stopLabel),
  });
  return next ?? "cancel";
}

function choiceRows({ choices, labels = {}, default: usual }) {
  const ordered = choices.includes(usual)
    ? [usual, ...choices.filter((choice) => choice !== usual)]
    : choices;
  return ordered.map((choice) => ({
    value: choice,
    label: choice,
    detail: [
      Object.hasOwn(labels, choice) ? cleanText(labels[choice], 80) : "",
      choice === usual ? USUAL : "",
    ]
      .filter(Boolean)
      .join(" "),
  }));
}

function suggestionOf(requirement, kept) {
  const given = [kept[requirement.key], requirement.default];
  return given.find((value) => configProblem(requirement, value) === null);
}

export function forecast(requires, known, kept, platform) {
  const values = {};
  const settings = [];
  for (const requirement of requires.filter(isConfig)) {
    if (!applies(requirement, values, platform)) continue;
    const { key } = requirement;
    const value =
      configProblem(requirement, known[key]) === null
        ? known[key]
        : suggestionOf(requirement, kept);
    if (value !== undefined) values[key] = value;
    settings.push({ requirement, value });
  }
  const needs = requires.filter(
    (item) => !isConfig(item) && applies(item, values, platform),
  );
  return { settings, needs };
}

const isSuggested = (requirement) =>
  requirement.type !== "choice" &&
  (requirement.default !== undefined || requirement.generate === true);

const generatedLetter = () =>
  GENERATED_LETTERS[randomInt(GENERATED_LETTERS.length)];

const generatedValue = () =>
  `mca-${Array.from({ length: GENERATED_LENGTH }, generatedLetter).join("")}`;

async function answer(plugin, requirement, context) {
  const title = `${plugin.name}: ${cleanText(requirement.prompt)}`;
  const current = suggestionOf(requirement, context.kept);
  if (requirement.choices !== undefined) {
    const rows = choiceRows(requirement);
    return context.ui.select({ title, rows, current });
  }
  const shown = current === undefined ? "" : ` [${current}]`;
  const typed = await context.ui.ask(fit(`${title}${shown}`).join("\n"));
  return typed.trim() || (current ?? "");
}

function remember(plugin, key, value, context) {
  context.kept[key] = value;
  context.ui.keep?.(plugin.name, { [key]: value });
}

async function askConfig(plugin, requirement, preset, context) {
  if (configProblem(requirement, preset) === null) {
    return { ok: true, value: preset };
  }
  const usual =
    context.ui.usual === true &&
    suggestionOf(requirement, context.kept) !== undefined;
  const silent = !context.changing && (usual || isSuggested(requirement));
  const value = silent
    ? (suggestionOf(requirement, context.kept) ?? generatedValue())
    : await answer(plugin, requirement, context);
  if (value === null) return { ...unmet("stopped"), stopped: true };
  const problem = configProblem(requirement, value);
  if (problem !== null) return unmet(problem);
  if (silent) context.suggested.push(requirement);
  remember(plugin, requirement.key, value, context);
  return { ok: true, value };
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
  let result = await attempt(
    Object.hasOwn(context.values, requirement.key)
      ? context.values[requirement.key]
      : preset,
  );
  while (!result.ok) {
    if (result.stopped) return { next: "cancel" };
    const entry = unmetEntry(
      plugin,
      requirement,
      result.reason,
      context.platform,
    );
    context.ui.out(`${plugin.name} needs ${entry.label}: ${entry.reason}`);
    const help = config ? [] : entry.help.map((line) => `  ${line}`);
    for (const line of fitAll(help)) context.ui.out(line);
    if (!config && context.ui.usual) return { next: "skip", entry };
    const next = await chooseNext(context.ui, plugin, config);
    if (next !== "recheck") return { next, entry };
    result = await attempt(undefined);
  }
  if (config) context.values[requirement.key] = result.value;
  return { next: "met" };
}

function tellSuggested(plugin, { suggested, values, ui }) {
  if (ui.usual && ui.hold) {
    const random = suggested.filter((item) => item.generate === true);
    ui.hold(
      plugin.name,
      random.map(({ key }) => `${key}: ${values[key]}`),
    );
    return;
  }
  ui.out(`${plugin.name} will use:`);
  for (const { key } of suggested) ui.out(`  ${key}  ${values[key]}`);
}

async function reviewSuggested(plugin, settings, context) {
  const { suggested, values, ui } = context;
  if (suggested.length === 0) return { next: "met" };
  tellSuggested(plugin, context);
  ui.deferred?.(plugin.name);
  if (ui.usual || ui.deferred) return { next: "met" };
  const choice = await ui.select({
    title: `${plugin.name}: use these settings?`,
    rows: REVIEW_ROWS,
  });
  if (choice === null) return { next: "cancel" };
  if (choice === "use") return { next: "met" };
  for (const { key } of suggested) delete values[key];
  const changing = { ...context, changing: true };
  return guideEach(plugin, settings, changing);
}

async function approves(plugin, values, { approve }) {
  return approve === undefined || (await approve(plugin, values));
}

async function guideEach(plugin, requirements, context) {
  for (const requirement of requirements) {
    if (!applies(requirement, context.values, context.platform)) continue;
    const outcome = await guide(plugin, requirement, context);
    if (outcome.next !== "met") return outcome;
  }
  return { next: "met" };
}

async function guidePlugin(plugin, context) {
  const values = {};
  const kept = { ...context.ui.kept?.(plugin.name) };
  const within = { ...context, values, kept, suggested: [] };
  const settings = plugin.requires.filter(isConfig);
  const asked = await guideEach(plugin, settings, within);
  if (asked.next !== "met") return asked;
  const reviewed = await reviewSuggested(plugin, settings, within);
  if (reviewed.next !== "met") return reviewed;
  if (!(await approves(plugin, values, context))) return { next: "declined" };
  const checks = plugin.requires.filter(
    (item) => !isConfig(item) && !isSignIn(item),
  );
  const checked = await guideEach(plugin, checks, within);
  return checked.next === "met" ? { next: "met", values } : checked;
}

async function judgePlugin(plugin, context) {
  const values = effectiveValues(
    plugin.requires,
    plugin.values,
    context.platform,
  );
  if (!(await approves(plugin, values, context))) return { next: "declined" };
  const found = await findUnmet(plugin, context);
  if (found.length > 0) return { next: "unmet", unmet: found };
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
    } else if (outcome.next === "declined") {
      continue;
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
