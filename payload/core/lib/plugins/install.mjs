import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { defaultKitPath } from "../compiler/kit.mjs";
import { byName, listTree, sha256 } from "../digest.mjs";
import { renameRetry } from "../fs-retry.mjs";
import { parseFrontmatter } from "../frontmatter.mjs";
import { explorerGrantText, isWanted, pluginItems } from "./contributions.mjs";
import { changedPaths, readManifestText } from "./changes.mjs";
import { applies, configProblem, effectiveValues } from "./requires.mjs";
import { isWiredHook } from "./hook-events.mjs";
import {
  GRANTED_CORE_ROLE,
  MANIFEST_FILE,
  manifestHead,
  addressProblem,
  parseManifest,
} from "./manifest.mjs";
import { cleanText, needsNewerKit } from "./registry.mjs";
import { asciiHosts, fitAll, quote, shown } from "./screen.mjs";

const PLUGINS_REL = ".agents/plugins";

const NOT_WIRED = [
  [
    ({ hooks }) => hooks.some((hook) => !isWiredHook(hook)),
    "Not wired: some of the plugin's hooks use an event this version does not wire (see docs/plugins.md).",
  ],
];

export function notWiredLines({ contributions }) {
  return NOT_WIRED.filter(([applies]) => applies(contributions)).map(
    ([, line]) => line,
  );
}

const SEGMENT = /^[A-Za-z0-9_@+.-]+$/;
const DEVICE = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i;
const INSTRUCTION_FILES = new Set([
  "agents.md",
  "claude.md",
  "claude.local.md",
  "gemini.md",
]);
const REFUSED_MODES = {
  100755: "is executable",
  120000: "is a link",
  160000: "is a submodule",
};
const COMMON_LICENSES = new Set([
  "0BSD",
  "Apache-2.0",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "ISC",
  "MIT",
  "MPL-2.0",
  "Unlicense",
]);
const HELPER_TEXT = { researcher: "researcher (read-only, web)" };
const POWERS = {
  read: "read files",
  search: "search files",
  shell: "run commands",
  write: "create files",
  edit: "edit files",
  web: "use the web",
  agents: "start agents",
};
const ACCESS_CLAIMS = {
  "read-only": "says it only reads",
  "plans-only": "says it only writes plans",
  "docs-only": "says it only writes docs",
  "reports-only": "says it only writes reports",
  write: "says it changes files",
};
const PROSE_FILE = /(\.(md|txt|json)|(^|\/)(LICENSE|NOTICE))$/i;
const MARKDOWN_GROUPS = [
  ["rules", "rule"],
  ["pathRules", "path rule"],
];

export class PluginError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "PluginError";
    this.code = code;
  }
}

function refused(message) {
  return new PluginError("PLUGIN_REFUSED", message);
}

export function pluginRoot(name) {
  return `${PLUGINS_REL}/${name}`;
}

function assertEntrySafe(entry) {
  const shown = cleanText(entry.path, 120);
  if (entry.mode !== "100644" || entry.type !== "blob") {
    const why = REFUSED_MODES[entry.mode] ?? "is not a regular file";
    throw refused(`${shown} ${why}; a plugin holds plain files only`);
  }
  const unsafe = entry.path
    .split("/")
    .some(
      (part) =>
        !SEGMENT.test(part) ||
        part.endsWith(".") ||
        DEVICE.test(part) ||
        part.toLowerCase() === "node_modules",
    );
  if (unsafe || entry.path.length > 200) {
    throw refused(`${shown} is not a file name the kit accepts`);
  }
}

function assertNoCaseClash(entries) {
  const seen = new Map();
  for (const { path } of entries) {
    const parts = path.split("/");
    for (let depth = 1; depth <= parts.length; depth += 1) {
      const prefix = parts.slice(0, depth).join("/");
      const folded = prefix.toLowerCase();
      if ((seen.get(folded) ?? prefix) !== prefix) {
        throw refused(
          `${cleanText(prefix, 120)} differs from another name only by letter case`,
        );
      }
      seen.set(folded, prefix);
    }
  }
}

function isLeftOut(path) {
  const parts = path.split("/");
  return (
    parts.some((part) => part.startsWith(".")) ||
    INSTRUCTION_FILES.has(parts.at(-1).toLowerCase())
  );
}

function declaresHooks(content) {
  const text = content.toString("utf8").replace(/^\uFEFF/, "");
  if (!/^---[ \t]*\r?\n/.test(text)) return false;
  const lines = text.split("\n").map((line) => line.replace(/\r$/, ""));
  const close = lines.findIndex(
    (line, index) => index > 0 && /^---[ \t]*$/.test(line),
  );
  if (close === -1) return true;
  const header = lines
    .slice(1, close)
    .filter((line) => line.trim() !== "" && !line.startsWith("#"));
  if (header.some((line) => /[\r\u0085\u2028\u2029]/.test(line))) return true;
  return header.some((line, index) => {
    if (index > 0 && /^([ \t]|-(\s|$))/.test(line)) return false;
    const key = /^([A-Za-z0-9_-]+):(\s|$)/.exec(line)?.[1];
    return key === undefined || key.toLowerCase() === "hooks";
  });
}

function matching(files, pattern) {
  const star = pattern.lastIndexOf("*");
  if (star === -1) return files.filter((path) => path === pattern);
  const head = pattern.slice(0, star);
  const tail = pattern.slice(star + 1);
  return files.filter(
    (path) =>
      path.startsWith(head) &&
      path.endsWith(tail) &&
      !path.slice(head.length, path.length - tail.length).includes("/"),
  );
}

function expandMarkdown(files, patterns = []) {
  const found = patterns.flatMap((pattern) => {
    const hits = matching(files, pattern);
    if (hits.length === 0) throw refused(`${pattern} matches no file`);
    return hits;
  });
  return [...new Set(found)].sort(byName);
}

function expandSkills(files, patterns = []) {
  const folders = files
    .filter((path) => path.endsWith("/SKILL.md"))
    .map((path) => path.slice(0, -"/SKILL.md".length));
  const found = patterns.flatMap((pattern) => {
    const hits = matching(folders, pattern);
    if (hits.length === 0) throw refused(`${pattern} has no SKILL.md`);
    return hits;
  });
  return [...new Set(found)].sort(byName);
}

function declaredScripts(manifest) {
  const { hooks = [], commands = {} } = manifest.contributes;
  return [
    ...hooks.map((hook) => hook.script),
    ...Object.values(commands),
    ...Object.values(manifest.provides).map((provider) => provider.script),
  ];
}

function without(requirement, dropped) {
  return Object.fromEntries(
    Object.entries(requirement).filter(([key]) => key !== dropped),
  );
}

function assertDefaults(requires) {
  for (const [at, item] of requires.entries()) {
    if (item.kind !== "config" || item.default === undefined) continue;
    const problem = configProblem(item, item.default);
    if (problem !== null) {
      throw refused(`requires[${at}].default ${problem}`);
    }
  }
}

function assertRoleUses(roleUses, roles) {
  for (const name of Object.keys(roleUses)) {
    if (name === GRANTED_CORE_ROLE) continue;
    const key = `contributes.roleUses.${name}`;
    const own = roles.filter((path) => path.split("/").at(-1) === `${name}.md`);
    if (own.length !== 1) {
      throw refused(`${key} must name exactly one role file of this plugin`);
    }
    if (existsSync(new URL(`../../roles/${name}.md`, import.meta.url))) {
      throw refused(`${key} names a core role`);
    }
  }
}

function assertCompilable(name, contributions, files) {
  const content = new Map(files.map((file) => [file.path, file.content]));
  try {
    return pluginItems(name, contributions, {
      paths: [...content.keys()],
      read: (path) => content.get(path),
      kit: JSON.parse(readFileSync(defaultKitPath, "utf8")),
    });
  } catch (error) {
    throw refused(cleanText(error.message, 300));
  }
}

function contributionsOf(manifest, files) {
  const paths = files.map((file) => file.path);
  const { contributes } = manifest;
  const missing = declaredScripts(manifest).find(
    (script) => !paths.includes(script),
  );
  if (missing !== undefined) throw refused(`${missing} is declared but absent`);
  assertDefaults(manifest.requires);
  const contributions = {
    harnesses: manifest.harnesses,
    ...(manifest.systems !== undefined && { systems: manifest.systems }),
    roles: expandMarkdown(paths, contributes.roles),
    rules: expandMarkdown(paths, contributes.rules),
    pathRules: expandMarkdown(paths, contributes.pathRules),
    skills: expandSkills(paths, contributes.skills),
    connectors: contributes.connectors ?? [],
    hooks: contributes.hooks ?? [],
    repoWrites: contributes.repoWrites ?? [],
    roleUses: contributes.roleUses ?? {},
    commands: contributes.commands ?? {},
    provides: manifest.provides,
    requires: manifest.requires.map((item) => without(item, "help")),
    ...(manifest.afterInstall !== undefined && {
      afterInstall: manifest.afterInstall,
    }),
  };
  assertRoleUses(contributions.roleUses, contributions.roles);
  const loaded = new Set([
    ...contributions.roles,
    ...contributions.rules,
    ...contributions.pathRules,
  ]);
  const inSkill = (path) =>
    path.endsWith(".md") &&
    contributions.skills.some((skill) => path.startsWith(`${skill}/`));
  const hooked = files.find(
    (file) =>
      (loaded.has(file.path) || inSkill(file.path)) &&
      declaresHooks(file.content),
  );
  if (hooked !== undefined) {
    throw refused(
      `${hooked.path} has frontmatter that declares hooks or is not plain; hooks go in the manifest`,
    );
  }
  const items = assertCompilable(manifest.name, contributions, files);
  contributions.rolePowers = Object.fromEntries(
    items.roles.map((role) => [role.name, powersOf(role.data)]),
  );
  contributions.help = manifest.requires.map((item) => item.help ?? null);
  contributions.ruleBytes = files
    .filter((file) => contributions.rules.includes(file.path))
    .reduce((sum, file) => sum + file.content.length, 0);
  return contributions;
}

function powersOf({ tools, access = "write", alwaysOn = true }) {
  return { tools, access, alwaysOn };
}

export function recordedText(workspace, record, path) {
  const rel = `${pluginRoot(record.name)}/${path}`;
  try {
    const content = readFileSync(join(workspace, rel));
    return sha256(content) === record.hashes[rel]
      ? content.toString("utf8")
      : null;
  } catch {
    return null;
  }
}

function filledPowers(workspace, record) {
  const found = record.contributions.roles.flatMap((path) => {
    const text = recordedText(workspace, record, path);
    if (text === null) return [];
    const { data } = parseFrontmatter(text);
    return [[path.split("/").at(-1).slice(0, -".md".length), powersOf(data)]];
  });
  return Object.fromEntries(found);
}

function filledHelp(workspace, record) {
  const parsed = parseManifest(
    recordedText(workspace, record, MANIFEST_FILE) ?? "",
  );
  return parsed.ok
    ? parsed.manifest.requires.map((item) => item.help ?? null)
    : [];
}

export function completeRecord(workspace, record) {
  const { contributions } = record;
  return {
    ...record,
    contributions: {
      ...contributions,
      rolePowers: contributions.rolePowers ?? filledPowers(workspace, record),
      help: contributions.help ?? filledHelp(workspace, record),
    },
  };
}

function assertKit({ name, minKit }, kitVersion) {
  if (!needsNewerKit(minKit, kitVersion)) return;
  throw new PluginError(
    "PLUGIN_NEEDS_KIT",
    `${name} needs kit ${minKit} or newer; this workspace runs ${kitVersion}`,
  );
}

export function verifySnapshot(snapshot, { tag, kitVersion }) {
  snapshot.entries.forEach(assertEntrySafe);
  assertNoCaseClash(snapshot.entries);
  const files = snapshot.entries
    .filter((entry) => !isLeftOut(entry.path))
    .map((entry) => ({ path: entry.path, content: entry.content }))
    .sort((a, b) => byName(a.path, b.path));
  const source = files.find((file) => file.path === MANIFEST_FILE);
  if (source === undefined) throw refused(`No ${MANIFEST_FILE} at its root`);
  const parsed = parseManifest(source.content);
  if (!parsed.ok) {
    const head = manifestHead(source.content);
    if (head !== null) assertKit(head, kitVersion);
    throw refused(`${MANIFEST_FILE}: ${parsed.reason}`);
  }
  const { manifest } = parsed;
  const address = addressProblem(manifest);
  if (address !== null) throw refused(`${MANIFEST_FILE}: ${address}`);
  if (tag !== null && `v${manifest.version}` !== tag) {
    throw refused(
      `The manifest says ${manifest.version} but the tag is ${tag}`,
    );
  }
  assertKit(manifest, kitVersion);
  return {
    manifest,
    files,
    leftOut: snapshot.entries.length - files.length,
    contributions: contributionsOf(manifest, files),
  };
}

export function pluginRecord(
  verified,
  { repo, ref, commit, tree, inOrg, released },
) {
  const { manifest, files, contributions } = verified;
  const root = pluginRoot(manifest.name);
  return {
    name: manifest.name,
    repo,
    ref,
    commit,
    tree,
    inOrg,
    ...(released === undefined ? {} : { released }),
    license: manifest.license ?? null,
    version: manifest.version,
    contributions,
    files: files.map((file) => `${root}/${file.path}`),
    hashes: Object.fromEntries(
      files.map((file) => [`${root}/${file.path}`, sha256(file.content)]),
    ),
  };
}

const quoted = (parts) => parts.map(shown).join(" ");

function condition({ when, os }) {
  const notes = [];
  if (when !== undefined) {
    notes.push(`when ${when.config} is ${quoted([when.is])}`);
  }
  if (os !== undefined) notes.push(`on ${os.join(", ")}`);
  return notes.length === 0 ? "" : ` [${notes.join("; ")}]`;
}

const EVERY_TIME = "(before install and on every mca doctor)";

const REQUIREMENT_TEXT = {
  tool: (item) =>
    `${item.name} ${item.min} or newer, checked by running: ${quoted([item.name, item.versionArg])} ${EVERY_TIME}`,
  auth: (item) =>
    `${quote(item.name)}, checked by running: ${quoted(item.check)} ${EVERY_TIME}`,
  mcp: (item) => `you sign in to connector ${item.connector} after the install`,
  config: (item) =>
    `asks you for ${item.key} (${valueRules(item).join(", ")}): ${quote(item.prompt)}`,
};

function valueRules(item) {
  const { type, choices, secure, max, generate } = item;
  return [
    type === "choice" ? `one of ${choices.join(", ")}` : `type ${type}`,
    ...(secure ? ["https only"] : []),
    ...(max === undefined ? [] : [`at most ${max} characters`]),
    ...(item.default === undefined ? [] : [`usually ${quote(item.default)}`]),
    ...(generate ? ["a random one unless you change it"] : []),
  ];
}

function environmentText(env) {
  if (env === undefined) return "";
  const pairs = Object.keys(env)
    .sort(byName)
    .map((name) => `${name}=${env[name]}`);
  return ` with ${pairs.join(", ")}`;
}

function denyText({ name, deny, ...item }) {
  if (deny === undefined) return [];
  const tools = [...deny].sort(byName).join(", ");
  return [
    `connector ${name}: your agent app is told to refuse these tools: ${tools}${condition(item)}`,
  ];
}

function connectorText(item) {
  const does =
    item.type === "http"
      ? `connects to ${shown(asciiHosts(item.url))}`
      : `runs: ${quoted([item.command, ...(item.args ?? [])])}`;
  return `connector ${item.name} ${asciiHosts(does)}${environmentText(item.env)}${condition(item)}`;
}

function roleUseItems({ roleUses = {}, connectors }) {
  return Object.keys(roleUses)
    .sort(byName)
    .flatMap((role) => {
      const { helpers, connectors: used = {} } = roleUses[role];
      const starts = helpers?.map((helper) => HELPER_TEXT[helper]).join(", ");
      const uses = Object.keys(used)
        .sort(byName)
        .map((name) => {
          const tools = [...used[name]].sort(byName).join(", ");
          const owner = connectors.find((item) => item.name === name) ?? {};
          const line =
            role === GRANTED_CORE_ROLE
              ? explorerGrantText(name, tools)
              : `role ${role} may use connector ${name}: ${tools}`;
          return `${line}${condition(owner)}`;
        });
      return starts ? [`role ${role} may start: ${starts}`, ...uses] : uses;
    });
}

function powerText(name, powers) {
  if (powers === undefined) {
    return `role ${name} may: not known, its file changed here`;
  }
  const can = powers.tools.map((tool) => POWERS[tool] ?? tool).join(", ");
  const loads = powers.alwaysOn ? "gets" : "does not get";
  return `role ${name} may: ${can}; ${ACCESS_CLAIMS[powers.access]}; ${loads} the workspace instructions`;
}

function roleItems({ roles, rolePowers = {} }) {
  return roles.flatMap((path) => {
    const name = path.split("/").at(-1).slice(0, -".md".length);
    return [`role ${path}`, powerText(name, rolePowers[name])];
  });
}

function addedItems(contributions) {
  const { connectors, hooks, commands, provides, skills } = contributions;
  return [
    ...roleItems(contributions),
    ...MARKDOWN_GROUPS.flatMap(([key, label]) =>
      contributions[key].map((path) => `${label} ${path}`),
    ),
    ...skills.map((path) => `skill ${path}`),
    ...connectors.flatMap((item) => [connectorText(item), ...denyText(item)]),
    ...roleUseItems(contributions),
    ...hooks.map(
      (hook) =>
        `hook ${hook.id} (${hook.harness} ${hook.event}, ${hook.matcher || "all tools"}) runs ${hook.script}`,
    ),
    ...Object.entries(commands).map(
      ([name, script]) => `command ${name} runs ${script}`,
    ),
    ...(contributions.afterInstall === undefined
      ? []
      : [
          `command ${contributions.afterInstall} starts by itself when you install it in your own terminal`,
        ]),
    ...Object.entries(provides).map(
      ([kind, value]) =>
        `${kind} provider (${value.jobs.join(", ")}) runs ${value.script}`,
    ),
  ];
}

function helpItems(requirement, help) {
  return Object.entries(help ?? {}).map(([where, entry]) => {
    const steps = [
      ...(entry.command ? [`run: ${quote(entry.command)}`] : []),
      ...(entry.link ? [`see: ${shown(entry.link)}`] : []),
    ].join("; ");
    const what = requirement.name ?? requirement.connector ?? requirement.key;
    return `its help for ${shown(what)} on ${where} says to ${asciiHosts(steps)}`;
  });
}

function requiredItems({ requires, help = [] }) {
  return requires.flatMap((item, at) => [
    `${REQUIREMENT_TEXT[item.kind](item)}${condition(item)}`,
    ...helpItems(item, help[at]),
  ]);
}

function section(title, items) {
  if (items.length === 0) return [`  ${title}: nothing`];
  return [`  ${title}:`, ...items.map((item) => `    ${item}`)];
}

export const commonLicense = (license) => COMMON_LICENSES.has(license);

function licenseText(license) {
  if (license === null) return "NO LICENSE DECLARED";
  return COMMON_LICENSES.has(license) ? license : `${shown(license)} (unusual)`;
}

function shortRevision(record) {
  const commit = record.commit.slice(0, 8);
  return record.ref === record.commit
    ? `commit ${commit}`
    : `${record.ref} (commit ${commit})`;
}

export function inOrganization(record) {
  return (
    record.inOrg && (record.ref !== record.commit || record.released === true)
  );
}

export function installQuestion(verb, record, org) {
  return inOrganization(record)
    ? `${verb} ${record.name}?`
    : `${verb} ${record.name} from OUTSIDE the ${org} organization?`;
}

function trustText(record, org) {
  if (inOrganization(record)) return `from the ${org} organization`;
  if (record.released === false) {
    return `OUTSIDE the ${org} organization: this commit is on no release of the repository; it may come from anyone`;
  }
  return `OUTSIDE the ${org} organization, or not confirmed to be in it`;
}

function runsOwnCode({ contributions, files }) {
  const { hooks, commands, provides, connectors, skills } = contributions;
  return (
    hooks.length > 0 ||
    Object.keys(commands).length > 0 ||
    Object.keys(provides).length > 0 ||
    connectors.some((item) => item.type !== "http") ||
    files.some(
      (file) =>
        !PROSE_FILE.test(file) &&
        skills.some((skill) => file.includes(`/${skill}/`)),
    )
  );
}

function codeLines(record) {
  return runsOwnCode(record)
    ? ["  Runs its own code on your computer, as you, without a sandbox"]
    : [];
}

export function consentLines(record, { description, leftOut, org, width }) {
  const { contributions } = record;
  const bytes =
    contributions.rules.length === 0
      ? []
      : [`  Rules loaded in every session: ${contributions.ruleBytes} bytes`];
  const lines = [
    `Plugin ${record.name} ${record.version}`,
    ...(description ? [`  Says about itself: ${quote(description)}`] : []),
    `  Source: ${record.repo}  ${shortRevision(record)}`,
    `  Trust: ${trustText(record, org)}`,
    `  License: ${licenseText(record.license)}`,
    `  Apps: ${contributions.harnesses.join(", ")}`,
    ...(contributions.systems
      ? [`  Runs on: ${contributions.systems.join(", ")}`]
      : []),
    ...codeLines(record),
    ...section("Adds", addedItems(contributions)),
    ...bytes,
    ...section("Says it writes in your repositories", contributions.repoWrites),
    ...section("Needs", requiredItems(contributions)),
    `  Files: ${record.files.length} into ${pluginRoot(record.name)}/${
      leftOut > 0 ? `, ${leftOut} hidden or agent-instruction left out` : ""
    }`,
  ];
  return fitAll(lines, width);
}

function reviewed(record) {
  const { contributions } = record;
  return {
    harnesses: contributions.harnesses,
    added: addedItems(contributions),
    writes: contributions.repoWrites,
    needs: requiredItems(contributions),
    systems: contributions.systems ?? ["every system"],
    code: runsOwnCode(record) ? ["its own code, as you"] : [],
  };
}

function recorded({ contributions }) {
  const rest = { ...contributions };
  delete rest.ruleBytes;
  const { help } = rest;
  const requires = rest.requires?.map((item) => without(item, "labels"));
  const helps = (rest.requires ?? []).map((_item, at) => help?.[at] ?? null);
  return JSON.parse(JSON.stringify({ ...rest, requires, help: helps }));
}

export function sameReview(owned, next) {
  return (
    owned.license === next.license &&
    (runsOwnCode(owned) || !runsOwnCode(next)) &&
    isDeepStrictEqual(recorded(owned), recorded(next))
  );
}

const onNow = (items, test, before, after) =>
  items.filter((item) => !test(item, before) && test(item, after));

export function switchedOnLines(contributions, values, platform) {
  const { chosen, before, after } = values;
  const { connectors, requires, help = [], roleUses = {} } = contributions;
  const added = onNow(connectors, isWanted, chosen, after);
  const wanted = (item, values) =>
    applies(item, effectiveValues(requires, values, platform), platform);
  const needed = onNow(requires, wanted, before, after);
  const runs = needed.some((item) => ["tool", "auth"].includes(item.kind));
  if (added.length === 0 && !runs) return [];
  const names = new Set(added.map((item) => item.name));
  const uses = Object.fromEntries(
    Object.entries(roleUses).map(([role, use]) => [
      role,
      {
        connectors: Object.fromEntries(
          Object.entries(use.connectors ?? {}).filter(([name]) =>
            names.has(name),
          ),
        ),
      },
    ]),
  );
  return [
    ...added.flatMap((item) => [connectorText(item), ...denyText(item)]),
    ...roleUseItems({ connectors, roleUses: uses }),
    ...requiredItems({
      requires: needed,
      help: needed.map((item) => help[requires.indexOf(item)]),
    }),
  ];
}

function listDiff(before, after) {
  return [
    ...after
      .filter((item) => !before.includes(item))
      .map((item) => `+ ${item}`),
    ...before
      .filter((item) => !after.includes(item))
      .map((item) => `- ${item}`),
  ];
}

function fileDiff(owned, next) {
  return [
    ...listDiff(owned.files, next.files),
    ...next.files
      .filter(
        (file) =>
          owned.files.includes(file) &&
          owned.hashes[file] !== next.hashes[file],
      )
      .map((file) => `* ${file}`),
  ];
}

function contentDiff(owned, next) {
  const root = `${pluginRoot(next.name)}/`;
  const all = [...new Set([...owned.files, ...next.files])].sort(byName);
  return all
    .filter((file) => owned.hashes[file] !== next.hashes[file])
    .map((file) => file.slice(root.length));
}

function isInstruction(path, { contributions }) {
  const { roles, rules, pathRules, skills } = contributions;
  return (
    [...roles, ...rules, ...pathRules].includes(path) ||
    skills.some((skill) => path.startsWith(`${skill}/`))
  );
}

function changedSections(owned, next) {
  const changed = contentDiff(owned, next);
  const groups = [
    [
      "Instructions changed",
      changed.filter(
        (path) => isInstruction(path, owned) || isInstruction(path, next),
      ),
    ],
    ["Code changed", changed.filter((path) => !PROSE_FILE.test(path))],
  ];
  return groups.flatMap(([title, items]) => changedSection(title, items));
}

function compareAddress(owned, next) {
  if (!next.repo.startsWith("https://")) return [];
  return [`  Compare: ${next.repo}/compare/${owned.commit}...${next.commit}`];
}

function changedSection(title, items) {
  return items.length === 0 ? [] : section(title, items);
}

function reviewDiff(owned, next) {
  const before = reviewed(owned);
  const after = reviewed(next);
  const license =
    owned.license === next.license
      ? []
      : [
          `  License: CHANGED: ${licenseText(owned.license)} -> ${licenseText(next.license)}`,
        ];
  return [
    ...license,
    ...[
      ["Apps", "harnesses"],
      ["Runs", "code"],
      ["Runs on", "systems"],
      ["What it adds", "added"],
      ["Says it writes in your repositories", "writes"],
      ["Needs", "needs"],
    ].flatMap(([title, key]) =>
      changedSection(title, listDiff(before[key], after[key])),
    ),
  ];
}

function manifestDiff(manifests) {
  const [before, after] = manifests.map(readManifestText);
  if (before === null || after === null) {
    return [
      "  Its manifest cannot be compared: the installed copy was changed or is missing",
    ];
  }
  const keys = changedPaths(before, after).filter((key) => key !== "version");
  const kit =
    before.minKit === after.minKit
      ? []
      : [`  Needs kit: ${shown(before.minKit)} -> ${shown(after.minKit)}`];
  const named =
    keys.length === 0 ? [] : [`  Changed in its manifest: ${keys.join(", ")}`];
  return [...kit, ...named];
}

function unlisted(owned, next) {
  const keys = changedPaths(recorded(owned), recorded(next));
  return [`  What it adds or needs differs in: ${keys.join(", ")}`];
}

function bodyDiff(owned, next, manifests) {
  const bytes = [owned, next].map((item) => item.contributions.ruleBytes);
  const review = reviewDiff(owned, next);
  const files = fileDiff(owned, next);
  const named = manifestDiff(manifests);
  const content = [
    ...named,
    ...(bytes[0] === bytes[1]
      ? []
      : [`  Rules loaded in every session: ${bytes.join(" -> ")} bytes`]),
    ...changedSections(owned, next),
    ...changedSection("Files", files),
  ];
  if (!sameReview(owned, next)) {
    return [
      ...review,
      ...(review.length > 0 ? [] : unlisted(owned, next)),
      ...content,
    ];
  }
  const manifest = `* ${pluginRoot(next.name)}/${MANIFEST_FILE}`;
  const quiet =
    named.length === 0 &&
    bytes[0] === bytes[1] &&
    files.every((line) => line === manifest);
  return quiet
    ? ["  Nothing changes but the version"]
    : ["  No change to what it adds or needs", ...content];
}

export function updateLines(
  owned,
  next,
  { org, width, manifests = [null, null] },
) {
  const lines = [
    `Plugin ${next.name} ${owned.version} -> ${next.version}`,
    ...(owned.repo === next.repo
      ? []
      : [`  Source MOVED: ${owned.repo} -> ${next.repo}`]),
    `  From: ${shortRevision(owned)}`,
    `  To: ${shortRevision(next)}`,
    `  Trust: ${trustText(next, org)}`,
    ...codeLines(next),
    ...bodyDiff(owned, next, manifests),
  ];
  return [...fitAll(lines, width), ...compareAddress(owned, next)];
}

export function changedFiles(workspace, record) {
  const root = pluginRoot(record.name);
  const top = lstatSync(join(workspace, root), { throwIfNoEntry: false });
  if (top === undefined || !top.isDirectory()) return [...record.files];
  const present = new Map(
    listTree(join(workspace, root)).map((file) => [
      `${root}/${file.rel}`,
      file,
    ]),
  );
  const changed = record.files.filter((path) => {
    const file = present.get(path);
    return (
      file === undefined ||
      file.link !== undefined ||
      sha256(readFileSync(file.abs)) !== record.hashes[path]
    );
  });
  const added = [...present.keys()].filter((path) => !(path in record.hashes));
  return [...changed, ...added];
}

function exists(session, rel) {
  return (
    lstatSync(join(session.ws, rel), { throwIfNoEntry: false }) !== undefined
  );
}

function rename(session, from, to) {
  renameRetry(
    session.locked.check(from, { leaf: "self" }),
    session.locked.check(to, { leaf: "self" }),
  );
}

function removeEmptyFolders(session, rel) {
  const abs = join(session.ws, rel);
  if (!lstatSync(abs).isDirectory()) return;
  for (const name of readdirSync(abs)) {
    removeEmptyFolders(session, `${rel}/${name}`);
  }
  if (readdirSync(abs).length === 0) session.locked.remove(rel);
}

function discard(session, parked, owned, { moveAside }) {
  const root = `${pluginRoot(owned.name)}/`;
  for (const file of listTree(join(session.ws, parked))) {
    const recorded = owned.hashes[`${root}${file.rel}`];
    const same =
      file.link === undefined && sha256(readFileSync(file.abs)) === recorded;
    if (same) session.locked.remove(`${parked}/${file.rel}`);
  }
  removeEmptyFolders(session, parked);
  if (exists(session, parked)) {
    moveAside(session, parked, pluginRoot(owned.name));
  }
}

function writeStaged(session, staging, files) {
  for (const file of files) {
    session.locked.writeFile(`${staging}/${file.path}`, file.content, {
      mode: 0o644,
      flag: "wx",
    });
  }
}

function restore(session, { name, dest, staging, parked, owned }, done) {
  if (done.placed) rename(session, dest, staging);
  if (done.moved) rename(session, parked, dest);
  if (owned) session.manifest.pluginUpsert(owned);
  else session.manifest.pluginRemove(name);
}

function activateOrRepair(session, deps) {
  try {
    deps.activate?.(session);
    return null;
  } catch (error) {
    return error;
  }
}

function recordedPaths(session) {
  return new Set(session.manifest.list().map((entry) => entry.path));
}

function repair(session, deps, recorded) {
  activateOrRepair(session, deps);
  for (const { path } of session.manifest.list()) {
    if (!recorded.has(path) && !exists(session, path)) {
      session.manifest.remove(path);
    }
  }
  deps.writeLock(session);
}

function swap(session, name, { files, record }, deps) {
  const dest = pluginRoot(name);
  const owned = session.manifest.pluginGet(name);
  if (exists(session, dest)) {
    const plain = lstatSync(join(session.ws, dest)).isDirectory();
    if (!owned || !plain) {
      throw new PluginError(
        "PLUGIN_TAKEN",
        `${dest} exists and the kit did not install it; move it aside first`,
      );
    }
  }
  const tag = `${name}-${process.pid}-${Date.now()}`;
  const staging = `${PLUGINS_REL}/.staging-${tag}`;
  const parked = `${PLUGINS_REL}/.previous-${tag}`;
  const paths = { name, dest, staging, parked, owned };
  const done = { moved: false, placed: false, locked: false };
  const recorded = recordedPaths(session);
  try {
    if (files !== null) writeStaged(session, staging, files);
    if (exists(session, dest)) {
      rename(session, dest, parked);
      done.moved = true;
    }
    if (files !== null) {
      rename(session, staging, dest);
      done.placed = true;
      session.manifest.pluginUpsert(record);
    } else {
      session.manifest.pluginRemove(name);
    }
    deps.writeLock(session);
    done.locked = true;
    deps.activate?.(session);
  } catch (error) {
    restore(session, paths, done);
    if (done.locked) {
      deps.writeLock(session);
      repair(session, deps, recorded);
    }
    throw error;
  } finally {
    if (exists(session, staging)) session.locked.remove(staging);
    deps.pruneEmpty(session, `${PLUGINS_REL}/x`);
  }
  if (done.moved) discard(session, parked, owned, deps);
  deps.pruneEmpty(session, `${PLUGINS_REL}/x`);
}

export function storePlugin(session, { record, files }, deps) {
  const owned = session.manifest.pluginGet(record.name);
  swap(session, record.name, { files, record }, deps);
  session.report.change(
    owned ? "update" : "install",
    pluginRoot(record.name),
    `${record.repo}@${record.commit.slice(0, 8)}`,
  );
}

export function reconfigurePlugin(session, record, deps) {
  const owned = session.manifest.pluginGet(record.name);
  const recorded = recordedPaths(session);
  session.manifest.pluginUpsert(record);
  try {
    deps.writeLock(session);
    deps.activate?.(session);
  } catch (error) {
    session.manifest.pluginUpsert(owned);
    deps.writeLock(session);
    repair(session, deps, recorded);
    throw error;
  }
  session.report.change("update", pluginRoot(record.name), "settings");
}

export function removePlugin(session, name, deps) {
  if (!session.manifest.pluginGet(name)) {
    throw new PluginError(
      "PLUGIN_NOT_INSTALLED",
      `${cleanText(name, 60)} is not an installed plugin`,
    );
  }
  swap(session, name, { files: null }, deps);
  session.report.change("remove", pluginRoot(name));
}
