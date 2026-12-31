import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  antigravityHooksRel,
  configDocuments,
  isEmptyDocument,
  mergeDocument,
} from "./config.mjs";
import { currentVersion, unvouchedVersions } from "./engine.mjs";
import {
  CORE_REL,
  assertCoreOwned,
  foreignDetail,
  inspectSpecs,
  linkSpecs,
  listSkillNames,
} from "./links.mjs";
import {
  KIT_REL,
  createManifest,
  effectiveKit,
  loadDefaults,
  readInitLock,
  readKitConfig,
} from "./manifest.mjs";
import { loadCatalog } from "./skills.mjs";
import { formatSurface, reviewFolder } from "./surface.mjs";
import { locateBlock } from "./md-block.mjs";
import { parseJsonObject } from "./json-merge.mjs";
import { permissionLines, rulesFor } from "./permissions.mjs";
import { migrateKitConfig } from "./kit-migrate.mjs";
import { counted } from "../output/text-width.mjs";
import {
  claudeAllowPath,
  claudeSettingsRel,
} from "../../payload/core/lib/compiler/settings/claude.mjs";
import { mergeKit } from "../../payload/core/lib/compiler/kit.mjs";
import { planSync } from "../../payload/core/lib/compiler/sync.mjs";
import { compilePlugins } from "../../payload/core/lib/plugins/compile.mjs";

export const ROTATION_PLAN_LINE =
  "Going on replaces the key that signs install records and clears the workspace list; each workspace needs mca init once.";

function describeFile(entry) {
  if (entry.skip) {
    return { action: "skip", path: entry.path, detail: entry.skip };
  }
  if (entry.existing === null) return { action: "create", path: entry.path };
  if (entry.existing === entry.content) {
    return { action: "unchanged", path: entry.path };
  }
  const appended =
    entry.kind === "block" && locateBlock(entry.existing) === null;
  return appended
    ? { action: "merge", path: entry.path, detail: "append block, back up" }
    : { action: "update", path: entry.path };
}

function describeJson(workspace, document, entry) {
  const { rel } = document;
  const abs = join(workspace, rel);
  const idle = isEmptyDocument(document);
  if (!existsSync(abs)) {
    return idle ? null : { action: "create", path: rel };
  }
  if (idle && !entry) return null;
  const text = readFileSync(abs, "utf8");
  const parsed = parseJsonObject(text);
  if (!parsed.ok) {
    return {
      action: "skip",
      path: rel,
      detail: "not plain JSON; left untouched, snippet printed",
    };
  }
  const merged = mergeDocument(parsed.value, document, entry ?? {});
  return JSON.stringify(merged.value) === JSON.stringify(parsed.value)
    ? { action: "unchanged", path: rel }
    : { action: "merge", path: rel, detail: "kit keys only, back up" };
}

export function describeEngine({ path, versionId }) {
  if (!existsSync(path)) {
    return `create ${path} and install version ${versionId}`;
  }
  const versionDir = join(path, "versions", versionId);
  if (!existsSync(versionDir)) return `install version ${versionId}`;
  return currentVersion(path) === versionId
    ? `reuse version ${versionId}`
    : `switch current to existing version ${versionId}`;
}

function describeKit(workspace, migration) {
  const exists = existsSync(join(workspace, KIT_REL));
  if (migration !== null && migration.changed.length > 0) {
    return {
      action: "update",
      path: KIT_REL,
      detail: `migrate ${migration.changed.join(", ")} to the 0.2.0 default`,
    };
  }
  return {
    action: exists ? "keep" : "create",
    path: KIT_REL,
    detail: exists ? "user-owned, never overwritten" : "seed from defaults",
  };
}

function listOnce(generated, json) {
  const helpers = generated.find((item) => item.path === antigravityHooksRel);
  const merged = json.find((item) => item.path === antigravityHooksRel);
  if (helpers === undefined || merged === undefined) {
    return [...generated, ...json];
  }
  const keep =
    helpers.action === "create" || merged.action === "unchanged"
      ? helpers
      : merged;
  return [...generated, ...json]
    .filter((item) => item !== helpers && item !== merged)
    .concat(keep);
}

export function buildPlan({
  workspace,
  detection,
  engine,
  versionId,
  packageRoot,
  engineRoot,
  options = {},
  thirdParty = [],
  harnessOverride,
  permissions = null,
  claudeVersion = null,
}) {
  const payloadRoot = join(packageRoot, "payload");
  const own = readKitConfig(workspace);
  const migration = own === null ? null : migrateKitConfig(own);
  const kit =
    migration === null
      ? effectiveKit(workspace, payloadRoot, { harnessOverride })
      : mergeKit(loadDefaults(payloadRoot), migration.config);
  const manifest = createManifest(
    readInitLock(workspace, engineRoot ?? engine.path),
  );
  const specs = linkSpecs({
    workspace,
    engineRoot: engineRoot ?? engine.path,
    skillNames: listSkillNames(payloadRoot),
    kit,
    copy: options.copy,
  });
  const inspected = inspectSpecs(specs, {
    workspace,
    engineRoot: engineRoot ?? engine.path,
    manifest,
  });
  assertCoreOwned(inspected, options);
  const links = inspected.map((spec) => {
    if (spec.state === "foreign") {
      return spec.rel === CORE_REL
        ? {
            action: "move",
            path: spec.rel,
            detail: "moved to .agents/.removed, then linked",
          }
        : {
            action: "skip",
            path: spec.rel,
            detail: foreignDetail(spec.rel),
          };
    }
    const verb = spec.copy ? "copy" : "link";
    return spec.state === "ok" || spec.state === "copy-clean"
      ? { action: "keep", path: spec.rel, detail: verb }
      : { action: verb, path: spec.rel };
  });
  const coreDir = join(payloadRoot, "core");
  const locked = { plugins: manifest.pluginList(), entries: manifest.list() };
  const generated = planSync({
    workspace,
    coreDir,
    kit,
    locked,
  }).entries.map(describeFile);
  const plugins = compilePlugins({ workspace, coreDir, kit, locked });
  const allowRules =
    permissions === null
      ? null
      : rulesFor(permissions.analysis, permissions.state);
  const json = configDocuments(kit, { allowRules, claudeVersion, plugins })
    .map((document) =>
      describeJson(workspace, document, manifest.get(document.rel)),
    )
    .filter(Boolean);
  return {
    workspace,
    repos: detection.repos,
    engine: {
      ...engine,
      action: describeEngine({ path: engine.path, versionId }),
      unvouched: unvouchedVersions(engine.path, packageRoot),
    },
    versionId,
    harnesses: detection.harnesses,
    antigravityModels:
      kit.harnesses?.antigravity?.enabled === true
        ? kit.tiers?.antigravity
        : undefined,
    unsupported: detection.unsupported,
    items: [
      describeKit(workspace, migration),
      ...links,
      ...listOnce(generated, json),
    ],
    kitExisted: existsSync(join(workspace, KIT_REL)),
    surface: reviewFolder({
      workspace,
      own: readKitConfig(workspace),
      defaults: loadDefaults(payloadRoot),
      catalog: loadCatalog(payloadRoot, {}),
      sealed: manifest.inputs,
      rulesHeld:
        (manifest.get(claudeSettingsRel)?.items?.[claudeAllowPath] ?? [])
          .length > 0,
    }),
    thirdParty,
    permissionLines:
      permissions === null
        ? []
        : permissionLines(permissions.analysis, permissions.state, {
            detail: permissions.detail,
          }),
  };
}

function groupKey(path) {
  const parts = path.split("/");
  return parts.length > 2 ? parts.slice(0, 2).join("/") : path;
}

export function summarizeItems(items) {
  const groups = new Map();
  for (const item of items) {
    const key = `${item.action}\0${groupKey(item.path)}`;
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  const lines = [];
  for (const [key, members] of groups) {
    const [action, folder] = key.split("\0");
    if (members.length > 3) {
      lines.push(
        `  ${action.padEnd(7)} ${folder}/ (${members.length} entries)`,
      );
      continue;
    }
    for (const item of members) {
      lines.push(
        `  ${action.padEnd(7)} ${item.path}${item.detail ? `  (${item.detail})` : ""}`,
      );
    }
  }
  return lines;
}

export function formatPlan(plan) {
  const repoText =
    plan.repos.length === 0
      ? "no child repos"
      : `${counted(plan.repos.length, "child repo")}: ${plan.repos.join(", ")}`;
  const harnessText = Object.entries(plan.harnesses)
    .map(
      ([id, info]) =>
        `${id} (${info.detected ? `detected: ${info.signals.join(", ")}` : "not detected"})`,
    )
    .join("; ");
  const lines = [
    `Workspace: ${plan.workspace} (${repoText})`,
    `Apps: ${harnessText}`,
  ];
  if (plan.unsupported.length > 0) {
    lines.push(`Not supported in v1: ${plan.unsupported.join(", ")}`);
  }
  lines.push(
    `Engine: ${plan.engine.path} [${plan.engine.source}] ${plan.engine.action}`,
  );
  if (plan.engine.unvouched.length > 0) {
    lines.push(
      `Versions this release cannot verify: ${plan.engine.unvouched.join(", ")} (moved from versions/ to quarantine/)`,
      ROTATION_PLAN_LINE,
    );
  }
  if (plan.antigravityModels !== undefined) {
    const models = Object.entries(plan.antigravityModels)
      .map(([tier, model]) => `${tier} ${model === "" ? "(omitted)" : model}`)
      .join(", ");
    lines.push(`Antigravity models: ${models}`);
  }
  lines.push("Plan:", ...summarizeItems(plan.items));
  lines.push(...plan.permissionLines);
  lines.push(...formatSurface(plan.surface));
  if (plan.thirdParty.length > 0) {
    lines.push("Extra skills to install:");
    for (const skill of plan.thirdParty) {
      lines.push(
        `  ${skill.name}  ${skill.repo}@${skill.commit.slice(0, 8)}  ${skill.license}`,
      );
    }
  }
  return lines;
}
