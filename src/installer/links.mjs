import { lstatSync, readdirSync, readFileSync, readlinkSync } from "node:fs";
import { dirname, join, posix, relative, resolve } from "node:path";
import { InstallerError, isInside } from "./confine.mjs";
import { byName, listTree, treeHash } from "../../payload/core/lib/digest.mjs";

export { listTree, treeHash };

export function copyTree(confinement, sourceAbs, destRel) {
  const files = listTree(sourceAbs);
  const link = files.find((file) => file.link !== undefined);
  if (link !== undefined) {
    throw new InstallerError(
      "LINK_IN_TREE",
      `Refusing to copy ${sourceAbs}: ${link.rel} is a symbolic link`,
    );
  }
  for (const file of files) {
    confinement.writeFile(
      posix.join(destRel, file.rel),
      readFileSync(file.abs),
      {
        mode: (file.mode & 0o111) !== 0 ? 0o755 : 0o644,
      },
    );
  }
}

export function linkTarget(linkAbs, targetAbs) {
  return relative(dirname(linkAbs), targetAbs);
}

function payloadIn(root, rel) {
  const payload = join(root, "payload");
  return rel === ".agents/core"
    ? join(payload, "core")
    : join(payload, "skills", posix.basename(rel));
}

export function payloadSource(engineRoot, rel) {
  return payloadIn(join(engineRoot, "current"), rel);
}

function listIds(folder) {
  try {
    return readdirSync(folder, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
      .map((entry) => join(folder, entry.name));
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

function matchesEngineVersion(abs, engineRoot, rel) {
  return [
    ...listIds(join(engineRoot, "versions")),
    ...listIds(join(engineRoot, "quarantine")),
  ].some((root) => matchesPayload(abs, payloadIn(root, rel)));
}

export function matchesPayload(abs, source) {
  try {
    return treeHash(abs) === treeHash(source);
  } catch {
    return false;
  }
}

export function copyIsClean(abs, entry, source) {
  if (entry.sha256 === null) return matchesPayload(abs, source);
  try {
    return treeHash(abs) === entry.sha256;
  } catch {
    return false;
  }
}

export const CORE_REL = ".agents/core";

export function foreignDetail(rel) {
  const plain = "exists and is not a kit link; left alone";
  return /^\.(?:agents|claude)\/skills\/mca-/.test(rel)
    ? `${plain}. It is not the kit's skill: no role loads it, though a harness still may; read it, then move it aside and run mca init`
    : plain;
}

const KIT_LINK_TAIL = /(?:^|\/)current\/payload\/(?:core|skills\/[^/]+)\/?$/;

function endsInKitPayload(target) {
  return KIT_LINK_TAIL.test(target.split("\\").join("/"));
}

export function classifyLink({
  abs,
  rel,
  expected,
  engineRoot,
  entry,
  source,
}) {
  let stat;
  try {
    stat = lstatSync(abs);
  } catch (error) {
    if (error.code === "ENOENT") return { state: "absent" };
    throw error;
  }
  if (stat.isSymbolicLink()) {
    const target = readlinkSync(abs);
    if (target === expected) return { state: "ok", target };
    const ours =
      entry?.mode === "linked" ||
      isInside(resolve(dirname(abs), target), engineRoot) ||
      endsInKitPayload(target);
    return { state: ours ? "stale" : "foreign", target };
  }
  if (entry?.mode === "copied") {
    if (!copyIsClean(abs, entry, source)) return { state: "copy-edited" };
    return { state: entry.sha256 === null ? "copy-unverified" : "copy-clean" };
  }
  if (
    stat.isDirectory() &&
    (matchesPayload(abs, source) || matchesEngineVersion(abs, engineRoot, rel))
  ) {
    return { state: "copy-unverified" };
  }
  return { state: "foreign" };
}

export function listSkillNames(payloadRoot) {
  try {
    return readdirSync(join(payloadRoot, "skills"), { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && entry.name.startsWith("mca-"))
      .map((entry) => entry.name)
      .sort(byName);
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

export function skillFolders(kit, recorded) {
  const claude =
    kit.harnesses?.claude?.enabled === true ||
    recorded.some((path) => path.startsWith(".claude/skills/"));
  return claude ? [".agents/skills", ".claude/skills"] : [".agents/skills"];
}

export function copyModes({ kit, copy, platform = process.platform }) {
  const all =
    copy === true || kit.links?.mode === "copy" || platform === "win32";
  const copyFor = kit.links?.copyFor ?? [];
  return {
    agents: all || copyFor.includes("antigravity"),
    claude: all || copyFor.includes("claude"),
  };
}

export function linkSpecs({
  workspace,
  engineRoot,
  skillNames,
  kit,
  copy,
  platform,
}) {
  const { agents: agentsCopy, claude: claudeCopy } = copyModes({
    kit,
    copy,
    platform,
  });
  const payload = join(engineRoot, "current", "payload");
  const specs = [
    {
      rel: ".agents/core",
      target: join(payload, "core"),
      copy: agentsCopy,
    },
  ];
  for (const name of skillNames) {
    specs.push({
      rel: `.agents/skills/${name}`,
      target: join(payload, "skills", name),
      copy: agentsCopy,
    });
  }
  if (kit.harnesses?.claude?.enabled === true) {
    for (const name of skillNames) {
      specs.push({
        rel: `.claude/skills/${name}`,
        target: join(workspace, ".agents", "skills", name),
        copy: claudeCopy,
        needs: `.agents/skills/${name}`,
      });
    }
  }
  return specs;
}

export function inspectSpecs(specs, { workspace, engineRoot, manifest }) {
  return specs.map((spec) => {
    const abs = join(workspace, spec.rel);
    const expected = linkTarget(abs, spec.target);
    const found = classifyLink({
      abs,
      rel: spec.rel,
      expected,
      engineRoot,
      entry: manifest.get(spec.rel),
      source: payloadSource(engineRoot, spec.rel),
    });
    return {
      ...spec,
      abs,
      expected,
      ...found,
      target: spec.target,
      copy:
        spec.copy ||
        found.state === "copy-clean" ||
        found.state === "copy-unverified",
    };
  });
}

export function assertCoreOwned(items, { force = false } = {}) {
  const core = items.find((item) => item.rel === CORE_REL);
  if (core?.state !== "foreign" || force) return;
  throw new InstallerError(
    "CORE_FOREIGN",
    `${CORE_REL} is not this kit's core and would run as code; remove it, or run mca init --force to move it aside`,
  );
}
