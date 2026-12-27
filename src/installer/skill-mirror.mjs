import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmdirSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { moveAside } from "./backup.mjs";
import { copyModes, listTree } from "./links.mjs";
import { claudeLink, skillRoot } from "./lock-guard.mjs";
import { effectiveKit, sha256 } from "./manifest.mjs";
import {
  exposedIn,
  gateOf,
  isBarred,
  isProgramPath,
  mayRegisterHook,
} from "./skill-gate.mjs";
import { stripFrontmatterKeys } from "./program-frontmatter.mjs";
import { renameRetry } from "../../payload/core/lib/fs-retry.mjs";

export const STAGING_REL = ".claude/.mca-copying";

const NOT_OURS = "exists and is not a kit link; left alone";

const statOf = (path) => lstatSync(path, { throwIfNoEntry: false });

export function claudeCopyWanted(session, kit) {
  const { copy, platform } = session.options;
  if (copyModes({ kit, copy, platform }).claude) return true;
  return session.manifest
    .list()
    .some(
      (entry) =>
        entry.mode === "copied" && entry.path.startsWith(".claude/skills/"),
    );
}

export function recordedFiles(owned) {
  const root = `${skillRoot(owned.name)}/`;
  return new Map(
    Object.entries(owned.hashes ?? {})
      .filter(([path]) => path.startsWith(root))
      .map(([path, digest]) => [path.slice(root.length), digest]),
  );
}

function changedFiles(root, ...records) {
  return listTree(root)
    .filter((file) => {
      if (file.link !== undefined) return true;
      const digest = sha256(readFileSync(file.abs));
      return !records.some((record) => record.get(file.rel) === digest);
    })
    .map((file) => file.rel);
}

function mirrors(root, expected) {
  return (
    listTree(root).length === expected.size &&
    changedFiles(root, expected).length === 0
  );
}

export function mirrorEdits(session, owned) {
  const link = claudeLink(owned.name);
  if (!owned.files.includes(link)) return [];
  const abs = join(session.ws, link);
  const stat = statOf(abs);
  if (stat === undefined || stat.isSymbolicLink()) return [];
  if (!stat.isDirectory()) return [link];
  return changedFiles(abs, recordedFiles(owned)).map((rel) => `${link}/${rel}`);
}

function discard(session, rel, edited) {
  if (edited) moveAside(session, rel);
  else session.locked.remove(rel);
}

export function removeMirror(session, owned) {
  const link = claudeLink(owned.name);
  if (!owned.files.includes(link)) return;
  if (statOf(join(session.ws, link)) === undefined) return;
  discard(session, link, mirrorEdits(session, owned).length > 0);
}

function record(session, owned, mirrored) {
  const link = claudeLink(owned.name);
  if (owned.files.includes(link) === mirrored) return;
  const files = owned.files.filter((file) => file !== link);
  if (mirrored) files.push(link);
  session.manifest.thirdPartyUpsert({ ...owned, files });
}

export function releaseMirror(session, owned) {
  const link = claudeLink(owned.name);
  if (!owned.files.includes(link)) return;
  if (statOf(join(session.ws, link))?.isDirectory() !== true) return;
  removeMirror(session, owned);
  record(session, owned, false);
  session.report.change(
    "remove",
    link,
    "the release you are going back to cannot keep this copy",
  );
}

function readVerified(session, rel, digest) {
  let fd;
  try {
    const path = session.confinement.check(rel, { leaf: "self" });
    if (!lstatSync(path).isFile()) return null;
    fd = openSync(
      path,
      constants.O_RDONLY |
        (constants.O_NONBLOCK ?? 0) |
        (constants.O_NOFOLLOW ?? 0),
    );
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1) return null;
    const content = readFileSync(fd);
    if (sha256(content) !== digest) return null;
    return { content, mode: (stat.mode & 0o111) !== 0 ? 0o755 : 0o644 };
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function readSource(session, owned, expected) {
  const files = [];
  for (const [rel, digest] of expected) {
    const found = readVerified(
      session,
      `${skillRoot(owned.name)}/${rel}`,
      digest,
    );
    if (found === null) return null;
    files.push({ rel, ...found });
  }
  return files.length === 0 ? null : files;
}

function registersHook(source, gate) {
  const skillFile = source?.find((file) => file.rel === "SKILL.md");
  return (
    skillFile !== undefined && mayRegisterHook(skillFile.content, gate.keys)
  );
}

export function copiedExpectation(owned, gate) {
  const recorded = recordedFiles(owned);
  if (gate === null) return recorded;
  return new Map(
    [...recorded].filter(([rel]) => !isProgramPath(rel, gate.program)),
  );
}

export function linksToSkill(abs, name) {
  return readlinkSync(abs).replaceAll("\\", "/") === `../../${skillRoot(name)}`;
}

function cameFromKit(abs, owned, gate) {
  const recorded = recordedFiles(owned);
  return listTree(abs).some((file) => {
    if (file.link !== undefined) return false;
    const content = readFileSync(file.abs);
    const forms = [content];
    if (file.rel === "SKILL.md") {
      forms.push(stripFrontmatterKeys(content, gate.keys));
    }
    return forms.some((form) => recorded.get(file.rel) === sha256(form));
  });
}

function settleStray(session, owned, gate) {
  const link = claudeLink(owned.name);
  const abs = join(session.ws, link);
  const stat = statOf(abs);
  if (stat === undefined) return false;
  if (stat.isSymbolicLink() && linksToSkill(abs, owned.name)) return false;
  const exposed = exposedIn(abs, gate);
  if (exposed.length === 0) return false;
  const found = `${exposed.join(" and ")} while its program is not allowed`;
  if (stat.isDirectory() && cameFromKit(abs, owned, gate)) {
    moveAside(session, link);
    session.report.skip(link, `held ${found}; moved aside`, true);
    return false;
  }
  session.report.skip(
    link,
    `WARNING: holds ${found} and the kit did not make it, so it is left alone and Claude Code can still run it; delete or move ${link} yourself`,
    true,
  );
  return true;
}

export function clearStaging(session) {
  if (statOf(join(session.ws, STAGING_REL)) === undefined) return;
  session.confinement.remove(STAGING_REL);
}

function dropStaging(session, staged) {
  session.confinement.remove(staged);
  const abs = join(session.ws, STAGING_REL);
  if (statOf(abs)?.isDirectory() !== true) return;
  if (readdirSync(abs).length === 0) rmdirSync(abs);
}

function placeCopy(session, { name, source, clearOld }) {
  const staged = `${STAGING_REL}/${name}`;
  session.confinement.remove(staged);
  try {
    for (const file of source) {
      session.confinement.writeFile(`${staged}/${file.rel}`, file.content, {
        mode: file.mode,
        flag: "wx",
      });
    }
    clearOld();
    const target = session.confinement.check(claudeLink(name), {
      leaf: "self",
    });
    mkdirSync(dirname(target), { recursive: true });
    renameRetry(session.confinement.check(staged), target);
  } finally {
    dropStaging(session, staged);
  }
}

export function syncMirror(
  session,
  owned,
  { previous = owned, enforce = false, announce = false } = {},
) {
  const { ws, confinement, report } = session;
  const link = claudeLink(owned.name);
  const dest = skillRoot(owned.name);
  const recorded = owned.files.includes(link);
  const kit = effectiveKit(ws, session.payloadRoot);
  const abs = join(ws, link);
  const gate = isBarred(ws, owned.name, session.engineDir)
    ? gateOf(session.payloadRoot, owned.name)
    : null;
  if (!recorded && gate !== null && settleStray(session, owned, gate)) return;
  const stat = statOf(abs);
  const isLink = stat?.isSymbolicLink() === true;
  const isFolder = stat?.isDirectory() === true;
  if (kit.harnesses?.claude?.enabled !== true && !(recorded && isFolder))
    return;
  if (stat === undefined && !existsSync(join(ws, dest, "SKILL.md"))) return;
  const expected = copiedExpectation(owned, gate);
  const exposed = gate !== null && isFolder && exposedIn(abs, gate).length > 0;
  const notOurs = () => {
    report.skip(link, NOT_OURS);
    record(session, owned, false);
  };
  if (isLink) {
    if (!linksToSkill(abs, owned.name)) return notOurs();
    if (!claudeCopyWanted(session, kit)) return record(session, owned, true);
  } else if (stat !== undefined) {
    if (isFolder && !exposed && mirrors(abs, expected)) {
      return record(session, owned, true);
    }
    if (!recorded) return notOurs();
  }
  const withheld = owned.program === "withheld";
  if (!enforce && !withheld && gate !== null) {
    report.skip(
      link,
      "its program is installed but not allowed; run mca update first",
      true,
    );
    return;
  }
  const edited =
    stat !== undefined &&
    !isLink &&
    (!isFolder ||
      changedFiles(abs, recordedFiles(previous), expected).length > 0);
  if (edited && !(enforce || withheld || session.options.force)) {
    report.skip(link, "edited locally; kept, use --force to overwrite", true);
    return;
  }
  const copy = isFolder || claudeCopyWanted(session, kit);
  const source = copy ? readSource(session, owned, expected) : null;
  const hooked = gate !== null && registersHook(source, gate);
  const clearOld = () => {
    if (statOf(abs) !== undefined) discard(session, link, edited);
  };
  if (copy && (source === null || hooked)) {
    report.skip(
      link,
      hooked
        ? `${dest}/SKILL.md registers a hook that is not allowed, so it was not copied`
        : `${dest} does not match the install record, so it was not copied`,
      true,
    );
    if ((withheld || exposed) && stat !== undefined && !isLink) {
      clearOld();
      record(session, owned, false);
    }
    return;
  }
  if (exposed) clearOld();
  if (copy) placeCopy(session, { name: owned.name, source, clearOld });
  else {
    clearOld();
    confinement.symlink(`../../${dest}`, link);
  }
  record(session, owned, true);
  if (announce) {
    const verb = stat === undefined ? "create" : "update";
    report.change(verb, link, `${copy ? "copy of" : "link to"} ${dest}`);
  }
}
