import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { assertEnginePermissions } from "./confine.mjs";
import { plainProblem } from "../../payload/core/lib/safe-path.mjs";
import { detectHarnesses, findGitRoot } from "./detect.mjs";
import {
  currentVersion,
  describeDrift,
  isVouched,
  listWorkspaces,
  requireEngine,
  verifyVersion,
  versionFolders,
  vouchedHashes,
} from "./engine.mjs";
import { engineLocationWarnings } from "./engine-location.mjs";
import {
  CORE_REL,
  copyIsClean,
  skillFolders,
  listSkillNames,
  listTree,
  matchesPayload,
} from "./links.mjs";
import { exposedCopy, gateOf, isBarred, linkedParent } from "./skill-gate.mjs";
import { copiedExpectation } from "./skill-mirror.mjs";
import { GATED_SKILLS } from "../../payload/core/lib/state/program-consent.mjs";
import { readLockKey } from "../../payload/core/lib/lock-verify.mjs";
import {
  LOCK_REL,
  createManifest,
  effectiveKit,
  emptyLock,
  permissionsSetting,
  readLock,
  sha256,
} from "./manifest.mjs";
import {
  detectStacks,
  loadCatalog,
  pendingOffers,
  programIsAllowed,
} from "./skills.mjs";
import { permissionsHealth } from "./permissions.mjs";
import { statusLineHealth } from "./statusline.mjs";
import { claudeLink, skillRoot } from "./lock-guard.mjs";
import {
  frontmatterProblem,
  stripFrontmatterKeys,
} from "./program-frontmatter.mjs";
import { findChildRepos } from "./detect.mjs";
import { trustedEngineDirs } from "../../payload/core/lib/workspace-trust.mjs";
import { kitSafetyProblems } from "./kit-safety.mjs";
import { trustVerdict } from "../../payload/core/lib/workspace-root.mjs";
import { isSealed, unsealedInputs } from "./surface.mjs";
import { readConnectors } from "../../payload/core/lib/compiler/settings/connectors.mjs";
import {
  hasFailure,
  runWorkspaceChecks,
} from "../../payload/core/lib/doctor/index.mjs";
import {
  MIN_ON_FAILURE_VERSION,
  detectClaudeVersion,
  supportsOnFailure,
} from "../../payload/core/lib/doctor/claude-version.mjs";
import { canonicalPath } from "../../payload/core/lib/canonical-path.mjs";
import { oneLine } from "../../payload/core/lib/doctor/message.mjs";
import { loadRoles } from "../../payload/core/lib/compiler/roles.mjs";

function checkVouched(add, { dir, id, packageRoot }) {
  if (isVouched(dir, id, vouchedHashes(packageRoot))) {
    add("engine-vouched", "ok", `${id} is a known release`);
    return;
  }
  add(
    "engine-vouched",
    "fail",
    `${id} is not vouched by this release and hooks would run it; run mca init from the release you trust; if you upgraded with a newer release, run mca doctor from that release`,
  );
}

function checkEngine(add, { engineHome, homedir, packageRoot }) {
  let dir;
  try {
    dir = requireEngine({ engineHome, homedir });
  } catch (error) {
    add("engine", "fail", `${error.message} [${error.code}]`);
    return null;
  }
  const id = currentVersion(dir);
  if (id === null) {
    add("engine", "fail", `${dir} has no current version`);
    return null;
  }
  add("engine", "ok", `${dir} version ${id}`);
  for (const warning of engineLocationWarnings(dir, { homedir })) {
    add("engine-location", "warn", warning);
  }
  try {
    assertEnginePermissions(dir);
    for (const folder of versionFolders(dir)) assertEnginePermissions(folder);
    add(
      "engine-permissions",
      "ok",
      "engine and versions owned by you, not group or world writable",
    );
  } catch (error) {
    add("engine-permissions", "fail", `${error.message} [${error.code}]`);
  }
  let drift;
  try {
    drift = verifyVersion(dir, id);
  } catch (error) {
    add("engine-drift", "fail", `cannot read version ${id}: ${error.message}`);
    checkVouched(add, { dir, id, packageRoot });
    return { dir, id, unreadable: true };
  }
  if (drift.clean) add("engine-drift", "ok", "kit files are unchanged");
  else {
    add(
      "engine-drift",
      "fail",
      `hand edits inside the engine: ${describeDrift(drift).join(", ")}`,
    );
  }
  checkVouched(add, { dir, id, packageRoot });
  return { dir, id };
}

function checkLock(add, ws, dir) {
  try {
    const lock = readLock(ws, { key: dir === null ? null : readLockKey(dir) });
    const present = existsSync(join(ws, LOCK_REL));
    add(
      "lock-signature",
      "ok",
      present
        ? "install record signed by this kit folder's key"
        : "no install record yet",
    );
    return lock;
  } catch (error) {
    const known = ["LOCK_UNTRUSTED", "LOCK_KEY_INVALID", "LOCK_SYMLINK"];
    if (!known.includes(error.code)) throw error;
    add("lock-signature", "fail", `${error.message} [${error.code}]`);
    return emptyLock();
  }
}

function trustedLockOrEmpty(ws, dir) {
  try {
    return readLock(ws, { key: dir === null ? null : readLockKey(dir) });
  } catch {
    return emptyLock();
  }
}

function checkInputs(add, ws, lock) {
  try {
    const { inputs, unsealed } = unsealedInputs(ws, lock.inputs ?? {});
    const total = Object.keys(inputs).length;
    if (unsealed.length === 0) {
      add(
        "inputs-sealed",
        "ok",
        `folder settings reviewed at the last init: ${total}`,
      );
      return;
    }
    const reviewed = existsSync(join(ws, LOCK_REL));
    add(
      "inputs-sealed",
      reviewed ? "fail" : "warn",
      `changed or never reviewed since the last init: ${unsealed.join(", ")}; hooks run guard-only until you run mca init to review them`,
    );
  } catch (error) {
    if (!error.code) throw error;
    add("inputs-sealed", "fail", `${error.message} [${error.code}]`);
  }
}

function checkSkillFolders(add, ws, kit, lock) {
  const paths = [
    ...lock.entries.map((entry) => entry.path),
    ...lock.thirdParty.flatMap((owned) => owned.files),
  ];
  for (const rel of skillFolders(kit, paths)) {
    const problem = plainProblem(ws, rel, { kind: "folder" });
    if (problem === null) continue;
    add("skill-folders", "fail", `${problem.message} [${problem.code}]`);
  }
}

function realOrNull(path) {
  try {
    return canonicalPath(path);
  } catch {
    return null;
  }
}

function checkCore(add, ws, engine, lock) {
  const abs = join(ws, CORE_REL);
  const expected = join(engine.dir, "current", "payload", "core");
  const stat = lstatSync(abs, { throwIfNoEntry: false });
  if (stat === undefined) {
    add("core", "fail", `${CORE_REL} is missing; run mca init`);
    return;
  }
  const recorded = lock.entries.find((entry) => entry.path === CORE_REL);
  const genuine = stat.isSymbolicLink()
    ? realOrNull(abs) === realOrNull(expected)
    : stat.isDirectory() &&
      (matchesPayload(abs, expected) ||
        (recorded?.mode === "copied" && copyIsClean(abs, recorded, expected)));
  if (genuine) {
    add("core", "ok", `${CORE_REL} is this kit folder's core`);
    return;
  }
  add(
    "core",
    "fail",
    `${CORE_REL} is not this kit folder's core and hooks would run it; remove it and run mca init --force`,
  );
}

function checkHookTrust(add, ws, homedir) {
  const core = join(ws, CORE_REL);
  const engineDirs = trustedEngineDirs({ env: {}, homedir, coreDir: core });
  const verdict = trustVerdict(ws, { coreDir: core, engineDirs });
  if (verdict.trusted || verdict.reason !== null) return;
  add(
    "hook-trust",
    "warn",
    "hooks run guard-only here; set MCA_ENGINE_HOME where your app starts",
  );
}

function offerMessage(ws, entry, what) {
  const dest = skillRoot(entry.name);
  if (lstatSync(join(ws, dest), { throwIfNoEntry: false }) === undefined) {
    return `${entry.name} ${what}; run mca update`;
  }
  return `${entry.name} ${what}: ${dest} exists and the kit did not install it; run mca update to re-record it when it matches the pinned files, otherwise move it aside, or run mca skills remove ${entry.name} to keep yours`;
}

function checkSkillOffers(add, { ws, root, lock }) {
  const kit = effectiveKit(ws, root);
  let pending;
  try {
    pending = pendingOffers({
      payloadRoot: root,
      kit,
      manifest: createManifest(lock),
      trusted: isSealed(ws, lock.inputs ?? {}),
      stacks: detectStacks(ws, findChildRepos(ws)),
    });
  } catch (error) {
    if (!error.code) throw error;
    add("default-skills", "fail", `${error.message} [${error.code}]`);
    return;
  }
  reportOffers(add, {
    id: "default-skills",
    offers: pending.filter((entry) => entry.kind === "default"),
    okMessage: "every default skill is installed or turned off",
    warn: (entry) =>
      offerMessage(ws, entry, "is a default skill and not installed"),
  });
  reportOffers(add, {
    id: "stack-skills",
    offers: pending.filter((entry) => entry.kind === "stack"),
    okMessage: "every skill for your stack is installed or turned off",
    warn: (entry) =>
      offerMessage(ws, entry, "fits your stack and is not installed"),
  });
}

function programPresent(ws, name, program) {
  return program.some(
    (prefix) =>
      lstatSync(join(ws, skillRoot(name), ...prefix.split("/")), {
        throwIfNoEntry: false,
      }) !== undefined,
  );
}

function skillFileState(ws, name, base) {
  const keys = base.programFrontmatter ?? [];
  if (keys.length === 0) return { registered: false, problem: null };
  try {
    const current = readFileSync(join(ws, skillRoot(name), "SKILL.md"));
    return {
      registered: stripFrontmatterKeys(current, keys) !== current,
      problem: frontmatterProblem(current, keys),
    };
  } catch {
    return { registered: false, problem: null };
  }
}

function checkSkillPrograms(add, { ws, root, lock, engineDir, exposed }) {
  let catalog;
  try {
    catalog = loadCatalog(root, effectiveKit(ws, root));
  } catch (error) {
    if (!error.code) throw error;
    return;
  }
  for (const owned of lock.thirdParty) {
    const base = catalog.find((e) => e.name === owned.name);
    const program = base?.program ?? [];
    if (program.length === 0) continue;
    const allowed = programIsAllowed(ws, owned.name, engineDir);
    const present = programPresent(ws, owned.name, program);
    const id = `${owned.name}-program`;
    const file = skillFileState(ws, owned.name, base);
    if (!allowed && file.problem !== null) {
      add(
        id,
        "warn",
        `${owned.name}: consent is not allowed and SKILL.md cannot be checked for a hook (${file.problem}); the kit leaves it alone, check it by hand`,
      );
      continue;
    }
    if (!allowed && file.registered) {
      add(
        id,
        "warn",
        `${owned.name}: its hook is registered but consent is not allowed; run mca update to remove it`,
      );
      continue;
    }
    if (allowed && !present) {
      add(
        id,
        "warn",
        `${owned.name}: consent is allowed but its program is not installed; run mca update`,
      );
    } else if (!allowed && present) {
      add(
        id,
        "warn",
        `${owned.name}: its program is installed but consent is not allowed; run mca update to remove it`,
      );
    } else if (allowed) {
      add(
        id,
        "ok",
        `${owned.name}: consent is allowed and its program is installed`,
      );
    } else if (!exposed.has(owned.name)) {
      add(
        id,
        "ok",
        `${owned.name}: consent is not allowed and its program is withheld`,
      );
    }
  }
}

function engineOrNull({ engineHome, homedir }) {
  try {
    return requireEngine({ engineHome, homedir });
  } catch {
    return null;
  }
}

function exposureFix(ws, { name, link, found }, lock) {
  const parent = linkedParent(ws, link);
  if (parent !== undefined) {
    return `${parent} is a link the kit will not write through: delete ${found} in ${link} yourself, or replace the link with a real folder and run mca update`;
  }
  const owned = lock.thirdParty.find((item) => item.name === name);
  if (owned?.files.includes(link)) return "run mca update";
  return `run mca update, and if this stays, delete or move ${link} yourself`;
}

function checkExposedCopies(add, { ws, packageRoot, lock, engineDir }) {
  const exposed = new Set();
  const payloadRoot = join(packageRoot, "payload");
  for (const name of GATED_SKILLS) {
    const copy = exposedCopy({ workspace: ws, payloadRoot, name, engineDir });
    if (copy === null) continue;
    exposed.add(name);
    add(
      `${name}-program`,
      "warn",
      `${name}: ${copy.link} holds ${copy.found} while consent is not allowed, so Claude Code can run it; ${exposureFix(ws, { name, ...copy }, lock)}`,
    );
  }
  return exposed;
}

function isRecordedFile(abs, digest) {
  return (
    lstatSync(abs, { throwIfNoEntry: false })?.isFile() === true &&
    sha256(readFileSync(abs)) === digest
  );
}

function agentsDrift(ws, owned) {
  return Object.entries(owned.hashes ?? {})
    .filter(([path, digest]) => !isRecordedFile(join(ws, path), digest))
    .map(([path]) => path);
}

function reinstall(name) {
  return `run mca skills add ${name} --force (needs network; your version moves to .agents/.removed)`;
}

function copyDiff(abs, expected) {
  const found = new Map(listTree(abs).map((file) => [file.rel, file]));
  const missing = [...expected.keys()].filter((rel) => !found.has(rel));
  const changed = [...expected].filter(([rel, digest]) => {
    const file = found.get(rel);
    if (file === undefined) return false;
    return file.link !== undefined || !isRecordedFile(file.abs, digest);
  });
  const added = [...found.keys()].filter((rel) => !expected.has(rel));
  const edited = [...changed.map(([rel]) => rel), ...added];
  return { missing, edited };
}

function described({ missing, edited }) {
  const parts = [
    ["missing", missing],
    ["changed or added", edited],
  ];
  return parts
    .filter(([, files]) => files.length > 0)
    .map(([label, files]) => `${label}: ${files.slice(0, 3).join(", ")}`)
    .join("; ");
}

function claudeSideFix(ws, owned, { engineDir, edited = false }) {
  const link = claudeLink(owned.name);
  const present = lstatSync(join(ws, link), { throwIfNoEntry: false });
  const foreign = present !== undefined && !owned.files.includes(link);
  const [drifted] = agentsDrift(ws, owned);
  const aside = foreign ? `move ${link} aside, then ` : "";
  if (drifted !== undefined) {
    return `${drifted} differs from the install record; ${aside}${reinstall(owned.name)}`;
  }
  if (foreign) return `${aside}run mca upgrade`;
  if (
    owned.program === "installed" &&
    !programIsAllowed(ws, owned.name, engineDir)
  ) {
    return "run mca update";
  }
  return edited
    ? "run mca upgrade --force (your copy moves to .agents/.removed)"
    : "run mca upgrade";
}

function checkClaudeSide(add, { ws, root, lock, engineDir, exposed }) {
  const enabled = effectiveKit(ws, root).harnesses?.claude?.enabled === true;
  for (const owned of lock.thirdParty) {
    if (exposed.has(owned.name)) continue;
    const link = claudeLink(owned.name);
    const abs = join(ws, link);
    const stat = lstatSync(abs, { throwIfNoEntry: false });
    const copied = stat?.isDirectory() === true;
    if (!enabled && !(copied && owned.files.includes(link))) continue;
    if (!existsSync(join(ws, skillRoot(owned.name), "SKILL.md"))) continue;
    const warn = (message) =>
      add("third-party", "warn", `${owned.name}: ${message}`);
    const gate = isBarred(ws, owned.name, engineDir)
      ? gateOf(root, owned.name)
      : null;
    const diff = copied
      ? copyDiff(abs, copiedExpectation(owned, gate))
      : { missing: [], edited: [] };
    const edited = copied
      ? diff.edited.length > 0
      : stat !== undefined && !stat.isSymbolicLink();
    if (enabled && !existsSync(join(abs, "SKILL.md"))) {
      warn(
        `Claude Code does not see it (${link} has no SKILL.md); ${claudeSideFix(ws, owned, { engineDir, edited })}`,
      );
      continue;
    }
    if (diff.missing.length + diff.edited.length === 0) continue;
    warn(
      `${link} differs from the install record (${described(diff)}); ${claudeSideFix(ws, owned, { engineDir, edited })}`,
    );
  }
}

function reportOffers(add, { id, offers, okMessage, warn }) {
  if (offers.length === 0) {
    add(id, "ok", okMessage);
    return;
  }
  for (const entry of offers) add(id, "warn", warn(entry));
}

const CHECK_MARKS = { ok: "done", warn: "warn", fail: "fail" };

export function checkRows(checks) {
  return checks.map(({ id, status, message }) => ({
    mark: CHECK_MARKS[status] ?? "note",
    label: id,
    values: [message],
  }));
}

export async function runDoctor({
  workspace,
  engineHome,
  homedir,
  pathOptions = {},
  packageRoot,
  env,
  spawn,
}) {
  const checks = [];
  const add = (id, status, message) =>
    checks.push({ id, status, message: oneLine(message) });
  const ws = canonicalPath(workspace);
  for (const problem of kitSafetyProblems(ws)) {
    add(
      problem.id,
      problem.warn ? "warn" : "fail",
      `${problem.message} [${problem.code}]`,
    );
  }
  const known = engineOrNull({ engineHome, homedir });
  const exposed = checkExposedCopies(add, {
    ws,
    packageRoot,
    lock: trustedLockOrEmpty(ws, known),
    engineDir: known,
  });
  if (hasFailure(checks)) return { ok: false, checks };
  const engine = checkEngine(add, { engineHome, homedir, packageRoot });
  const lock = checkLock(add, ws, engine ? engine.dir : null);
  const readable = engine !== null && engine.unreadable !== true;
  const root = readable ? join(engine.dir, "current", "payload") : null;
  checkInputs(add, ws, lock);
  if (engine) {
    const registered = listWorkspaces({ engineHome: engine.dir, homedir });
    add(
      "registry",
      registered.includes(ws) ? "ok" : "warn",
      registered.includes(ws)
        ? "registered in the kit folder"
        : "not registered; run mca init",
    );
    if (registered.includes(ws)) checkHookTrust(add, ws, homedir);
  }
  if (engine) checkCore(add, ws, engine, lock);
  const gitRoot = findGitRoot(ws);
  if (gitRoot === null)
    add("git", "ok", "workspace is outside any git work tree");
  else add("git", "fail", `workspace is inside the git work tree ${gitRoot}`);
  const detection = detectHarnesses(ws, pathOptions);
  const found = Object.entries(detection.harnesses)
    .map(
      ([id, info]) =>
        `${id}: ${info.detected ? info.signals.join(", ") : "not detected"}`,
    )
    .join("; ");
  add("harnesses", "ok", found);
  if (detection.unsupported.length > 0) {
    add(
      "harnesses-unsupported",
      "warn",
      `not supported in v1: ${detection.unsupported.join(", ")}`,
    );
  }
  const claudeVersion = root ? detectClaudeVersion(pathOptions) : null;
  if (root) {
    checks.push(
      ...(await runWorkspaceChecks({
        ws,
        kit: effectiveKit(ws, root),
        lock,
        homedir,
        currentVersion: engine.id,
        claudeVersion: () => claudeVersion,
        env,
        spawn,
      })),
    );
  }
  for (const owned of lock.thirdParty) {
    if (!existsSync(join(ws, ".agents", "skills", owned.name, "SKILL.md")))
      add(
        "third-party",
        "warn",
        `${owned.name} is recorded but its files are missing; ${reinstall(owned.name)}`,
      );
  }
  if (root) {
    checkSkillFolders(add, ws, effectiveKit(ws, root), lock);
    checkClaudeSide(add, { ws, root, lock, engineDir: engine.dir, exposed });
  }
  if (root) checkSkillOffers(add, { ws, root, lock });
  if (root) {
    checkSkillPrograms(add, {
      ws,
      root,
      lock,
      engineDir: engine.dir,
      exposed,
    });
  }
  if (root) {
    for (const item of permissionsHealth({
      ws,
      root,
      lock,
      platform: pathOptions.platform,
    })) {
      add("permissions", item.status, item.message);
    }
    const kit = effectiveKit(ws, root);
    const statusLine = statusLineHealth({
      workspace: ws,
      lock,
      enabled: kit.harnesses?.claude?.enabled === true,
    });
    if (statusLine) add("statusline", statusLine.status, statusLine.message);
    if (
      permissionsSetting(kit) === "on" &&
      kit.harnesses?.claude?.enabled === true &&
      claudeVersion !== null &&
      !supportsOnFailure(claudeVersion)
    ) {
      add(
        "permissions",
        "warn",
        `Claude Code ${claudeVersion} is older than ${MIN_ON_FAILURE_VERSION}; if the guard times out, an allowed command runs unchecked; update Claude Code`,
      );
    }
  }
  return { ok: !hasFailure(checks), checks };
}

export function runStatus({ workspace, engineHome, homedir }) {
  const ws = canonicalPath(workspace);
  let lock = emptyLock();
  const status = {
    workspace: ws,
    engine: null,
    version: null,
    installed: null,
  };
  try {
    const dir = requireEngine({ engineHome, homedir });
    status.engine = dir;
    status.version = currentVersion(dir);
    lock = readLock(ws, { key: readLockKey(dir) });
    status.installed = lock.engineVersion;
    const kit = effectiveKit(ws, join(dir, "current", "payload"));
    status.harnesses = Object.entries(kit.harnesses ?? {})
      .filter(([, h]) => h.enabled === true)
      .map(([id]) => id);
    status.connectors = readConnectors(kit).map(
      (item) => `${item.name}: ${item.enabled ? "on" : "off"}`,
    );
    status.registered = listWorkspaces({ engineHome: dir, homedir }).includes(
      ws,
    );
  } catch (error) {
    status.problem = `${error.message}${error.code ? ` [${error.code}]` : ""}`;
  }
  status.links = lock.entries.filter(
    (e) => e.mode === "linked" || e.mode === "copied",
  ).length;
  status.skills = lock.thirdParty.map(
    (s) => `${s.name}@${s.commit.slice(0, 8)}`,
  );
  status.upToDate =
    status.version !== null && status.version === lock.engineVersion;
  return status;
}

const TIER_ORDER = ["deep", "standard", "fast"];

function countRoles(coreDir, workspace) {
  try {
    return loadRoles(coreDir, workspace).length;
  } catch {
    const dir = join(coreDir, "roles");
    if (!existsSync(dir)) return 0;
    return readdirSync(dir).filter((file) => file.endsWith(".md")).length;
  }
}

export function collectBannerInfo({
  workspace,
  payloadRoot,
  kit,
  version,
  enginePath,
  homedir,
  thirdParty,
}) {
  const harnesses = Object.entries(kit.harnesses ?? {})
    .filter(([, harness]) => harness.enabled === true)
    .map(([id]) => id);
  const models = harnesses
    .filter((id) => kit.tiers?.[id] !== undefined)
    .map((id) => ({
      harness: id,
      values: TIER_ORDER.map((tier) => kit.tiers[id][tier] || "-"),
    }));
  return {
    version,
    enginePath,
    home: homedir,
    harnesses,
    roles: countRoles(join(payloadRoot, "core"), workspace),
    skills: listSkillNames(payloadRoot).length,
    extra: thirdParty,
    models,
  };
}
