import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { moveAside } from "./backup.mjs";
import { pruneEmpty } from "./apply.mjs";
import { InstallerError } from "./confine.mjs";
import {
  PATH_PART_RE,
  invalid,
  validateCommit,
  validateLimits,
  validatePath,
  validateRepo,
} from "./git-fetch.mjs";
import { entryDigest } from "../../payload/core/lib/digest.mjs";
import { isUnprintable } from "../../payload/core/lib/printable.mjs";
import { listTree } from "./links.mjs";
import { NAME_RE, skillRoot } from "./lock-guard.mjs";
import { mirrorEdits, removeMirror, syncMirror } from "./skill-mirror.mjs";
import { isProgramPath, remainingScripts } from "./skill-gate.mjs";
import { hashInput, isSealed } from "./surface.mjs";
import {
  consentState,
  isGatedSkill,
} from "../../payload/core/lib/state/program-consent.mjs";
import {
  frontmatterProblem,
  stripFrontmatterKeys,
} from "./program-frontmatter.mjs";
import { plainSteps } from "./steps.mjs";
import { KIT_REL, byName, readKitConfig, sha256 } from "./manifest.mjs";

export {
  createGitFetcher,
  validateCommit,
  validateLimits,
  validatePath,
  validateRepo,
} from "./git-fetch.mjs";

const LICENSE_RE = /^[A-Za-z0-9.+() -]{1,64}$/;
const WEB_DEPS = ["react-dom", "vue", "svelte", "next", "vite"];
const SKIPPED_DIRS = new Set(["node_modules", ".git"]);

const PROGRAM_STATES = new Set(["installed", "withheld"]);
const FRONTMATTER_KEY_RE = /^[a-z][a-z-]{0,31}$/;
export function validateEntry(entry, options) {
  if (entry === null || typeof entry !== "object") {
    throw invalid("Skill entry must be an object");
  }
  if (!NAME_RE.test(entry.name ?? "")) {
    throw invalid(`Invalid skill name: ${String(entry.name)}`);
  }
  validateRepo(entry.repo);
  validatePath(entry.path, options);
  validateCommit(entry.commit);
  if (!LICENSE_RE.test(entry.license ?? "")) {
    throw invalid(`Invalid license for ${entry.name}`);
  }
  const stacks = entry.stacks ?? [];
  if (!Array.isArray(stacks) || !stacks.every((s) => NAME_RE.test(s))) {
    throw invalid(`Invalid stacks for ${entry.name}`);
  }
  return {
    name: entry.name,
    repo: entry.repo,
    path: entry.path,
    license: entry.license,
    stacks,
    default: entry.default === true,
    commit: entry.commit,
    autoInstall: entry.autoInstall === true,
    program: validateProgram(entry),
    programFrontmatter: validateFrontmatterKeys(entry),
    supersedes: validateSupersedes(entry),
    limits: validateLimits(entry.limits, entry.name),
  };
}

function validateFrontmatterKeys(entry) {
  const keys = entry.programFrontmatter ?? [];
  const ok =
    Array.isArray(keys) &&
    keys.length <= 4 &&
    keys.every((key) => FRONTMATTER_KEY_RE.test(key));
  if (!ok) throw invalid(`Invalid programFrontmatter for ${entry.name}`);
  return keys;
}

function validateSupersedes(entry) {
  const names = entry.supersedes ?? [];
  const ok =
    Array.isArray(names) &&
    names.length <= 4 &&
    names.every((name) => NAME_RE.test(name) && name !== entry.name);
  if (!ok) throw invalid(`Invalid supersedes for ${entry.name}`);
  return names;
}

function validProgramPath(item) {
  if (typeof item !== "string" || !item.endsWith("/")) return false;
  return item
    .slice(0, -1)
    .split("/")
    .every((part) => PATH_PART_RE.test(part) && part !== "." && part !== "..");
}

function validateProgram(entry) {
  const program = entry.program ?? [];
  const ok =
    Array.isArray(program) &&
    program.length <= 8 &&
    program.every(validProgramPath);
  if (!ok) throw invalid(`Invalid program paths for ${entry.name}`);
  return program;
}

export function programIsAllowed(workspace, skill, engineDir) {
  return (
    isGatedSkill(skill) &&
    consentState(workspace, skill, { engineDirs: [engineDir] }) === "allowed"
  );
}

export function recordedProgram(owned, program) {
  if (PROGRAM_STATES.has(owned.program)) return owned.program;
  const root = `${skillRoot(owned.name)}/`;
  const present = owned.files.some(
    (file) =>
      file.startsWith(root) && isProgramPath(file.slice(root.length), program),
  );
  if (present) return "installed";
  return "withheld";
}

function readShipped(payloadRoot) {
  const file = join(payloadRoot, "core", "skills-catalog.json");
  if (!existsSync(file)) return [];
  const parsed = JSON.parse(readFileSync(file, "utf8"));
  if (!Number.isInteger(parsed.schema) || parsed.schema > 1) {
    throw new InstallerError(
      "CATALOG_SCHEMA_NEWER",
      "skills-catalog.json uses a newer schema",
    );
  }
  return (parsed.skills ?? []).map((raw) => validateEntry(raw));
}

function sameSkill(a, b) {
  return (
    a.repo === b.repo &&
    a.path === b.path &&
    a.commit === b.commit &&
    a.license === b.license
  );
}

const NO_PROGRAM = {
  program: [],
  programFrontmatter: [],
  supersedes: [],
  limits: null,
};

export const PINNED_NOTE = "(pinned by kit.json, not the catalog)";
export const PINNED_INTERACTIVE_NOTE =
  "Note: skills pinned by kit.json need an interactive run; --yes does not accept them.";

export function retiredNotice(print) {
  return (name, successor) =>
    print(`${name}: listed in kit.json but replaced by ${successor}; ignored`);
}

export function loadCatalog(
  payloadRoot,
  kit,
  { trusted = false, onRetired = null } = {},
) {
  const extra = kit.skills?.thirdParty?.entries ?? [];
  const shippedByName = new Map(
    readShipped(payloadRoot).map((entry) => [entry.name, entry]),
  );
  const merged = new Map(shippedByName);
  const seen = new Set();
  for (const raw of extra) {
    const parsed = validateEntry(raw, { allowEmpty: true });
    if (seen.has(parsed.name)) {
      throw new InstallerError(
        "SKILL_INVALID",
        `kit.json lists the skill ${parsed.name} more than once`,
      );
    }
    seen.add(parsed.name);
    const shipped = shippedByName.get(parsed.name);
    if (shipped === undefined) {
      merged.set(parsed.name, { ...parsed, default: false, ...NO_PROGRAM });
    } else if (trusted) {
      const same = sameSkill(shipped, parsed);
      const updated =
        shipped.repo === parsed.repo &&
        shipped.path === parsed.path &&
        raw.updatedTo === parsed.commit;
      merged.set(parsed.name, {
        ...parsed,
        default: same && shipped.default,
        pinned: !same,
        held: !same && !updated,
        program: shipped.program,
        programFrontmatter: shipped.programFrontmatter,
        supersedes: shipped.supersedes,
        limits: shipped.limits,
      });
    } else {
      merged.set(parsed.name, {
        ...shipped,
        autoInstall: parsed.autoInstall,
        stacks: parsed.stacks,
      });
    }
  }
  const retired = new Set(
    [...shippedByName.values()].flatMap((entry) => entry.supersedes),
  );
  if (onRetired !== null) {
    for (const name of seen) {
      const successor = successorOf([...shippedByName.values()], name);
      if (successor !== undefined) onRetired(name, successor.name);
    }
  }
  return [...merged.values()]
    .filter((entry) => !retired.has(entry.name))
    .sort((a, b) => byName(a.name, b.name));
}

function readJsonSafe(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

function depNames(pkg) {
  return new Set(
    ["dependencies", "devDependencies", "peerDependencies"].flatMap((key) =>
      pkg && typeof pkg[key] === "object" && pkg[key] !== null
        ? Object.keys(pkg[key])
        : [],
    ),
  );
}

function manifestDirs(repoDir) {
  const dirs = [repoDir];
  for (const entry of readdirSync(repoDir, { withFileTypes: true })) {
    if (
      entry.isDirectory() &&
      !entry.name.startsWith(".") &&
      !SKIPPED_DIRS.has(entry.name)
    ) {
      dirs.push(join(repoDir, entry.name));
    }
  }
  return dirs;
}

export function detectRepoStacks(repoDir) {
  const stacks = new Set();
  for (const dir of manifestDirs(repoDir)) {
    const deps = depNames(readJsonSafe(join(dir, "package.json")));
    const appJson = readJsonSafe(join(dir, "app.json"));
    const expo = deps.has("expo") || (appJson !== null && "expo" in appJson);
    const native = deps.has("react-native");
    const web =
      WEB_DEPS.some((name) => deps.has(name)) ||
      (deps.has("react") && !expo && !native);
    if (expo) stacks.add("expo");
    if (native) stacks.add("react-native");
    if (web) stacks.add("web-ui");
  }
  if (stacks.size > 0) stacks.add("ui");
  return stacks;
}

export function detectStacks(workspace, repos) {
  const stacks = new Set();
  for (const repo of repos) {
    for (const stack of detectRepoStacks(join(workspace, repo)))
      stacks.add(stack);
  }
  return [...stacks].sort(byName);
}

export function selectAutoInstall({ catalog, stacks, kit, manifest }) {
  if (kit.skills?.thirdParty?.autoInstall === false) return [];
  return catalog.filter((entry) => {
    if (!entry.autoInstall) return false;
    if (declinedViaPredecessor(kit, entry)) return false;
    const wanted =
      entry.default || entry.stacks.some((stack) => stacks.includes(stack));
    if (!wanted) return false;
    const installed = manifest.thirdPartyGet(entry.name);
    return !(installed && installed.commit === entry.commit);
  });
}

export function pendingOffers({
  payloadRoot,
  kit,
  manifest,
  trusted = false,
  stacks = [],
}) {
  if (kit.skills?.thirdParty?.autoInstall === false) return [];
  const catalog = loadCatalog(payloadRoot, kit, { trusted });
  const offers = [];
  for (const shipped of readShipped(payloadRoot)) {
    if (!shipped.autoInstall) continue;
    const wanted =
      shipped.default || shipped.stacks.some((stack) => stacks.includes(stack));
    if (!wanted) continue;
    if (manifest.thirdPartyGet(shipped.name)) continue;
    const current = catalog.find((entry) => entry.name === shipped.name);
    if (current.autoInstall !== true) continue;
    if (declinedViaPredecessor(kit, current)) continue;
    const kind = shipped.default ? "default" : "stack";
    if (sameSkill(current, shipped)) {
      offers.push({ ...shipped, kind, pinned: false });
    } else if (trusted) {
      offers.push({ ...current, kind, pinned: true });
    } else {
      offers.push({ ...shipped, kind, pinned: false });
    }
  }
  return offers;
}

function assertFileShape(files) {
  for (const file of files) {
    const parts = file.path.split("/");
    const unsafe =
      parts.some((part) => part === "" || part === "." || part === "..") ||
      [...file.path].some((char) => isUnprintable(char, { keepTab: false }));
    if (unsafe) throw invalid(`Unsafe file path in skill: ${file.path}`);
  }
  if (!files.some((file) => file.path === "SKILL.md")) {
    throw new InstallerError(
      "SKILL_MISSING",
      "The fetched folder has no SKILL.md at its root",
    );
  }
}

function ownedFiles(root) {
  const found = [];
  const pending = [""];
  while (pending.length > 0) {
    const relativeDir = pending.pop();
    for (const entry of readdirSync(join(root, relativeDir))) {
      const rel = posix.join(relativeDir, entry);
      const abs = join(root, rel);
      const stat = lstatSync(abs);
      if (stat.isDirectory()) pending.push(rel);
      else if (stat.isFile() && stat.nlink === 1) found.push({ rel, abs });
      else return null;
    }
  }
  return found;
}

function matchesFetched(root, files) {
  const top = lstatSync(root, { throwIfNoEntry: false });
  if (top === undefined || !top.isDirectory()) return false;
  const present = ownedFiles(root);
  if (present === null || present.length !== files.length) return false;
  const found = new Map(present.map((file) => [file.rel, file]));
  return files.every((file) => {
    const seen = found.get(file.path);
    return seen !== undefined && readFileSync(seen.abs).equals(file.content);
  });
}

function takenMessage(name) {
  return `a skill with this name already exists and the kit did not install it; move it aside, or run mca skills remove ${name} to keep yours`;
}

function withheldNotice(session, name) {
  const unanswered =
    session.options?.finishLine &&
    consentState(session.ws, name, { engineDirs: [session.engineDir] }) ===
      "missing";
  if (unanswered) {
    return `${name}: its program (scripts) is not installed yet; the command at the end turns it on`;
  }
  return `${name}: its program (scripts) is not installed until you allow it; run mca.mjs consent ${name} allow in your own terminal, then mca update`;
}

const SKILL_FILE = "SKILL.md";

function withholdContent(file, keys) {
  if (file.path !== SKILL_FILE || keys.length === 0) return file;
  return { ...file, content: stripFrontmatterKeys(file.content, keys) };
}

function shapeFiles(session, entry, allFiles) {
  const program = entry.program ?? [];
  const withhold =
    program.length > 0 &&
    !programIsAllowed(session.ws, entry.name, session.engineDir);
  if (!withhold) return { withhold, files: allFiles, problem: null };
  const keys = entry.programFrontmatter ?? [];
  const skillFile = allFiles.find((file) => file.path === SKILL_FILE);
  const problem =
    skillFile === undefined
      ? null
      : frontmatterProblem(skillFile.content, keys);
  const files = allFiles
    .filter((file) => !isProgramPath(file.path, program))
    .map((file) => withholdContent(file, keys));
  return { withhold, files, problem };
}

function refuseUnreadable(report, rel, problem) {
  report.skip(
    rel,
    `${problem}; refused while its program is withheld, the previous install stays`,
    true,
  );
}

export function installFetched(session, entry, allFiles) {
  const { ws, confinement, manifest, report } = session;
  assertFileShape(allFiles);
  const program = entry.program ?? [];
  const { withhold, files, problem } = shapeFiles(session, entry, allFiles);
  const dest = skillRoot(entry.name);
  if (problem !== null) {
    refuseUnreadable(report, `${dest}/${SKILL_FILE}`, problem);
    return false;
  }
  const owned = manifest.thirdPartyGet(entry.name);
  const taken = lstatSync(join(ws, dest), { throwIfNoEntry: false });
  let flag = taken === undefined ? "wx" : "w";
  if (taken !== undefined && !owned) {
    if (!matchesFetched(join(ws, dest), files)) {
      report.skip(dest, takenMessage(entry.name));
      return false;
    }
    confinement.remove(dest);
    flag = "wx";
  }
  if (owned) {
    if (!removeInstalled(session, owned)) return false;
    flag = "wx";
  }
  for (const file of files) {
    confinement.writeFile(`${dest}/${file.path}`, file.content, {
      mode: file.executable ? 0o755 : 0o644,
      flag,
    });
  }
  const recorded = files.map((file) => `${dest}/${file.path}`);
  const hashes = Object.fromEntries(
    files.map((file) => [`${dest}/${file.path}`, sha256(file.content)]),
  );
  const programMark = {};
  if (program.length > 0) {
    programMark.program = withhold ? "withheld" : "installed";
  }
  manifest.thirdPartyUpsert({
    name: entry.name,
    repo: entry.repo,
    commit: entry.commit,
    license: entry.license,
    files: recorded,
    hashes,
    ...programMark,
  });
  syncMirror(session, manifest.thirdPartyGet(entry.name));
  if (withhold) report.notice(withheldNotice(session, entry.name));
  report.change(
    owned ? "update" : "install",
    dest,
    `${entry.repo}@${entry.commit.slice(0, 8)} (${entry.license})`,
  );
  return true;
}

export function locallyEdited(session, owned) {
  const dest = skillRoot(owned.name);
  if (!owned.hashes) return [`${dest} (no recorded hashes)`];
  const root = join(session.ws, dest);
  const present = existsSync(root)
    ? listTree(root).map((file) => [`${dest}/${file.rel}`, file])
    : [];
  const found = new Map(present);
  const changed = Object.entries(owned.hashes)
    .filter(([path]) => {
      const file = found.get(path);
      return (
        file === undefined ||
        file.link !== undefined ||
        sha256(readFileSync(file.abs)) !== owned.hashes[path]
      );
    })
    .map(([path]) => path);
  const added = present
    .map(([path]) => path)
    .filter((path) => !(path in owned.hashes));
  return [...changed, ...added];
}

export function removeInstalled(
  session,
  owned,
  { force = Boolean(session.options.force) } = {},
) {
  const { ws, locked, manifest, report } = session;
  const dest = skillRoot(owned.name);
  const edited = force
    ? []
    : [...locallyEdited(session, owned), ...mirrorEdits(session, owned)];
  if (edited.length > 0) {
    report.skip(
      dest,
      `edited locally (${edited.slice(0, 3).join(", ")}); kept, use --force to overwrite`,
      true,
    );
    return false;
  }
  removeMirror(session, owned);
  if (force) {
    for (const rel of owned.files) {
      const present = lstatSync(join(ws, rel), { throwIfNoEntry: false });
      const inside = rel.startsWith(`${dest}/`);
      if (inside && present !== undefined) moveAside(session, rel);
    }
  } else if (existsSync(join(ws, dest))) {
    locked.remove(dest);
  }
  manifest.thirdPartyRemove(owned.name);
  report.change("remove", dest);
  return true;
}

function upsertKitEntry(session, entry, extra = {}) {
  const config = readKitConfig(session.ws);
  if (config === null) return;
  const wasSealed = isSealed(session.ws, session.manifest.inputs);
  config.skills = config.skills ?? {};
  config.skills.thirdParty = config.skills.thirdParty ?? {};
  const entries = (config.skills.thirdParty.entries ?? []).filter(
    (item) => item.name !== entry.name,
  );
  config.skills.thirdParty.entries = [
    ...entries,
    { ...entryFields(entry), ...extra },
  ].sort((a, b) => byName(a.name, b.name));
  session.confinement.writeFile(
    KIT_REL,
    `${JSON.stringify(config, null, 2)}\n`,
  );
  if (wasSealed) {
    session.manifest.setInput(KIT_REL, hashInput(session.ws, KIT_REL));
  }
  session.report.change("update", KIT_REL, `skills entry ${entry.name}`);
}

export const NETWORK_CODES = new Set(["FETCH_FAILED", "GIT_MISSING"]);
export const SKIPPABLE_CODES = new Set([
  ...NETWORK_CODES,
  "SKILL_TOO_LARGE",
  "SKILL_PATH_MISSING",
]);

export async function installAuto(
  session,
  entries,
  fetcher,
  steps = plainSteps,
) {
  steps.add(entries.length);
  for (const [index, entry] of entries.entries()) {
    try {
      await steps.step(
        `Installing ${entry.name} (${index + 1}/${entries.length})`,
        async () => {
          const files = await fetcher.fetch({
            repo: entry.repo,
            path: entry.path,
            commit: entry.commit,
            limits: entry.limits,
          });
          installFetched(session, entry, files);
        },
      );
    } catch (error) {
      if (!(error instanceof InstallerError)) throw error;
      if (NETWORK_CODES.has(error.code)) {
        session.report.notice(
          `Extra skills skipped (${error.message}). Run mca skills add <name> later.`,
        );
        return;
      }
      session.report.notice(`Skill ${entry.name} skipped: ${error.message}`);
    }
  }
}

export async function listSkills(
  session,
  { catalog, fetcher, steps = plainSteps },
) {
  steps.add(1);
  return steps.step("Checking installed skills against upstream", () =>
    collectSkills(session, { catalog, fetcher }),
  );
}

async function collectSkills(session, { catalog, fetcher }) {
  const heads = new Map();
  let offline = false;
  const rows = [];
  for (const owned of session.manifest.thirdPartyList()) {
    let latest = null;
    if (fetcher && !offline) {
      if (!heads.has(owned.repo)) {
        try {
          heads.set(owned.repo, await fetcher.head({ repo: owned.repo }));
        } catch {
          offline = true;
        }
      }
      latest = heads.get(owned.repo) ?? null;
    }
    rows.push({
      name: owned.name,
      repo: owned.repo,
      commit: owned.commit,
      license: owned.license,
      latest,
      newer: latest !== null && latest !== owned.commit,
    });
  }
  const available = catalog.filter(
    (entry) => !session.manifest.thirdPartyGet(entry.name),
  );
  return { rows, available, offline };
}

export function parseSkillSpec(spec) {
  const parts = spec.split("/");
  if (parts.length < 2) return null;
  const repo = validateRepo(parts.slice(0, 2).join("/"));
  const path = validatePath(parts.slice(2).join("/"), { allowEmpty: true });
  const name = (path === "" ? parts[1] : parts.at(-1)).toLowerCase();
  if (!NAME_RE.test(name))
    throw invalid(`Cannot derive a skill name from ${spec}`);
  return { repo, path, name };
}

export async function addSkill(
  session,
  { spec, catalog, fetcher, confirm, steps = plainSteps },
) {
  const known = catalog.find((entry) => entry.name === spec);
  let entry = known;
  steps.add(known ? 2 : 3);
  if (!known) {
    const parsed = parseSkillSpec(spec);
    if (parsed === null) {
      throw new InstallerError(
        "SKILL_UNKNOWN",
        `Unknown skill ${spec}; use a catalog name or owner/repo[/path]`,
      );
    }
    const commit = await steps.step(
      `Resolving the latest commit of ${parsed.repo}`,
      () => fetcher.head({ repo: parsed.repo }),
    );
    entry = validateEntry(
      {
        ...parsed,
        license: "unknown",
        stacks: [],
        commit,
        autoInstall: false,
      },
      { allowEmpty: true },
    );
    const shipped = catalog.find((item) => item.name === entry.name);
    entry.program = shipped?.program ?? [];
    entry.programFrontmatter = shipped?.programFrontmatter ?? [];
    entry.limits = shipped?.limits ?? null;
    const ok = await confirm(
      `Install ${entry.name} from ${entry.repo}@${commit.slice(0, 8)} (license unknown, check the source)?`,
    );
    if (!ok) {
      session.report.notice(`Skipped ${entry.name}`);
      return false;
    }
  }
  if (known?.pinned) {
    const ok = await confirm(
      `Install ${known.name} (${known.license}) from ${known.repo}@${known.commit.slice(0, 8)} path ${known.path} ${PINNED_NOTE}?`,
      { explicit: true },
    );
    if (!ok) {
      session.report.notice(`Skipped ${known.name}`);
      return false;
    }
  }
  const files = await steps.step(`Fetching ${entry.name}`, () =>
    fetcher.fetch({
      repo: entry.repo,
      path: entry.path,
      commit: entry.commit,
      limits: entry.limits,
    }),
  );
  const done = await steps.step(`Installing ${entry.name}`, () =>
    installFetched(session, entry, files),
  );
  if (done && !known) upsertKitEntry(session, entry);
  return done;
}

function summarize(installed, files) {
  const before = new Map(
    listTree(installed).map((file) => [file.rel, entryDigest(file)]),
  );
  const after = new Map(files.map((file) => [file.path, sha256(file.content)]));
  const added = [...after.keys()].filter((path) => !before.has(path));
  const removed = [...before.keys()].filter((path) => !after.has(path));
  const changed = [...after.keys()].filter(
    (path) => before.has(path) && before.get(path) !== after.get(path),
  );
  return { added, removed, changed };
}

export function ownedSkills(session, name) {
  const owned = session.manifest
    .thirdPartyList()
    .filter((item) => name === undefined || item.name === name);
  if (name !== undefined && owned.length === 0) {
    throw new InstallerError(
      "SKILL_NOT_INSTALLED",
      `${name} is not a kit-installed skill`,
    );
  }
  return owned;
}

export function checkSkill(session, item, { catalog, print, steps }, work) {
  const successor = successorOf(catalog, item.name);
  return steps.step(`Checking ${item.name}`, () => {
    if (successor === undefined) return work();
    print(`${item.name}: superseded by ${successor.name}, not checked`);
    return null;
  });
}

export async function updateSkills(
  session,
  {
    name,
    catalog,
    fetcher,
    confirm,
    print,
    steps = plainSteps,
    askLicence = false,
  },
) {
  const owned = ownedSkills(session, name);
  steps.add(owned.length);
  const context = { catalog, fetcher, confirm, print, steps, askLicence };
  const result = { updated: 0, unreached: [], kept: [], failures: [] };
  let unchecked = 0;
  for (const item of owned) {
    let checked = false;
    try {
      const applied = await checkSkill(session, item, context, () =>
        updateOne(session, {
          item,
          ...context,
          onChecked: () => (checked = true),
        }),
      );
      if (applied) result.updated += 1;
    } catch (error) {
      if (!(error instanceof InstallerError)) throw error;
      const left =
        error.code === "LINK_IN_PATH"
          ? remainingScripts({
              workspace: session.ws,
              payloadRoot: session.payloadRoot,
              name: item.name,
              engineDir: session.engineDir,
            })
          : [];
      const line = [
        `${item.name}: ${error.message} [${error.code}]`,
        ...left,
      ].join("; ");
      const network = NETWORK_CODES.has(error.code);
      if (!checked && network) unchecked += 1;
      if (network) result.unreached.push(line);
      else if (!checked && SKIPPABLE_CODES.has(error.code)) {
        result.kept.push(line);
      } else result.failures.push(line);
    }
  }
  result.offline = owned.length > 0 && unchecked === owned.length;
  return result;
}

function successorOf(catalog, name) {
  return catalog.find((entry) => entry.supersedes?.includes(name));
}

export function retireSuperseded(session, { catalog, print }) {
  let retired = 0;
  for (const owned of session.manifest.thirdPartyList()) {
    const successor = successorOf(catalog, owned.name);
    if (successor === undefined) continue;
    if (!session.manifest.thirdPartyGet(successor.name)) continue;
    if (!removeInstalled(session, owned)) continue;
    print(`${owned.name}: replaced by ${successor.name}`);
    retired += 1;
  }
  return retired;
}

export function declinedViaPredecessor(kit, entry) {
  const listed = kit.skills?.thirdParty?.entries ?? [];
  return listed.some(
    (item) =>
      entry.supersedes?.includes(item.name) && item.autoInstall === false,
  );
}

function skillFileRel(owned) {
  return `${skillRoot(owned.name)}/${SKILL_FILE}`;
}

function withholdSkillFile(session, owned, keys, hashes) {
  const rel = skillFileRel(owned);
  const abs = join(session.ws, rel);
  const present = lstatSync(abs, { throwIfNoEntry: false });
  if (keys.length === 0 || present === undefined || !present.isFile()) return;
  const current = readFileSync(abs);
  const problem = frontmatterProblem(current, keys);
  if (problem !== null) {
    session.report.skip(
      rel,
      `${problem}; left as it is, check it by hand`,
      true,
    );
    return;
  }
  const stripped = stripFrontmatterKeys(current, keys);
  if (stripped === current) return;
  if (hashes[rel] !== sha256(current)) moveAside(session, rel);
  session.confinement.writeFile(rel, stripped);
  hashes[rel] = sha256(stripped);
}

function withholdProgram(session, owned, program, keys) {
  const { ws, locked, manifest, report } = session;
  const root = `${skillRoot(owned.name)}/`;
  const dropped = owned.files.filter(
    (file) =>
      file.startsWith(root) && isProgramPath(file.slice(root.length), program),
  );
  for (const rel of dropped) {
    const abs = join(ws, rel);
    const present = lstatSync(abs, { throwIfNoEntry: false });
    if (present === undefined) continue;
    const clean =
      present.isFile() && owned.hashes?.[rel] === sha256(readFileSync(abs));
    if (clean) locked.remove(rel);
    else moveAside(session, rel);
    pruneEmpty(session, rel);
  }
  const hashes = Object.fromEntries(
    Object.entries(owned.hashes ?? {}).filter(
      ([rel]) => !dropped.includes(rel),
    ),
  );
  withholdSkillFile(session, owned, keys, hashes);
  manifest.thirdPartyUpsert({
    ...owned,
    files: owned.files.filter((file) => !dropped.includes(file)),
    hashes,
    program: "withheld",
  });
  syncMirror(session, manifest.thirdPartyGet(owned.name), {
    previous: owned,
    enforce: true,
  });
  report.change("update", skillRoot(owned.name), "program removed");
}

async function installProgram(session, { owned, base, program, fetcher }) {
  const { ws, confinement, manifest, report } = session;
  const fetched = await fetcher.fetch({
    repo: owned.repo,
    path: base.path,
    commit: owned.commit,
    limits: base.limits,
  });
  assertFileShape(fetched);
  const dest = skillRoot(owned.name);
  const files = [...owned.files];
  const hashes = { ...owned.hashes };
  const original = restorableSkillFile(session, owned, base, fetched);
  if (original === false) return;
  let complete = true;
  for (const file of fetched.filter((item) =>
    isProgramPath(item.path, program),
  )) {
    const rel = `${dest}/${file.path}`;
    if (lstatSync(join(ws, rel), { throwIfNoEntry: false }) !== undefined) {
      report.skip(rel, "exists and the kit did not install it; left alone");
      complete = false;
      continue;
    }
    confinement.writeFile(rel, file.content, {
      mode: file.executable ? 0o755 : 0o644,
      flag: "wx",
    });
    files.push(rel);
    hashes[rel] = sha256(file.content);
  }
  if (original !== null) {
    confinement.writeFile(skillFileRel(owned), original.content);
    hashes[skillFileRel(owned)] = sha256(original.content);
  }
  manifest.thirdPartyUpsert({
    ...owned,
    files,
    hashes,
    program: complete ? "installed" : "withheld",
  });
  syncMirror(session, manifest.thirdPartyGet(owned.name), {
    previous: owned,
    enforce: true,
  });
  report.change("update", dest, "program installed");
}

function restorableSkillFile(session, owned, base, fetched) {
  const keys = base.programFrontmatter ?? [];
  if (keys.length === 0) return null;
  const rel = skillFileRel(owned);
  const abs = join(session.ws, rel);
  const present = lstatSync(abs, { throwIfNoEntry: false });
  if (present === undefined || !present.isFile()) return null;
  if (sha256(readFileSync(abs)) !== owned.hashes?.[rel]) {
    session.report.skip(
      rel,
      "edited locally; the program and its hook stay withheld",
      true,
    );
    return false;
  }
  return fetched.find((file) => file.path === SKILL_FILE) ?? null;
}

function enforceWithheld(session, item, base) {
  const root = skillRoot(item.name);
  for (const prefix of base.program) {
    const rel = `${root}/${prefix.slice(0, -1)}`;
    const present = lstatSync(join(session.ws, rel), {
      throwIfNoEntry: false,
    });
    if (present !== undefined) moveAside(session, rel);
  }
  const dropped = new Set(
    item.files.filter(
      (file) =>
        file.startsWith(`${root}/`) &&
        isProgramPath(file.slice(root.length + 1), base.program),
    ),
  );
  const hashes = Object.fromEntries(
    Object.entries(item.hashes ?? {}).filter(([path]) => !dropped.has(path)),
  );
  withholdSkillFile(session, item, base.programFrontmatter ?? [], hashes);
  const rel = skillFileRel(item);
  const unchanged =
    item.program === "withheld" &&
    dropped.size === 0 &&
    hashes[rel] === item.hashes?.[rel];
  if (!unchanged) {
    session.manifest.thirdPartyUpsert({
      ...item,
      files: item.files.filter((file) => !dropped.has(file)),
      hashes,
      program: "withheld",
    });
  }
  syncMirror(session, session.manifest.thirdPartyGet(item.name), {
    previous: item,
    enforce: true,
  });
}

export async function reconcilePrograms(session, { names, catalog, fetcher }) {
  const failed = [];
  for (const name of names) {
    const item = session.manifest.thirdPartyGet(name);
    const base = catalog.find((entry) => entry.name === name);
    try {
      await reconcileProgram(session, { item, base, fetcher });
    } catch (error) {
      if (!(error instanceof InstallerError)) throw error;
      session.report.notice(
        `${name}: its program was not installed (${error.message}); run mca update later`,
      );
      failed.push(name);
    }
  }
  return failed;
}

async function reconcileProgram(session, { item, base, fetcher }) {
  const program = base?.program ?? [];
  if (program.length === 0) return;
  const want = programIsAllowed(session.ws, item.name, session.engineDir)
    ? "installed"
    : "withheld";
  const have = recordedProgram(item, program);
  if (want === have) {
    if (want === "withheld") enforceWithheld(session, item, base);
    else if (item.program !== want) {
      session.manifest.thirdPartyUpsert({ ...item, program: want });
    }
    return;
  }
  if (want === "withheld") {
    withholdProgram(session, item, program, base.programFrontmatter ?? []);
  } else await installProgram(session, { owned: item, base, program, fetcher });
}

const LICENCE_FILE_RE = /(^|\/)(licen[cs]e|copying|unlicense|notice)[^/]*$/i;

function declaredLicence(content) {
  const block = /^---\r?\n([\s\S]*?)\r?\n---/.exec(String(content));
  const line = /^license:[ \t]*(.*)$/m.exec(block?.[1] ?? "");
  return line?.[1].trim() ?? "";
}

function licenceDigests(pairs) {
  return pairs
    .filter(([path]) => LICENCE_FILE_RE.test(path))
    .map(([path, digest]) => `${path} ${digest}`)
    .sort()
    .join("\n");
}

function licenceChange(session, { item, base, files }) {
  const root = skillRoot(item.name);
  const installed = join(session.ws, root, SKILL_FILE);
  const present = lstatSync(installed, { throwIfNoEntry: false });
  const before = present?.isFile()
    ? declaredLicence(readFileSync(installed))
    : "";
  const fetched = files.find((file) => file.path === SKILL_FILE);
  const after = declaredLicence(fetched?.content ?? "");
  if (present !== undefined && before !== after) {
    return {
      text: `licence ${before || "not declared"} -> ${(after || "not declared").slice(0, 64)}`,
      license: LICENSE_RE.test(after) ? after : "unknown",
    };
  }
  if (base.license !== item.license) {
    return {
      text: `licence ${item.license} -> ${base.license}`,
      license: base.license,
    };
  }
  const kept = licenceDigests(
    Object.entries(item.hashes ?? {}).map(([path, digest]) => [
      path.slice(root.length + 1),
      digest,
    ]),
  );
  const next = licenceDigests(
    files.map((file) => [file.path, sha256(file.content)]),
  );
  if (kept === next) return null;
  return { text: "licence files changed", license: item.license };
}

export async function prepareUpdate(
  session,
  { item, catalog, fetcher, print },
) {
  const base = catalog.find((entry) => entry.name === item.name);
  await reconcileProgram(session, { item, base, fetcher });
  item = session.manifest.thirdPartyGet(item.name);
  const head = await fetcher.head({ repo: item.repo });
  if (head === item.commit) {
    print(`${item.name}: up to date (${item.commit.slice(0, 8)})`);
    return null;
  }
  if (!base) {
    throw new InstallerError(
      "SKILL_UNKNOWN",
      `${item.name} has no source entry in the catalog or kit.json`,
    );
  }
  const next = { ...base, commit: head, license: item.license };
  const files = await fetcher.fetch({
    repo: next.repo,
    path: next.path,
    commit: head,
    limits: next.limits,
  });
  const shaped = shapeFiles(session, next, files);
  if (shaped.problem !== null) {
    refuseUnreadable(session.report, skillFileRel(item), shaped.problem);
    return null;
  }
  const diff = summarize(join(session.ws, skillRoot(item.name)), shaped.files);
  print(
    `${item.name}: ${item.commit.slice(0, 8)} -> ${head.slice(0, 8)} (${diff.added.length} added, ${diff.changed.length} changed, ${diff.removed.length} removed)`,
  );
  print(
    `  compare: https://github.com/${item.repo}/compare/${item.commit}...${head}`,
  );
  for (const path of diff.added) print(`  + ${path}`);
  for (const path of diff.changed) print(`  ~ ${path}`);
  for (const path of diff.removed) print(`  - ${path}`);
  const licence = licenceChange(session, {
    item,
    base,
    files: shaped.files,
  });
  return { item, base, next, files, licence };
}

export function applyUpdate(session, { next, files }, license = next.license) {
  const entry = { ...next, license };
  if (!installFetched(session, entry, files)) return false;
  upsertKitEntry(session, entry, { updatedTo: entry.commit });
  return true;
}

async function updateOne(session, context) {
  const { confirm, print, askLicence } = context;
  const update = await prepareUpdate(session, context);
  context.onChecked();
  if (update === null) return false;
  const { name } = update.item;
  const licence = askLicence ? update.licence : null;
  const pinned = askLicence && update.base.held === true;
  if (licence !== null) print(`  ${licence.text}`);
  const marks = [
    ...(licence === null ? [] : [` (${licence.text})`]),
    ...(pinned ? [` ${PINNED_NOTE}`] : []),
  ].join("");
  const accepted = await confirm(`Update ${name}${marks}?`, {
    kind: "skill-update",
    explicit: licence !== null || pinned,
  });
  if (!accepted) return false;
  return applyUpdate(session, update, licence?.license);
}

function entryFields(entry) {
  return {
    name: entry.name,
    repo: entry.repo,
    path: entry.path,
    license: entry.license,
    stacks: entry.stacks,
    default: entry.default,
    commit: entry.commit,
    autoInstall: entry.autoInstall,
  };
}

export function declineOffer(session, offer) {
  upsertKitEntry(session, { ...entryFields(offer), autoInstall: false });
}

export function removeSkill(session, { name, catalog }) {
  const owned = session.manifest.thirdPartyGet(name);
  const base = catalog.find((entry) => entry.name === name);
  if (!owned && !base && successorOf(catalog, name) === undefined) {
    throw new InstallerError(
      "SKILL_NOT_INSTALLED",
      `${name} is not a kit-installed skill`,
    );
  }
  if (owned) removeInstalled(session, owned);
  if (base)
    upsertKitEntry(session, { ...entryFields(base), autoInstall: false });
  const successor = successorOf(catalog, name);
  if (successor !== undefined) {
    upsertKitEntry(session, { ...entryFields(successor), autoInstall: false });
  }
  return { installed: owned !== undefined && owned !== null };
}
