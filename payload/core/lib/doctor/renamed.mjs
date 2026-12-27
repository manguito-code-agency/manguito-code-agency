import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { parseJsonObject } from "../json-object.mjs";
import { claudeHookMarkers } from "../compiler/hooks/claude.mjs";
import { isMarkedCommand } from "../compiler/hooks/marked.mjs";
import { hasLine, withCurrentMarkers } from "../compiler/managed-block.mjs";
import { claudeSettingsRel } from "../compiler/settings/claude.mjs";
import { stripUnprintable } from "../printable.mjs";
import { readRegularFile } from "../hooks/regular-file.mjs";
import { isPlainFile, plainProblem } from "../safe-path.mjs";
import {
  LEGACY_CLI_FORWARD,
  LEGACY_CLI_REL,
  LEGACY_CLI_TAIL,
  LEGACY_GROUP_PREFIX,
  LEGACY_SKILL_PREFIX,
  LEGACY_SKILL_ROOTS,
} from "../legacy-names.mjs";

const OVERLAY_DIRS = [".agents/overlay/rules", ".agents/overlay/roles"];
const OLD_COMMAND = /\/agency-[a-z0-9]/;
const OLD_MARKERS = ["<!-- agency:begin -->", "<!-- agency:end -->"];
const MAX_TEXT_BYTES = 1024 * 1024;
const RULE_LISTS = ["allow", "ask", "deny"];
const MAX_RULE_CHARS = 120;
const MAX_RULES_NAMED = 3;
const EVENT_NAME = /^[A-Za-z]{1,40}$/;
const REWRITE_RULES = "run mca permissions on or off in your own terminal";

function readText(ws, rel) {
  return isPlainFile(ws, rel)
    ? readRegularFile(join(ws, rel), MAX_TEXT_BYTES)
    : null;
}

function names(dir) {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

function overlayNames(ws, dir) {
  return plainProblem(ws, dir, { kind: "folder" }) === null
    ? names(join(ws, dir))
    : [];
}

function leftoverSkills(ws, recorded) {
  return LEGACY_SKILL_ROOTS.flatMap((root) =>
    names(join(ws, root))
      .filter((name) => name.startsWith(LEGACY_SKILL_PREFIX))
      .map((name) => `${root}/${name}`),
  ).map((path) =>
    recorded.has(path)
      ? `${path} (run mca update)`
      : `${path} (not recorded by the kit and left alone; delete it by hand)`,
  );
}

const asList = (value) => (Array.isArray(value) ? value : []);
const namesOldCli = (value) =>
  typeof value === "string" && value.includes(LEGACY_CLI_TAIL);

function shown(rule) {
  const text = stripUnprintable(rule);
  return text.length > MAX_RULE_CHARS
    ? `${text.slice(0, MAX_RULE_CHARS)}...`
    : text;
}

function capped(found, noun) {
  const more = found.length - MAX_RULES_NAMED;
  if (more <= 0) return found;
  return [
    ...found.slice(0, MAX_RULES_NAMED),
    `${more} more ${noun}(s) naming ${LEGACY_CLI_TAIL}`,
  ];
}

function leftoverRules(settings, { lock, kit }) {
  const items = lock.entries.find(
    (entry) => entry.path === claudeSettingsRel,
  )?.items;
  const answered = ["on", "off"].includes(kit?.permissions?.defaults);
  const fix = answered
    ? `run mca update; if it stays, ${REWRITE_RULES}`
    : REWRITE_RULES;
  const rules = RULE_LISTS.flatMap((list) =>
    asList(settings.permissions?.[list]).flatMap((rule, index) => {
      if (!namesOldCli(rule)) return [];
      return asList(items?.[`permissions.${list}`]).includes(rule)
        ? [`${claudeSettingsRel} kit permission rule ${shown(rule)} (${fix})`]
        : [
            `${claudeSettingsRel} has your own permission rule at permissions.${list}[${index}] (edit or delete it by hand)`,
          ];
    }),
  );
  return capped(rules, "permission rule");
}

function eventName(name) {
  return EVENT_NAME.test(name) ? name : "?";
}

function oldHooks(settings) {
  return Object.entries(settings.hooks ?? {}).flatMap(([event, groups]) =>
    asList(groups).flatMap((group, at) =>
      asList(group?.hooks).flatMap((hook, index) =>
        [hook?.command, ...asList(hook?.args)].some(namesOldCli)
          ? [
              {
                hook,
                where: `hooks.${eventName(event)}[${at}].hooks[${index}]`,
              },
            ]
          : [],
      ),
    ),
  );
}

function leftoverCommands(settings) {
  const hooks = oldHooks(settings);
  const ofKit = ({ hook }) =>
    claudeHookMarkers.some((marker) => isMarkedCommand(hook, marker));
  const own = hooks
    .filter((item) => !ofKit(item))
    .map(
      ({ where }) =>
        `${claudeSettingsRel} has your own hook at ${where} that runs ${LEGACY_CLI_TAIL} (edit it by hand)`,
    );
  const kit = hooks.some(ofKit)
    ? [`${claudeSettingsRel} hook lines (run mca update)`]
    : [];
  return [...kit, ...capped(own, "hook")];
}

function leftoverSettings(ws, context) {
  const text = readText(ws, claudeSettingsRel);
  if (!text?.includes(LEGACY_CLI_TAIL)) return [];
  const parsed = parseJsonObject(text);
  if (!parsed.ok) {
    return [
      `${claudeSettingsRel} names ${LEGACY_CLI_TAIL} and is not plain JSON (edit it by hand)`,
    ];
  }
  const found = [
    ...leftoverCommands(parsed.value),
    ...leftoverRules(parsed.value, context),
  ];
  return found.length > 0
    ? found
    : [`${claudeSettingsRel} names ${LEGACY_CLI_TAIL} (edit it by hand)`];
}

function leftoverGroups(ws) {
  const text = readText(ws, ".agents/hooks.json");
  const parsed = text === null ? null : parseJsonObject(text);
  const groups = parsed?.ok ? Object.keys(parsed.value) : [];
  return groups.some((name) => name.startsWith(LEGACY_GROUP_PREFIX))
    ? [".agents/hooks.json agency-* groups (run mca update)"]
    : [];
}

function leftoverCli(ws) {
  const abs = join(ws, LEGACY_CLI_REL);
  const stat = lstatSync(abs, { throwIfNoEntry: false });
  if (stat === undefined) return [];
  const forward =
    stat.isFile() &&
    readRegularFile(abs, LEGACY_CLI_FORWARD.length) === LEGACY_CLI_FORWARD;
  return forward
    ? []
    : [
        `${LEGACY_CLI_REL} is the old CLI, not the forward (run mca upgrade --force)`,
      ];
}

function leftoverMarkers(ws) {
  return ["AGENTS.md", "CLAUDE.md"].flatMap((file) => {
    const text = readText(ws, file);
    if (text === null || !OLD_MARKERS.some((line) => hasLine(text, line))) {
      return [];
    }
    const fix =
      withCurrentMarkers(text) === text
        ? "fix the marker lines by hand"
        : "run mca update";
    return [`${file} agency: markers (${fix})`];
  });
}

function leftoverOverlays(ws) {
  return OVERLAY_DIRS.flatMap((dir) =>
    overlayNames(ws, dir)
      .filter((name) => name.endsWith(".md"))
      .filter((name) => OLD_COMMAND.test(readText(ws, `${dir}/${name}`) ?? ""))
      .map((name) => `${dir}/${name} names an /agency-* command (edit it)`),
  );
}

export function checkRenamed(add, { ws, lock, kit }) {
  const recorded = new Set(lock.entries.map((entry) => entry.path));
  const found = [
    ...leftoverSkills(ws, recorded),
    ...leftoverSettings(ws, { lock, kit }),
    ...leftoverGroups(ws),
    ...leftoverCli(ws),
    ...leftoverMarkers(ws),
    ...leftoverOverlays(ws),
  ];
  if (found.length === 0) {
    add("renamed", "ok", "no agency-* names left");
  } else {
    add("renamed", "warn", `old agency names left: ${found.join("; ")}`);
  }
}
