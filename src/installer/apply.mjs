import { spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from "node:fs";
import { homedir as osHomedir } from "node:os";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { createBackups, moveAside } from "./backup.mjs";
import { createConfinement, InstallerError, requirePlain } from "./confine.mjs";
import { isInside } from "../../payload/core/lib/hooks/paths.mjs";
import { findChildRepos } from "./detect.mjs";
import {
  assertCurrentVouched,
  currentVersion,
  installVersion,
  registerWorkspace,
  requireEngine,
  vouchedHashes,
} from "./engine.mjs";
import {
  getPath,
  isEmptyObject,
  manualSnippet,
  parseJsonObject,
  renderJson,
} from "./json-merge.mjs";
import { sealLock } from "./lock-seal.mjs";
import { readLockKey } from "../../payload/core/lib/lock-verify.mjs";
import {
  CORE_REL,
  assertCoreOwned,
  foreignDetail,
  classifyLink,
  copyTree,
  inspectSpecs,
  linkSpecs,
  listSkillNames,
  listTree,
  payloadSource,
  skillFolders,
  treeHash,
} from "./links.mjs";
import { clearStaging, releaseMirror, syncMirror } from "./skill-mirror.mjs";
import {
  BLOCK_FILES,
  KIT_REL,
  LOCK_REL,
  PERMISSIONS_SETTING,
  createManifest,
  applyHarnessOverride,
  effectiveKit,
  loadDefaults,
  loadLock,
  permissionsSetting,
  readKitConfig,
  recordPermissions,
  relativeEngineHome,
  sha256,
  workspaceEngineHome,
} from "./manifest.mjs";
import { migrateKitConfig } from "./kit-migrate.mjs";
import { syncStatusLine } from "./statusline.mjs";
import { removeJsonKey } from "./json-text.mjs";
import { plainSteps } from "./steps.mjs";
import { extractBlock } from "./md-block.mjs";
import { withCurrentMarkers } from "../../payload/core/lib/compiler/managed-block.mjs";
import { removeFile, ruleMarks } from "./plugin-unwire.mjs";
import { retireRenamed } from "./rename-migration.mjs";
import {
  hashInput,
  isSealed,
  readFolderInputs,
  unsealedInputs,
} from "./surface.mjs";
import {
  configDocuments,
  hookScripts,
  antigravityHooksRel,
  isEmptyDocument,
  isKitOnlyHooks,
  withoutHelpers,
  mergeDocument,
} from "./config.mjs";
import { readConnectors } from "../../payload/core/lib/compiler/settings/connectors.mjs";
import { planSync } from "../../payload/core/lib/compiler/sync.mjs";
import { compilePlugins } from "../../payload/core/lib/plugins/compile.mjs";
import { parseFrontmatter } from "../../payload/core/lib/frontmatter.mjs";
import { generatedBy } from "../../payload/core/lib/compiler/targets/shared.mjs";
import { renameRetry } from "../../payload/core/lib/fs-retry.mjs";
import { canonicalPath } from "../../payload/core/lib/canonical-path.mjs";

export function createReport() {
  const report = {
    changes: [],
    skipped: [],
    conflicts: [],
    notices: [],
    snippets: [],
    attention: false,
    change(action, path, detail) {
      report.changes.push({ action, path, detail });
    },
    changeOnce(action, path, detail) {
      const listed = report.changes.find((item) => item.path === path);
      if (listed === undefined) return report.change(action, path, detail);
      if (listed.action !== "create") listed.action = action;
      listed.detail = detail ?? listed.detail;
    },
    skip(path, reason, refused = false) {
      report.skipped.push({ path, reason });
      if (refused) report.attention = true;
    },
    conflict(path, newPath) {
      report.conflicts.push({ path, newPath });
    },
    notice(message) {
      report.notices.push(message);
    },
    snippet(path, text) {
      report.snippets.push({ path, text });
    },
  };
  return report;
}

export function openSession({
  workspace,
  engineHome,
  homedir = osHomedir(),
  now = Date.now,
  options = {},
  engineDir,
  recoverLock = false,
  vouched,
}) {
  const ws = canonicalPath(workspace);
  const dir =
    engineDir ?? requireEngine({ engineHome, homedir, workspace: ws });
  const key = readLockKey(dir);
  const { lock, discarded } = loadLock(ws, { key, recover: recoverLock });
  const repos = findChildRepos(ws);
  const confinement = createConfinement({
    workspace: ws,
    engine: dir,
    childRepos: repos,
  });
  const manifest = createManifest(lock);
  const report = createReport();
  if (discarded) {
    report.notice(
      "ignored an install record this kit did not write; rebuilding it",
    );
  }
  return {
    ws,
    engineDir: dir,
    engineRoot: confinement.engineRoot,
    engineVersion: currentVersion(dir),
    payloadRoot: join(confinement.engineRoot, "current", "payload"),
    repos,
    confinement,
    vouched,
    locked: confinement.workspaceOnly,
    manifest,
    backups: createBackups({ confinement, manifest, now }),
    options,
    now,
    homedir,
    report,
    seal(body) {
      if (key === null) {
        throw new InstallerError(
          "LOCK_KEY_MISSING",
          `${dir} has no lock key; run mca init to create it`,
        );
      }
      return sealLock(body, { key, workspace: ws });
    },
  };
}

export function sessionKit(session) {
  return effectiveKit(session.ws, session.payloadRoot);
}

export function writeKitConfig(session, config) {
  const { ws, manifest } = session;
  const keepSealed =
    hashInput(ws, KIT_REL) === null || isSealed(ws, manifest.inputs);
  session.confinement.writeFile(KIT_REL, renderJson(config));
  if (keepSealed) manifest.setInput(KIT_REL, hashInput(ws, KIT_REL));
}

export function writeKitSetting(session, config) {
  const { ws, manifest } = session;
  const text = renderJson(config);
  manifest.setSetting(PERMISSIONS_SETTING, permissionsSetting(config));
  if (hashInput(ws, KIT_REL) === null || isSealed(ws, manifest.inputs)) {
    manifest.setInput(KIT_REL, sha256(text));
    journalLock(session);
  }
  session.confinement.writeFile(KIT_REL, text);
}

function withoutDefaults(config) {
  const next = {};
  for (const [key, value] of Object.entries(config)) {
    if (key !== "permissions") {
      next[key] = value;
      continue;
    }
    const rest = Object.fromEntries(
      Object.entries(value).filter(([name]) => name !== "defaults"),
    );
    if (Object.keys(rest).length > 0) next[key] = rest;
  }
  return next;
}

function kitTextWithoutDefaults(ws, config) {
  const rest = withoutDefaults(config);
  const raw = readFileSync(join(ws, KIT_REL), "utf8");
  const text = removeJsonKey(raw, ["permissions", "defaults"], rest);
  return text ?? renderJson(rest);
}

export function releaseKitSetting(session) {
  const { ws, manifest, report } = session;
  const recorded = manifest.settings[PERMISSIONS_SETTING];
  if (recorded === undefined) return false;
  const config = readKitConfig(ws);
  if (config === null || permissionsSetting(config) !== recorded) {
    manifest.removeSetting(PERMISSIONS_SETTING);
    return false;
  }
  const text = kitTextWithoutDefaults(ws, config);
  if (isSealed(ws, manifest.inputs)) {
    manifest.setInput(KIT_REL, sha256(text));
    journalLock(session);
  }
  session.confinement.writeFile(KIT_REL, text);
  manifest.removeSetting(PERMISSIONS_SETTING);
  report.change("update", KIT_REL, `permissions.defaults ${recorded} removed`);
  return true;
}

function dropKitSetting(session, config) {
  const { ws, manifest, report } = session;
  const text = kitTextWithoutDefaults(ws, config);
  if (isSealed(ws, manifest.inputs)) {
    manifest.setInput(KIT_REL, sha256(text));
    journalLock(session);
  }
  session.confinement.writeFile(KIT_REL, text);
  report.change("update", KIT_REL, "permissions.defaults on removed");
  return withoutDefaults(config);
}

function sameRealPath(a, b) {
  try {
    return canonicalPath(a) === canonicalPath(b);
  } catch {
    return false;
  }
}

function ensureDir(session, rel) {
  if (existsSync(join(session.ws, rel))) return;
  session.confinement.mkdir(rel);
  session.report.change("mkdir", rel);
}

function migrateKit(session, current) {
  const { config, changed, kept } = migrateKitConfig(current);
  if (changed.length > 0) {
    writeKitConfig(session, config);
    session.report.change("update", KIT_REL, changed.join(", "));
  }
  for (const { path, note } of kept) {
    session.report.notice(`kit.json ${path} is hand-edited and kept; ${note}`);
  }
}

export function seedWorkspace(session, { engineExplicit, harnessOverride }) {
  const { ws, confinement, report, payloadRoot } = session;
  const seedRoot = join(payloadRoot, "workspace");
  for (const file of listTree(seedRoot)) {
    const dest = `.agents/${file.rel}`;
    if (file.link !== undefined || existsSync(join(ws, dest))) continue;
    confinement.writeFile(dest, readFileSync(file.abs));
    report.change("seed", dest);
  }
  const home = relativeEngineHome(ws, session.engineRoot);
  let current = readKitConfig(ws);
  if (current === null) {
    const seed = loadDefaults(payloadRoot);
    seed.engine = { ...seed.engine, home };
    seed.workspace = { ...seed.workspace, repos: session.repos };
    applyHarnessOverride(seed, harnessOverride);
    if (recordPermissions(seed, session.options.permissions)) {
      writeKitSetting(session, seed);
    } else {
      writeKitConfig(session, seed);
    }
    report.change("create", KIT_REL);
  } else {
    const recorded = workspaceEngineHome(ws, current);
    const same =
      recorded !== null && sameRealPath(recorded, session.engineRoot);
    if (!same && (recorded === null || engineExplicit)) {
      current.engine = { ...current.engine, home };
      writeKitConfig(session, current);
      report.change("update", KIT_REL, "engine.home");
    }
    if (
      session.options.dropPermissions === true &&
      permissionsSetting(current) === "on"
    ) {
      current = dropKitSetting(session, current);
    } else if (recordPermissions(current, session.options.permissions)) {
      writeKitSetting(session, current);
      report.change(
        "update",
        KIT_REL,
        `permissions.defaults ${session.options.permissions}`,
      );
    }
    migrateKit(session, current);
    if (harnessOverride) {
      report.notice(
        "--harness ignored: kit.json already exists; edit harnesses there",
      );
    }
  }
  const kit = sessionKit(session);
  for (const folder of kit.state?.folders ?? []) {
    if (typeof folder !== "string" || folder === "") {
      throw new InstallerError("KIT_INVALID", "kit.json state.folders entry");
    }
    ensureDir(session, `.agents/${folder}`);
  }
  ensureDir(session, ".agents/memory");
}

function assertSkillFolders(session, kit) {
  const paths = [
    ...session.manifest.list().map((entry) => entry.path),
    ...session.manifest.thirdPartyList().flatMap((owned) => owned.files),
  ];
  for (const rel of skillFolders(kit, paths)) {
    requirePlain(session.ws, rel, { kind: "folder" });
  }
}

function copySource(session, item) {
  if (!item.needs) return item.target;
  const source = canonicalPath(item.target);
  const shipped = payloadSource(session.engineRoot, item.needs);
  if (!sameRealPath(source, shipped)) {
    requirePlain(session.ws, item.needs, { kind: "folder" });
  }
  return source;
}

function applyLink(session, item, blocked) {
  const { confinement, manifest, report } = session;
  if (item.needs && blocked.has(item.needs)) {
    report.skip(item.rel, `${item.needs} was skipped`);
    blocked.add(item.rel);
    return;
  }
  if (item.state === "foreign") {
    report.skip(item.rel, foreignDetail(item.rel), true);
    blocked.add(item.rel);
    return;
  }
  const entry = manifest.get(item.rel);
  if (!item.copy) {
    if (item.state === "copy-edited") {
      report.skip(item.rel, "locally edited copy kept; remove it to link");
      blocked.add(item.rel);
      return;
    }
    if (item.state !== "ok") {
      if (item.state !== "absent") confinement.remove(item.rel);
      confinement.symlink(item.expected, item.rel);
      report.change("link", item.rel, item.expected);
    }
    manifest.upsert({ path: item.rel, mode: "linked", target: item.expected });
    return;
  }
  const source = copySource(session, item);
  const hash = treeHash(source);
  if (item.state === "copy-edited") {
    copyTree(confinement, source, `.agents/.upgrade/${item.rel}.new`);
    report.conflict(item.rel, `.agents/.upgrade/${item.rel}.new`);
    return;
  }
  if (item.state === "copy-clean" && entry?.sha256 === hash) {
    manifest.upsert({ path: item.rel, mode: "copied", sha256: hash });
    return;
  }
  if (item.state !== "absent") confinement.remove(item.rel);
  copyTree(confinement, source, item.rel);
  report.change("copy", item.rel);
  manifest.upsert({ path: item.rel, mode: "copied", sha256: hash });
}

function isFile(abs) {
  return statSync(abs, { throwIfNoEntry: false })?.isFile() === true;
}

function runsFromCore(ws, rel) {
  const script = join(ws, rel);
  if (!isFile(script)) return false;
  return isInside(realpathSync(script), realpathSync(join(ws, CORE_REL)));
}

function missingHookScripts(session) {
  return hookScripts(sessionKit(session)).filter(
    (rel) => !runsFromCore(session.ws, rel),
  );
}

function assertHookScripts(session) {
  const missing = missingHookScripts(session);
  if (missing.length === 0) return;
  throw new InstallerError(
    "HOOK_TARGET_MISSING",
    `the hooks would call ${missing.join(", ")}, which is not in this workspace; hooks were not written. Run mca init --force to move ${CORE_REL} aside and install the kit's core`,
  );
}

function settleEditedCore(session) {
  const missing = missingHookScripts(session);
  if (missing.length === 0) return;
  if (!session.options.force) {
    throw new InstallerError(
      "CORE_EDITED",
      `${CORE_REL} is an edited copy and lacks ${missing.join(", ")}, which the kit's hooks call; nothing was changed. Undo the edit, or rerun with --force to move it to .agents/.removed and install the kit's core`,
    );
  }
  moveAside(session, CORE_REL, "core");
}

function settleCore(session) {
  const { ws, engineRoot, manifest } = session;
  const [spec] = linkSpecs({
    workspace: ws,
    engineRoot,
    skillNames: [],
    kit: sessionKit(session),
    copy: session.options.copy,
  });
  const items = inspectSpecs([spec], { workspace: ws, engineRoot, manifest });
  assertCoreOwned(items, session.options);
  if (items[0].state === "foreign") moveAside(session, CORE_REL, "core");
  if (items[0].state === "copy-edited") settleEditedCore(session);
}

export function applyLinks(session) {
  const { ws, engineRoot, manifest, report, payloadRoot } = session;
  const kit = sessionKit(session);
  assertSkillFolders(session, kit);
  const specs = linkSpecs({
    workspace: ws,
    engineRoot,
    skillNames: listSkillNames(payloadRoot),
    kit,
    copy: session.options.copy,
  }).map((spec) => ({
    ...spec,
    copy: spec.copy || manifest.get(spec.rel)?.mode === "copied",
  }));
  const blocked = new Set();
  const items = inspectSpecs(specs, { workspace: ws, engineRoot, manifest });
  for (const item of items) {
    if (item.copy && item.state === "absent" && !manifest.get(item.rel)) {
      manifest.upsert({ path: item.rel, mode: "copied", sha256: null });
    }
  }
  if (items.some((item) => !item.copy)) session.confinement.probeSymlink();
  journalLock(session);
  for (const item of items) applyLink(session, item, blocked);
  const wanted = new Set(specs.map((spec) => spec.rel));
  for (const entry of manifest.list()) {
    const retired =
      /^\.(agents|claude)\/skills\/mca-/.test(entry.path) &&
      !wanted.has(entry.path);
    if (!retired) continue;
    const found = classifyLink({
      abs: join(ws, entry.path),
      rel: entry.path,
      expected: entry.target ?? "",
      engineRoot,
      entry,
      source: payloadSource(engineRoot, entry.path),
    });
    if (found.state === "copy-edited") {
      report.conflict(entry.path, null);
    } else if (found.state !== "absent" && found.state !== "foreign") {
      session.locked.remove(entry.path);
      report.change("remove", entry.path, "skill no longer shipped");
    }
    manifest.remove(entry.path);
  }
  retireRenamed(session);
  clearStaging(session);
  for (const owned of manifest.thirdPartyList()) {
    if (session.options.releaseMirrors) releaseMirror(session, owned);
    else syncMirror(session, owned, { announce: true });
  }
}

function isGeneratedPath(path) {
  return (
    BLOCK_FILES.includes(path) ||
    path.startsWith(".claude/agents/") ||
    path.startsWith(".agents/agents/")
  );
}

function digestOf(path, text) {
  if (!BLOCK_FILES.includes(path)) return sha256(text);
  try {
    const block = extractBlock(text);
    return block === null ? null : sha256(block);
  } catch {
    return null;
  }
}

function collectEdited(session) {
  const stash = new Map();
  for (const entry of session.manifest.list()) {
    if (entry.mode !== "created" && entry.mode !== "merged") continue;
    if (!isGeneratedPath(entry.path) || entry.sha256 === null) continue;
    const abs = session.locked.check(entry.path);
    if (!existsSync(abs)) continue;
    const text = readFileSync(abs, "utf8");
    const digest = digestOf(entry.path, text);
    if (digest !== null && digest !== entry.sha256) stash.set(entry.path, text);
  }
  return stash;
}

function runSync(session) {
  const id = assertCurrentVouched(session.engineDir, session.vouched);
  const script = join(
    session.engineRoot,
    "versions",
    id,
    "payload",
    "core",
    "bin",
    "mca.mjs",
  );
  const run = spawnSync(
    process.execPath,
    [script, "sync", "--workspace", session.ws],
    {
      encoding: "utf8",
      cwd: session.ws,
      env: {
        ...process.env,
        HOME: session.homedir,
        USERPROFILE: session.homedir,
      },
    },
  );
  const lines = run.stdout.split("\n").filter(Boolean);
  if (!lines.some((line) => line.startsWith("AGENTS.md block:"))) {
    throw new InstallerError(
      "SYNC_FAILED",
      `sync failed: ${(run.stderr || run.stdout).trim() || "no output"}`,
    );
  }
  return {
    written: lines.filter((l) => l.startsWith("wrote ")).map((l) => l.slice(6)),
    removed: lines
      .filter((l) => l.startsWith("removed "))
      .map((l) => l.slice(8)),
    skipped: lines
      .filter((l) => l.startsWith("skipped "))
      .map((l) => {
        const rest = l.slice(8);
        const at = rest.indexOf(": ");
        return { path: rest.slice(0, at), reason: rest.slice(at + 2) };
      }),
  };
}

export function isGeneratedText(text) {
  try {
    return parseFrontmatter(text).data["generated-by"] === generatedBy;
  } catch {
    return false;
  }
}

function lockedNow({ manifest, options }) {
  return {
    plugins: options.releasePlugins ? [] : manifest.pluginList(),
    entries: manifest.list(),
  };
}

function ownedBy({ plugin }) {
  return plugin === undefined ? {} : { plugin };
}

function journalPluginOutputs(session, planned) {
  for (const file of planned) {
    if (file.plugin === undefined || file.skip) continue;
    if (session.manifest.get(file.path)) continue;
    session.manifest.upsert({
      path: file.path,
      mode: "created",
      sha256: sha256(file.content),
      plugin: file.plugin,
    });
  }
}

function retirePluginOutputs(session, outputs) {
  for (const entry of session.manifest.list()) {
    if (entry.plugin === undefined || outputs.has(entry.path)) continue;
    removeFile(session, entry, pruneEmpty);
  }
}

function recordSkillFiles(session, planned) {
  for (const file of planned) {
    if (file.kind !== "plugin" || file.skip) continue;
    const abs = join(session.ws, file.path);
    if (!existsSync(abs) || !readFileSync(abs).equals(file.content)) continue;
    session.manifest.upsert({
      path: file.path,
      mode: "created",
      sha256: sha256(file.content),
      plugin: file.plugin,
    });
  }
}

function rulesWritten({ file, block, previous, rules }) {
  if (file.path !== "AGENTS.md") return undefined;
  const lf = (text) => text.replaceAll("\r\n", "\n");
  const wrote =
    !file.skip &&
    block !== null &&
    lf(block) === lf(extractBlock(file.content) ?? "");
  return wrote ? ruleMarks(rules) : previous;
}

export function applySync(session) {
  const { ws, manifest, locked, report, backups } = session;
  const kit = sessionKit(session);
  let plan;
  try {
    plan = planSync({
      workspace: ws,
      coreDir: join(session.payloadRoot, "core"),
      kit,
      locked: lockedNow(session),
      homedir: session.homedir,
    });
  } catch (error) {
    throw new InstallerError("SYNC_FAILED", error.message);
  }
  const planned = plan.entries;
  const blocks = planned.filter((file) => file.kind === "block");
  const backupFor = new Map(
    blocks.map((file) => [file.path, backups.ensure(file.path)]),
  );
  const existed = new Set(
    planned.filter((f) => existsSync(join(ws, f.path))).map((f) => f.path),
  );
  const stash = collectEdited(session);
  const journaled = new Set();
  for (const file of blocks) {
    if (manifest.get(file.path)) continue;
    journaled.add(file.path);
    const backup = backupFor.get(file.path);
    manifest.upsert({
      path: file.path,
      mode: backup === null ? "created" : "merged",
      sha256: null,
      backup,
    });
  }
  const helpers = planned.find((file) => file.kind === "helpers" && !file.skip);
  if (
    helpers !== undefined &&
    helpers.content !== helpers.existing &&
    !manifest.get(helpers.path)
  ) {
    journaled.add(helpers.path);
    const own = isKitOnlyHooks(helpers.existing);
    const backup = own ? null : backups.ensure(helpers.path);
    manifest.upsert({
      path: helpers.path,
      mode: backup === null ? "created" : "merged",
      sha256: null,
      backup,
    });
  }
  journalPluginOutputs(session, planned);
  journalLock(session);
  const result = runSync(session);
  for (const path of result.removed) {
    manifest.remove(path);
    report.change("remove", path);
  }
  const conflicted = new Set();
  for (const [path, text] of stash) {
    const next = readFileSync(locked.check(path), "utf8");
    const kept = BLOCK_FILES.includes(path) ? withCurrentMarkers(text) : text;
    if (next === text || next === kept) continue;
    locked.writeFile(path, kept);
    conflicted.add(path);
    if (digestOf(path, next) === manifest.get(path)?.sha256) continue;
    const newPath = `.agents/.upgrade/${path}.new`;
    locked.writeFile(newPath, next);
    report.conflict(path, newPath);
  }
  for (const path of result.written) {
    if (conflicted.has(path)) continue;
    const verb = existed.has(path)
      ? backupFor.get(path)
        ? "merge"
        : "update"
      : "create";
    report.change(verb, path);
  }
  if (result.written.includes(antigravityHooksRel)) {
    journaled.delete(antigravityHooksRel);
  }
  for (const item of result.skipped) {
    report.skip(item.path, item.reason, !item.reason.includes("generated-by"));
  }
  for (const file of planned.filter((item) => item.kind === "agent")) {
    const { path } = file;
    if (file.skip || !existsSync(join(ws, path))) continue;
    const text = readFileSync(join(ws, path), "utf8");
    if (!isGeneratedText(text)) continue;
    const entry = manifest.get(path);
    manifest.upsert({
      path,
      mode: "created",
      sha256: conflicted.has(path) && entry ? entry.sha256 : sha256(text),
      ...ownedBy(file),
    });
  }
  recordSkillFiles(session, planned);
  retirePluginOutputs(
    session,
    new Set([...planned.map((file) => file.path), ...plan.keep]),
  );
  for (const file of blocks) {
    const abs = join(ws, file.path);
    if (!existsSync(abs)) continue;
    if (file.skip && manifest.get(file.path)?.sha256) continue;
    let block;
    try {
      block = extractBlock(readFileSync(abs, "utf8"));
    } catch {
      continue;
    }
    if (block === null) continue;
    const entry = manifest.get(file.path);
    const backup = entry ? entry.backup : backupFor.get(file.path);
    const edited = conflicted.has(file.path);
    const digest = edited && entry ? entry.sha256 : sha256(block);
    journaled.delete(file.path);
    manifest.upsert({
      path: file.path,
      mode: entry?.mode ?? (backup === null ? "created" : "merged"),
      sha256: digest,
      backup,
      pluginRules: rulesWritten({
        file,
        block: edited ? null : block,
        previous: entry?.sha256 === digest ? entry.pluginRules : undefined,
        rules: plan.agentsRules,
      }),
    });
  }
  for (const path of journaled) manifest.remove(path);
  for (const [path] of stash) {
    if (!conflicted.has(path)) {
      locked.remove(`.agents/.upgrade/${path}.new`);
    }
  }
}

function withoutForeign(session, document) {
  const { rel } = document;
  if (!document.servers) return document;
  const abs = join(session.ws, rel);
  const parsed = existsSync(abs)
    ? parseJsonObject(readFileSync(abs, "utf8"))
    : { ok: true, value: {} };
  if (!parsed.ok) return document;
  const owned = session.manifest.get(rel)?.keys ?? [];
  const there = (key) => getPath(parsed.value, key).found;
  const desired = document.desired.filter(([key]) => {
    const theirs =
      document.foreign.has(key) && !owned.includes(key) && there(key);
    if (theirs) {
      session.report.skip(
        rel,
        `${key} is already there and is not the kit's; left as it is`,
        true,
      );
    }
    return !theirs;
  });
  const kept = document.held
    .filter((key) => owned.includes(key) && there(key))
    .map((key) => [key, (current) => current]);
  return { ...document, desired: [...desired, ...kept] };
}

function restoreServers(session, { rel, listed }, entry, merged) {
  const emptied =
    entry?.mode === "merged" &&
    entry.backup !== null &&
    merged.keys.length === 0 &&
    (entry.keys ?? []).length > 0 &&
    entry.keys.every((key) => !listed.includes(key));
  if (!emptied) return false;
  const backup = session.locked.check(entry.backup);
  if (!existsSync(backup)) return false;
  const bytes = readFileSync(backup);
  const original = parseJsonObject(bytes.toString("utf8"));
  if (!original.ok || !isDeepStrictEqual(original.value, merged.value)) {
    return false;
  }
  session.confinement.writeFile(rel, bytes);
  session.locked.remove(entry.backup);
  pruneEmpty(session, entry.backup);
  session.manifest.remove(rel);
  session.report.change("restore", rel, "original content");
  return true;
}

export function mergeJsonFile(session, original) {
  const document = withoutForeign(session, original);
  const { rel } = document;
  const { ws, confinement, manifest, report, backups } = session;
  const abs = join(ws, rel);
  const entry = manifest.get(rel);
  const idle = isEmptyDocument(document);
  if (!existsSync(abs)) {
    if (idle) {
      manifest.remove(rel);
      return;
    }
    const merged = mergeDocument({}, document);
    const text = renderJson(merged.value);
    manifest.upsert({
      path: rel,
      mode: "created",
      sha256: null,
      keys: merged.keys,
      prior: merged.prior,
      items: merged.items,
      declined: merged.declined,
    });
    journalLock(session);
    confinement.writeFile(rel, text);
    report.changeOnce("create", rel);
    manifest.upsert({
      path: rel,
      mode: "created",
      sha256: sha256(text),
      keys: merged.keys,
      prior: merged.prior,
      items: merged.items,
      declined: merged.declined,
    });
    return;
  }
  if (idle && !entry) return;
  const text = readFileSync(abs, "utf8");
  const parsed = parseJsonObject(text);
  if (!parsed.ok) {
    if (!report.skipped.some((item) => item.path === rel)) {
      report.skip(rel, `not plain JSON (${parsed.reason}); left untouched`);
    }
    report.snippet(rel, renderJson(mergeDocument({}, document).value));
    return;
  }
  const fresh = mergeDocument({}, document);
  if (
    !entry &&
    isDeepStrictEqual(withoutHelpers(rel, parsed.value), fresh.value)
  ) {
    manifest.upsert({
      path: rel,
      mode: "created",
      sha256: sha256(text),
      keys: fresh.keys,
      prior: fresh.prior,
    });
    return;
  }
  const merged = mergeDocument(parsed.value, document, entry ?? {});
  if (document.servers && restoreServers(session, document, entry, merged)) {
    return;
  }
  if (merged.manual.length > 0)
    report.snippet(rel, manualSnippet(merged.manual));
  for (const rule of merged.removed) {
    report.notice(`removed kit permission rule from ${rel}: ${rule}`);
  }
  if (entry?.mode === "created" && isEmptyObject(merged.value) && idle) {
    confinement.remove(rel);
    manifest.remove(rel);
    report.change("remove", rel, "no kit entries left");
    return;
  }
  const changed = JSON.stringify(merged.value) !== JSON.stringify(parsed.value);
  let backup = entry ? entry.backup : null;
  let digest = entry?.sha256 ?? sha256(text);
  if (changed) {
    backup = entry ? entry.backup : backups.ensure(rel);
    const next = renderJson(merged.value);
    if (!entry) {
      manifest.upsert({
        path: rel,
        mode: "merged",
        sha256: null,
        keys: merged.keys,
        prior: merged.prior,
        items: merged.items,
        declined: merged.declined,
        backup,
      });
      journalLock(session);
    }
    confinement.writeFile(rel, next);
    digest = sha256(next);
    report.changeOnce("merge", rel, backup ? `backup ${backup}` : undefined);
  }
  manifest.upsert({
    path: rel,
    mode: entry?.mode ?? "merged",
    sha256: digest,
    keys: merged.keys,
    prior: merged.prior,
    items: merged.items,
    declined: merged.declined,
    backup,
    target: entry?.target ?? null,
  });
}

export function applyStatusLine(session) {
  syncStatusLine(session, {
    enabled: sessionKit(session).harnesses?.claude?.enabled === true,
    journal: () => journalLock(session),
  });
}

export function applyConfig(session) {
  assertHookScripts(session);
  const allowRules = session.options.releaseItems
    ? []
    : (session.options.allowRules ?? null);
  const claudeVersion = session.options.claudeVersion ?? null;
  const kit = sessionKit(session);
  const plugins = compilePlugins({
    workspace: session.ws,
    coreDir: join(session.payloadRoot, "core"),
    kit,
    locked: lockedNow(session),
    homedir: session.homedir,
  });
  for (const document of configDocuments(kit, {
    allowRules,
    claudeVersion,
    plugins,
  })) {
    mergeJsonFile(session, document);
  }
  applyStatusLine(session);
}

function lockExisted(session) {
  session.lockExisted ??= existsSync(join(session.ws, LOCK_REL));
  return session.lockExisted;
}

function persistLock(session) {
  const abs = join(session.ws, LOCK_REL);
  const text = session.manifest.serialize(session.seal);
  const stat = lstatSync(abs, { throwIfNoEntry: false });
  if (stat?.isSymbolicLink()) {
    throw new InstallerError("LOCK_SYMLINK", `${abs} is a symlink; refusing`);
  }
  if (stat !== undefined && readFileSync(abs, "utf8") === text) return false;
  const tmp = `${LOCK_REL}.tmp`;
  session.confinement.remove(tmp);
  session.confinement.writeFile(tmp, text, { flag: "wx", mode: 0o600 });
  renameRetry(
    session.confinement.check(tmp),
    session.confinement.check(LOCK_REL, { leaf: "self" }),
  );
  return true;
}

export function journalLock(session) {
  lockExisted(session);
  persistLock(session);
}

export function writeLock(session) {
  const existed = lockExisted(session);
  session.manifest.setEngineVersion(session.engineVersion);
  if (persistLock(session)) {
    session.report.change(existed ? "update" : "create", LOCK_REL);
  }
}

function baseSteps(seedOptions) {
  return [
    ["Settling the core folder", settleCore],
    ["Seeding the workspace files", (s) => seedWorkspace(s, seedOptions)],
    ["Linking the core and skills", applyLinks],
    ["Writing agent files", applySync],
    ["Merging harness settings", applyConfig],
  ];
}

export const INIT_STEP_COUNT = baseSteps({}).length + 2;

export function convergeBase(session, seedOptions = {}) {
  for (const [, run] of baseSteps(seedOptions)) run(session);
}

async function convergeBaseSteps(session, seedOptions, steps, installSkills) {
  for (const [label, run] of baseSteps(seedOptions)) {
    if (run === applySync && installSkills) {
      await installSkills(session, steps);
    }
    await steps.step(label, () => run(session));
  }
}

export function setConnector(session, name, enabled) {
  const config = readKitConfig(session.ws);
  if (config === null) {
    throw new InstallerError("NOT_A_WORKSPACE", "No .agents/kit.json here");
  }
  const kit = sessionKit(session);
  const list = readConnectors(kit);
  const found = list.find((item) => item.name === name);
  if (!found) {
    throw new InstallerError(
      "CONNECTOR_UNKNOWN",
      `Unknown connector ${name}. Known: ${list.map((i) => i.name).join(", ") || "none"}`,
    );
  }
  const next = list.map((item) =>
    item.name === name ? { ...item, enabled } : item,
  );
  assertHookScripts(session);
  if (found.enabled !== enabled || !Array.isArray(config.connectors)) {
    config.connectors = next;
    writeKitConfig(session, config);
    session.report.change(
      "update",
      KIT_REL,
      `connector ${name} ${enabled ? "on" : "off"}`,
    );
  }
  if (unsealedInputs(session.ws, session.manifest.inputs).unsealed.length) {
    session.report.notice(
      "role files were not rewritten: settings in this folder changed since the last mca init",
    );
  } else {
    applySync(session);
  }
  applyConfig(session);
  writeLock(session);
}

export function activatePlugins(session) {
  applySync(session);
  applyConfig(session);
  writeLock(session);
}

export function pruneEmpty(session, rel) {
  let dir = dirname(join(session.ws, rel));
  while (dir !== session.ws && dir.startsWith(session.ws)) {
    let names;
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    if (names.length > 0) return;
    try {
      session.confinement.remove(dir);
    } catch (error) {
      if (error instanceof InstallerError) return;
      throw error;
    }
    dir = dirname(dir);
  }
}

export async function applyInit({
  workspace,
  engine,
  packageRoot,
  homedir,
  now,
  options,
  harnessOverride,
  engineExplicit,
  installSkills,
  inputs,
  steps = plainSteps,
}) {
  if (!isDeepStrictEqual(readFolderInputs(workspace), inputs)) {
    throw new InstallerError(
      "INPUTS_CHANGED",
      "settings or files in this folder changed after the plan was shown; nothing was changed, run mca init again to review them",
    );
  }
  const installed = await steps.step("Installing the engine version", () =>
    installVersion({
      engineHome: engine.path,
      packageRoot,
      homedir,
      workspace,
      now,
    }),
  );
  const session = openSession({
    workspace,
    engineDir: installed.engine,
    homedir,
    now,
    options,
    recoverLock: true,
    vouched: vouchedHashes(packageRoot),
  });
  session.manifest.replaceInputs(inputs);
  await convergeBaseSteps(
    session,
    { engineExplicit, harnessOverride },
    steps,
    installSkills,
  );
  await steps.step("Signing the lock and registering the workspace", () => {
    writeLock(session);
    registerWorkspace({
      workspacePath: session.ws,
      engineHome: installed.engine,
      homedir,
    });
  });
  return { session, installed };
}
