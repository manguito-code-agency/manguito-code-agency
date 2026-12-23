import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { InstallerError, requirePlain } from "./confine.mjs";
import { INPUT_KIT, OVERLAY_DIRS } from "./lock-guard.mjs";
import { sha256 } from "../../payload/core/lib/digest.mjs";
import {
  isShippedConnector,
  readConnectors,
} from "../../payload/core/lib/compiler/settings/connectors.mjs";
import {
  SafePathError,
  resolveInWorkspace,
} from "../../payload/core/lib/safe-path.mjs";
import { claudeSettingsRel } from "../../payload/core/lib/compiler/settings/claude.mjs";
import { parseJsonObject } from "../../payload/core/lib/json-object.mjs";
import { readRegularFile } from "../../payload/core/lib/hooks/regular-file.mjs";
import { statusLineCommand } from "./statusline.mjs";

export const TAG_LABELS = {
  command: "runs a command",
  gate: "weakens a gate",
  source: "changes a source or instructions",
  setting: "setting",
};

const GATE_PATHS = [
  /^gates(\.|$)/,
  /^harnesses(\.[^.]+)?$/,
  /^harnesses\.[^.]+\.enabled$/,
  /^tools(\.|$)/,
];

const GIT_TOGGLES = [
  "branchPerTask",
  "commitOnlyWhenAsked",
  "manualTestGate",
  "conventionalCommits",
  "noAiAttribution",
].map((name) => `rules.git.${name}`);

const GIT_GATE_PATHS = [
  /^rules(\.git)?$/,
  /^rules\.git\.directBranchRepos$/,
  /^rules\.git\.askPhrases(\.|$)/,
  /^rules\.git\.commitRules(\.|$)/,
];

const ENABLE_FLAGS = [/^gates\.[^.]+\.enabled$/, /^harnesses\.[^.]+\.enabled$/];

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function resolveInput(workspace, rel) {
  try {
    return resolveInWorkspace(workspace, rel, { leaf: "self" });
  } catch (error) {
    if (!(error instanceof SafePathError)) throw error;
    throw new InstallerError(error.code, error.message);
  }
}

function digestOf(abs) {
  const stat = lstatSync(abs, { throwIfNoEntry: false });
  if (stat === undefined) return null;
  return stat.isFile() ? sha256(readFileSync(abs)) : null;
}

function overlayRels(workspace, dir) {
  requirePlain(workspace, dir, { kind: "folder" });
  const abs = resolveInput(workspace, dir);
  let names;
  try {
    names = readdirSync(abs);
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return [];
    throw error;
  }
  return names
    .filter((name) => name.endsWith(".md"))
    .sort()
    .map((name) => `${dir}/${name}`);
}

export function hashInput(workspace, rel) {
  requirePlain(workspace, rel);
  return digestOf(resolveInput(workspace, rel));
}

export function readFolderInputs(workspace) {
  const rels = [
    INPUT_KIT,
    ...OVERLAY_DIRS.flatMap((dir) => overlayRels(workspace, dir)),
  ];
  const inputs = {};
  for (const rel of rels) {
    const digest = hashInput(workspace, rel);
    if (digest !== null) inputs[rel] = digest;
  }
  return inputs;
}

export function isSealed(workspace, sealed, rel = INPUT_KIT) {
  const digest = hashInput(workspace, rel);
  return digest !== null && sealed[rel] === digest;
}

function show(value) {
  return JSON.stringify(value);
}

function quoteWord(word) {
  return /^[\w@%+=:,./-]+$/.test(word) ? word : JSON.stringify(word);
}

function connectorItems(list, defaults) {
  const names = new Set(readConnectors(defaults).map((item) => item.name));
  const defaultFor = (name) =>
    readConnectors(defaults).find((item) => item.name === name);
  return list.flatMap((raw) => {
    let item;
    try {
      item = readConnectors({ connectors: [raw] })[0];
    } catch {
      return [
        {
          tag: "setting",
          text: `connectors has a malformed entry: ${show(raw)}`,
        },
      ];
    }
    if (!isShippedConnector(item)) {
      const line = [item.command, ...item.args].map(quoteWord).join(" ");
      const notes = [
        ...(names.has(item.name)
          ? ["reuses a shipped name; never approved"]
          : []),
        ...(item.enabled ? [] : ["off until you switch it on"]),
      ];
      const suffix = notes.length === 0 ? "" : `  (${notes.join("; ")})`;
      return [
        { tag: "command", text: `connector ${item.name}: ${line}${suffix}` },
      ];
    }
    if (item.enabled === defaultFor(item.name).enabled) return [];
    return [
      {
        tag: "setting",
        text: `connector ${item.name} ${item.enabled ? "on" : "off"}`,
      },
    ];
  });
}

function skillItems(list, catalog) {
  return list.flatMap((raw) => {
    const known = catalog.find((entry) => entry.name === raw?.name);
    const sameSource =
      known !== undefined && known.repo === raw.repo && known.path === raw.path;
    if (sameSource && known.commit === raw.commit) return [];
    const text = `skill ${raw?.name}: ${raw?.repo}  ${raw?.path}`;
    const note = sameSource
      ? "  (pins another commit than the catalog)"
      : "  (reuses a catalog name; ignored unless trusted)";
    const shadow = known === undefined ? "" : note;
    return [{ tag: "source", text: `${text}${shadow}` }];
  });
}

function tagLeaf(path, value) {
  if (path === "permissions.defaults") {
    return value === "on" ? "gate" : "setting";
  }
  if (/^plugins(\.|$)/.test(path)) {
    return path === "plugins.declined" ? "setting" : "command";
  }
  if (/^tracker(\.|$)/.test(path)) return "command";
  if (GIT_GATE_PATHS.some((pattern) => pattern.test(path))) return "gate";
  if (GIT_TOGGLES.includes(path)) return value === true ? "setting" : "gate";
  if (path === "gates.notify.enabled" && value === true) return "command";
  if (path === "gates.notify.command") {
    return value === "" ? "setting" : "command";
  }
  if (GATE_PATHS.some((pattern) => pattern.test(path))) {
    const enabledFlag = ENABLE_FLAGS.some((pattern) => pattern.test(path));
    return enabledFlag && value === true ? "setting" : "gate";
  }
  return "setting";
}

function kitItems(own, defaults, catalog, rulesHeld) {
  const lists = {
    connectors: (value) => connectorItems(value, defaults),
    "skills.thirdParty.entries": (value) => skillItems(value, catalog),
  };
  const walk = (value, base, path) => {
    const key = path.join(".");
    if (key in lists && Array.isArray(value)) return lists[key](value);
    if (isPlainObject(value)) {
      return Object.entries(value).flatMap(([name, child]) =>
        walk(child, isPlainObject(base) ? base[name] : undefined, [
          ...path,
          name,
        ]),
      );
    }
    if (isDeepStrictEqual(value, base)) return [];
    if (rulesHeld && key === "permissions.defaults" && value === "on")
      return [];
    return [{ tag: tagLeaf(key, value), text: `${key} = ${show(value)}` }];
  };
  return walk(own, defaults, []);
}

const SETTINGS_RELS = [claudeSettingsRel, ".claude/settings.local.json"];
const MAX_SETTINGS_BYTES = 1024 * 1024;

function statusLineItems(workspace) {
  const own = statusLineCommand(workspace);
  return SETTINGS_RELS.flatMap((rel) => {
    const text = readRegularFile(
      join(workspace, ...rel.split("/")),
      MAX_SETTINGS_BYTES,
    );
    const parsed = parseJsonObject(text ?? "");
    const line = parsed.ok ? (parsed.value.statusLine ?? null) : null;
    if (line === null || isDeepStrictEqual(line.command, own)) return [];
    const runs = show(line.command ?? line);
    return [{ input: rel, tag: "command", text: `${rel} statusLine: ${runs}` }];
  });
}

export function unsealedInputs(workspace, sealed) {
  const inputs = readFolderInputs(workspace);
  return {
    inputs,
    unsealed: Object.keys(inputs).filter((rel) => sealed[rel] !== inputs[rel]),
  };
}

export function reviewFolder({
  workspace,
  own,
  defaults,
  catalog,
  sealed,
  rulesHeld = false,
}) {
  const { inputs, unsealed } = unsealedInputs(workspace, sealed);
  const open = (rel) => unsealed.includes(rel);
  const items = [];
  if (open(INPUT_KIT) && own !== null) {
    items.push(
      ...kitItems(own, defaults, catalog, rulesHeld).map((item) => ({
        ...item,
        input: INPUT_KIT,
      })),
    );
  }
  for (const rel of Object.keys(inputs).filter((name) => name !== INPUT_KIT)) {
    if (open(rel)) {
      items.push({ input: rel, tag: "source", text: `overlay file ${rel}` });
    }
  }
  if (sealed[INPUT_KIT] === undefined) {
    items.push(...statusLineItems(workspace));
  }
  return {
    inputs,
    items,
    needsTrust: items.some((item) => item.tag !== "setting"),
  };
}

export function formatSurface(surface) {
  if (surface.items.length === 0) return [];
  return [
    "Folder inputs you have not reviewed (settings and files that came with this folder):",
    ...surface.items.map((item) => `  [${TAG_LABELS[item.tag]}] ${item.text}`),
  ];
}
