import { existsSync, lstatSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { ENGINE_KIT } from "../../workspace-trust.mjs";
import { FAKED_TERMINAL_ASK, fakesOwnerTerminal } from "../faked-terminal.mjs";
import { matchesAny } from "../glob.mjs";
import {
  CONNECTOR_FILES,
  ENGINE_FILES,
  KIT_RECORDS,
  LAUNCHER_MARK,
  launcherPlaces,
} from "../kit-names.mjs";
import {
  PLUGIN_COMMAND_ASK,
  changesPluginsByCommand,
} from "../plugin-commands.mjs";
import { createShellChecker } from "../guard-shell.mjs";
import { readRegularFile } from "../regular-file.mjs";
import {
  NeedsConfirm,
  canonicalPath,
  createRealResolver,
  foldCase,
  isInside,
  oversizedPaths,
  relativePosix,
} from "../paths.mjs";
import { patternList } from "../shell-patterns.mjs";
import { findSecret } from "../secrets.mjs";
import { GATED_SKILLS, consentRel } from "../../state/program-consent.mjs";

function gatedFolder(skill) {
  return `.agents/skills/${skill}`;
}

const GATED_COPIES = GATED_SKILLS.map((skill) => `.claude/skills/${skill}`);
const GATED_FOLDERS = [...GATED_SKILLS.map(gatedFolder), ...GATED_COPIES];

export const BUILT_IN_READ_ONLY = [
  ".agents/core/**",
  ".agents/skills/mca-*/**",
  ".agents/skills/agency-*/**",
  ".claude/skills/mca-*/**",
  ".claude/skills/agency-*/**",
  ".claude/.mca-copying",
  ".claude/.mca-copying/**",
  ...KIT_RECORDS,
  ...GATED_SKILLS.map(consentRel),
  ...GATED_SKILLS.map(gatedFolder),
  ...GATED_FOLDERS.map((folder) => `${folder}/**`),
  ".agents/.backup/**",
  ".agents/.removed/**",
  ".agents/plugins/**",
  ...CONNECTOR_FILES,
  ".claude/settings.json",
  ".claude/settings.local.json",
];

const KIT_MANAGED = new Set([
  ...CONNECTOR_FILES,
  ".claude/settings.json",
  ".claude/settings.local.json",
  ".agents/kit.json",
  ".agents/hooks.json",
  ...GATED_SKILLS.map(consentRel),
]);
const KIT_FOLDERS = new Set([
  ".agents",
  ".agents/core",
  ".agents/state",
  ".agents/skills",
  ".agents/.backup",
  ".agents/.removed",
  ".agents/plugins",
  ".claude",
]);
const MCA_SKILL = /^\.(?:agents|claude)\/skills\/(?:mca|agency)-[^/]*$/;
const KIT_FOLDER_GLOBS = [
  ...KIT_FOLDERS,
  ".agents/skills/mca-*",
  ".agents/skills/agency-*",
  ".claude/skills/mca-*",
  ".claude/skills/agency-*",
];
const SKILL_PARENTS = new Set([".agents/skills", ".claude/skills"]);
const OWN_LIST_MS = 200;
const KIT_MESSAGE =
  "The kit manages this file. Change connectors with `mca connectors on|off`, or edit it yourself outside the agent session. Other settings: `mca settings` in your own terminal. Only the owner can allow or refuse a skill's helper scripts: ask them to run `node .agents/core/bin/mca.mjs consent <skill> allow` (or `refuse`) in their own terminal.";
const GATED_MESSAGE =
  "This skill's scripts and hook are installed only after the owner allows them: ask them to run `node .agents/core/bin/mca.mjs consent <skill> allow` (or `refuse`) in their own terminal, then `mca update`. To remove the skill, run `mca skills remove <skill>`.";
const ENGINE_MESSAGE =
  "Change the overlay or run an upgrade instead of editing the engine copy.";
const LAUNCHER_MESSAGE =
  "the launcher every `mca` command goes through, which is read-only. Change it with `mca path on|off` in your own terminal.";

function inGatedSkill(rel) {
  return GATED_FOLDERS.some(
    (folder) => rel === folder || rel.startsWith(`${folder}/`),
  );
}

function inPlugin(rel) {
  return rel === ".agents/plugins" || rel.startsWith(".agents/plugins/");
}

function installerCli(engineDirs) {
  const found = engineDirs
    .map((dir) => join(dir, "current", "bin", "mca.mjs"))
    .find((cli) => existsSync(cli));
  return `node "${found ?? "<engine>/current/bin/mca.mjs"}"`;
}

function pluginMessage(engineDirs) {
  const cli = installerCli(engineDirs);
  return `The kit installed this plugin. Ask the owner to run \`${cli} plugin update <name>\` or \`${cli} plugin remove <name>\` instead of editing it.`;
}

function readOnlyMessage(rels, engineDirs) {
  if (rels.some((rel) => KIT_MANAGED.has(rel))) return KIT_MESSAGE;
  if (rels.some(inGatedSkill)) return GATED_MESSAGE;
  if (rels.some(inPlugin)) return pluginMessage(engineDirs);
  return ENGINE_MESSAGE;
}

function isDirectory(path) {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function holdsEngineMarker(dir) {
  try {
    return (
      JSON.parse(readRegularFile(join(dir, "engine.json"), 65536) ?? "").kit ===
      ENGINE_KIT
    );
  } catch {
    return false;
  }
}

function engineShaped(dir) {
  return isDirectory(join(dir, "versions")) || holdsEngineMarker(dir);
}

function kitTerritory(rels, name) {
  return rels.some((rel) => rel === name || rel === `.agents/${name}`);
}

function engineFileReason(abs, rels) {
  const name = foldCase(basename(abs));
  if (!ENGINE_FILES.includes(name)) return false;
  return kitTerritory(rels, name) || engineShaped(dirname(abs));
}

function contextRoots(ctx, realNearest) {
  return [ctx.workspace, ctx.lapsed?.root]
    .filter(Boolean)
    .map((root) => [root, realNearest(root)]);
}

function relativeToRoots(roots, abs, real) {
  return roots
    .flatMap(([root, realRoot]) => [
      relativePosix(root, abs),
      relativePosix(realRoot, real),
    ])
    .filter((rel) => rel !== null);
}

function shownFolder(workspace, abs) {
  const rel = relativePosix(workspace, abs);
  if (rel === "") return "the workspace folder";
  return rel ?? abs;
}

function linkedOrMissing(path) {
  return lstatSync(path, { throwIfNoEntry: false })?.isDirectory() !== true;
}

function kitFolderChecker(ctx) {
  const realNearest = createRealResolver();
  const roots = contextRoots(ctx, realNearest);
  return (target, { ancestors = true, contents = false, over } = {}) => {
    const abs = canonicalPath(target);
    const real = realNearest(abs);
    const rels = relativeToRoots(roots, abs, real).map(foldCase);
    if (contents === "skill" && !rels.some((rel) => MCA_SKILL.test(rel))) {
      return null;
    }
    const parent = rels.some((rel) => SKILL_PARENTS.has(rel));
    const filled = parent && Boolean(contents);
    if (contents === "only" && !filled) return null;
    const replaced =
      parent &&
      over !== undefined &&
      (over === "always" || linkedOrMissing(abs));
    const exact =
      filled ||
      replaced ||
      (over === undefined &&
        rels.some((rel) => KIT_FOLDERS.has(rel) || MCA_SKILL.test(rel)));
    const above =
      ancestors &&
      roots.some(
        ([root, realRoot]) => isInside(root, abs) || isInside(realRoot, real),
      );
    if (!exact && (over !== undefined || !above)) return null;
    return `Guard: ${shownFolder(ctx.workspace, abs)} is a kit folder or holds one. Removing, moving or renaming it switches the guard off until the next \`mca init\`.`;
  };
}

function listedGlobs(ctx) {
  const extra = Array.isArray(ctx.config.readOnlyPaths)
    ? ctx.config.readOnlyPaths.filter((glob) => typeof glob === "string")
    : [];
  return [...new Set([...BUILT_IN_READ_ONLY, ...extra])];
}

function listedUnder(roots, globs) {
  return roots.flat().flatMap((root) => globs.map((glob) => ({ root, glob })));
}

function kitLauncherThere({ folder, name, marked }) {
  const path = join(folder, name);
  if (!marked) return existsSync(path);
  if (!existsSync(path)) return false;
  try {
    return readRegularFile(path, 65536)?.includes(LAUNCHER_MARK) !== false;
  } catch {
    return true;
  }
}

function launcherPaths(ctx, realNearest, places = launcherPlaces(ctx)) {
  return places.flatMap(({ folder, name }) =>
    [...new Set([folder, realNearest(folder)])].map((root) => ({
      root,
      glob: name,
      reason: LAUNCHER_MESSAGE,
    })),
  );
}

function patternLists(ctx, roots, realNearest) {
  const engineFiles = ENGINE_FILES.map((name) => `.agents/${name}`);
  const core = [...BUILT_IN_READ_ONLY, ...engineFiles];
  const known = new Set(core);
  const own = listedGlobs(ctx).filter((glob) => !known.has(glob));
  return {
    core: patternList([
      ...listedUnder(roots, core),
      ...ctx.engineDirs.map((dir) => ({ root: realNearest(dir), below: true })),
    ]),
    launchers: patternList(
      launcherPaths(
        ctx,
        realNearest,
        launcherPlaces(ctx).filter(kitLauncherThere),
      ),
    ),
    own: patternList(listedUnder(roots, own), { limitMs: OWN_LIST_MS }),
    folders: patternList(listedUnder(roots, KIT_FOLDER_GLOBS)),
  };
}

function patternChecker(ctx) {
  const realNearest = createRealResolver();
  const roots = contextRoots(ctx, realNearest);
  let built = null;
  const lists = () => (built ??= patternLists(ctx, roots, realNearest));
  const either = (list, abs, options) => {
    const real = realNearest(abs);
    const found = list(abs, options);
    return found?.sure || real === abs ? found : (list(real, options) ?? found);
  };
  const listedFile = (abs, options) => {
    const core = either(lists().core, abs, options);
    if (core?.sure) return core;
    const launcher = options.keeps
      ? null
      : either(lists().launchers, abs, options);
    if (launcher?.sure) return launcher;
    const own = either(lists().own, abs, options);
    return own?.sure ? own : (core ?? launcher ?? own);
  };
  return {
    file(abs, options) {
      const found = listedFile(abs, options);
      if (found === null) return null;
      if (found.entry === null) {
        return {
          action: "ask",
          message:
            "Guard: a path with wildcards, or the protected list, is too long to check safely. Confirm it by hand.",
        };
      }
      const { glob, reason: own } = found.entry;
      const shared =
        glob === undefined
          ? "the shared engine directory, which is read-only. Change the overlay or run an upgrade instead."
          : `${glob}, which is read-only. ${readOnlyMessage([glob], ctx.engineDirs)}`;
      const reason = own ?? shared;
      return {
        action: found.sure ? "block" : "ask",
        name: glob ?? "",
        launcher: own === LAUNCHER_MESSAGE,
        message: `Guard: the wildcard in ${shownFolder(ctx.workspace, abs)} can match ${reason}`,
      };
    },
    folder(abs, options) {
      const found = either(lists().folders, abs, options);
      return !found?.entry
        ? null
        : {
            action: found.sure ? "block" : "ask",
            message: `Guard: the wildcard in ${shownFolder(ctx.workspace, abs)} can match the kit folder ${found.entry.glob}.`,
          };
    },
  };
}

function readOnlyChecker(ctx) {
  const globs = [...listedGlobs(ctx), ...GATED_COPIES].map(foldCase);
  const realNearest = createRealResolver();
  const roots = contextRoots(ctx, realNearest);
  const engines = ctx.engineDirs.map(realNearest);
  const launchers = new Set(
    launcherPaths(ctx, realNearest).map(({ root, glob }) =>
      foldCase(join(root, glob)),
    ),
  );
  return (target, { keeps = false } = {}) => {
    const abs = canonicalPath(target);
    const real = realNearest(abs);
    const found = relativeToRoots(roots, abs, real);
    const shown = found[0];
    const rels = found.map(foldCase);
    const listed = rels.some((rel) => matchesAny(globs, rel));
    if (listed || engineFileReason(real, rels)) {
      return `Guard: ${shown} is read-only. ${readOnlyMessage(rels, ctx.engineDirs)}`;
    }
    if (!keeps && [abs, real].some((path) => launchers.has(foldCase(path)))) {
      return `Guard: ${abs} is ${LAUNCHER_MESSAGE}`;
    }
    if (engines.some((dir) => isInside(real, dir))) {
      return "Guard: the shared engine directory is read-only. Change the overlay or run an upgrade instead.";
    }
    return null;
  };
}

function block(message) {
  return { action: "block", message };
}

function secretVerdict(event) {
  const targets = event.paths.length === 0 ? [""] : event.paths;
  for (const path of targets) {
    const secret = findSecret(event.content, path);
    if (secret) {
      return block(
        `Guard: the content written${path === "" ? "" : ` to ${path}`} contains a secret (${secret}). Use an environment variable and an example file instead.`,
      );
    }
  }
  return null;
}

function markerVerdict(event) {
  const planting = event.paths.some(
    (path) => foldCase(basename(canonicalPath(path))) === "engine.json",
  );
  if (!planting || !event.content.includes(ENGINE_KIT)) return null;
  return block(
    "Guard: an engine marker cannot be written from an agent session.",
  );
}

const PATH_BUDGET_MS = 1500;

function tooMany() {
  return {
    action: "ask",
    message:
      "Guard: this call names too many or too long paths to check safely. Confirm it by hand or split it up.",
  };
}

export const guard = {
  key: "guard",
  events: ["pre-tool"],
  run(event, ctx) {
    const readOnlyReason = readOnlyChecker(ctx);
    if (event.tool === "shell") {
      if (event.command === "") return null;
      const check = createShellChecker(
        ctx,
        readOnlyReason,
        kitFolderChecker(ctx),
        { patterns: patternChecker(ctx) },
      );
      const verdict = check(
        event.command,
        resolve(event.cwd || ctx.workspace),
        event.shellDialect,
      );
      if (verdict !== null) return verdict;
      if (fakesOwnerTerminal(event.command)) {
        return { action: "ask", message: FAKED_TERMINAL_ASK };
      }
      return changesPluginsByCommand(event.command)
        ? { action: "ask", message: PLUGIN_COMMAND_ASK }
        : null;
    }
    if (event.tool !== "write" && event.tool !== "edit") return null;
    if (oversizedPaths(event.paths)) return tooMany();
    const deadline = Date.now() + PATH_BUDGET_MS;
    for (const path of event.paths) {
      if (Date.now() > deadline) return tooMany();
      try {
        const reason = readOnlyReason(path);
        if (reason) return block(reason);
      } catch (error) {
        if (!(error instanceof NeedsConfirm)) throw error;
        return { action: "ask", message: error.message };
      }
    }
    return markerVerdict(event) ?? secretVerdict(event);
  },
};
