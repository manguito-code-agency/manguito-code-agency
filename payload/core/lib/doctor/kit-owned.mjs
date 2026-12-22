import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { foreignSkillPaths, linksElsewhere } from "../compiler/kit-skills.mjs";
import { defaultCoreDir } from "../compiler/kit.mjs";
import { helpersMap, loadRoles } from "../compiler/roles.mjs";
import { isHelpersMap } from "../compiler/sync.mjs";
import { parseJsonObject } from "../json-object.mjs";
import { trustedEngineDirs } from "../workspace-trust.mjs";
import { visible } from "./message.mjs";
import { compiledPlugins } from "./plugin-output.mjs";

const SKILL_ROOTS = [".agents/skills", ".claude/skills"];
const PLAIN_NAME = /^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/;
function shown(name) {
  return PLAIN_NAME.test(name) ? name : JSON.stringify(visible(name));
}

function entriesIn(folder) {
  try {
    return readdirSync(folder);
  } catch {
    return [];
  }
}

function listedSkills(ws) {
  return SKILL_ROOTS.flatMap((root) =>
    entriesIn(join(ws, root))
      .filter((name) => name.toLowerCase().startsWith("mca-"))
      .map((name) => ({ root, name })),
  );
}

function pathOf(root, name) {
  return `${root}/${shown(name)}`;
}

function byPath(found) {
  return found.sort((a, b) => (a.path < b.path ? -1 : 1));
}

function foreignFound(context) {
  const listed = listedSkills(context.workspace);
  const cased = listed
    .filter(({ name }) => name !== name.toLowerCase())
    .map(({ root, name }) => ({ name, path: pathOf(root, name) }));
  const plain = [...new Set(listed.map(({ name }) => name))]
    .filter((name) => name === name.toLowerCase())
    .flatMap((name) =>
      foreignSkillPaths(context, name).map((path) => ({
        name,
        path: `${path.slice(0, -name.length)}${shown(name)}`,
      })),
    );
  return byPath([...plain, ...cased]);
}

function strayLinks(context) {
  return byPath(
    listedSkills(context.workspace)
      .filter(({ root, name }) =>
        linksElsewhere(context, `${root}/${name}`, name),
      )
      .map(({ root, name }) => ({ name, path: pathOf(root, name) })),
  );
}

function engineCores({ homedir, env = process.env }) {
  const dirs = trustedEngineDirs({ env, homedir, coreDir: defaultCoreDir });
  return dirs.map((dir) => join(dir, "current", "payload", "core"));
}

function compiledRoleFiles(ws) {
  const claude = join(ws, ".claude", "agents");
  const antigravity = join(ws, ".agents", "agents");
  return [
    ...entriesIn(claude).map((file) => join(claude, file)),
    ...entriesIn(antigravity).map((dir) => join(antigravity, dir, "agent.md")),
  ];
}

function textOf(path) {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
}

function stillLoaded(ws, names) {
  const texts = compiledRoleFiles(ws).map(textOf);
  return names
    .map((name) => name.toLowerCase())
    .filter((name) => PLAIN_NAME.test(name))
    .some((name) => {
      const mention = new RegExp(`\\b${name}(?![a-z0-9-])`);
      const warned = `The \`${name}\` skill folder`;
      return texts.some((text) => mention.test(text) && !text.includes(warned));
    });
}

export function checkKitSkills(add, ctx) {
  const { ws, lock } = ctx;
  const context = {
    coreDir: defaultCoreDir,
    workspace: ws,
    entries: lock.entries,
  };
  const found =
    lock.entries.length === 0
      ? strayLinks({ ...context, otherCores: engineCores(ctx) })
      : foreignFound(context);
  if (found.length === 0) return;
  const paths = found.map(({ path }) => path).join(", ");
  const names = found.map(({ name }) => name);
  add(
    "kit-skills",
    "warn",
    stillLoaded(ws, names)
      ? `${paths}: not the kit's skill, and compiled role files still load it; run mca sync now, then read it, move it aside and run mca init`
      : `${paths}: not the kit's skill, so no role loads it; read it, then move it aside and run mca init`,
  );
}

function listedHelpers(ws) {
  try {
    const parsed = parseJsonObject(
      readFileSync(join(ws, ".agents", "hooks.json"), "utf8"),
    );
    const map = parsed.ok ? parsed.value.helpers : undefined;
    return isHelpersMap(map) ? Object.entries(map) : [];
  } catch {
    return [];
  }
}

function compiledHelpers(ctx) {
  const plugins = compiledPlugins(ctx);
  const map = helpersMap(loadRoles(defaultCoreDir, ctx.ws, plugins.roles));
  return { map, held: plugins.held.flatMap((plugin) => plugin.roles) };
}

export function checkHelperMap(add, ctx) {
  const listed = listedHelpers(ctx.ws);
  if (listed.length === 0) return;
  let compiled;
  try {
    compiled = compiledHelpers(ctx);
  } catch (error) {
    add("helper-map", "warn", `cannot verify: ${visible(error.message)}`);
    return;
  }
  const { map, held } = compiled;
  const extra = listed.flatMap(([parent, names]) =>
    names
      .filter((name) => !held.includes(parent) && !held.includes(name))
      .filter(
        (name) => !(Object.hasOwn(map, parent) && map[parent].includes(name)),
      )
      .map((name) => `${shown(parent)} may start ${shown(name)}`),
  );
  if (extra.length === 0) return;
  add(
    "helper-map",
    "warn",
    `.agents/hooks.json allows more than the roles list (${extra.join(", ")}); run mca sync`,
  );
}
