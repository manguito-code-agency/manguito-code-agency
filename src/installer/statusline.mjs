import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, posix, win32 } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { parseJsonObject, renderJson } from "./json-merge.mjs";
import { claudeSettingsRel } from "../../payload/core/lib/compiler/settings/claude.mjs";
import { configDir } from "../../payload/core/lib/cost/locate.mjs";
import { sha256 } from "../../payload/core/lib/digest.mjs";
import { removeLimits } from "../../payload/core/lib/statusline/store.mjs";

export const STATUSLINE_QUESTION =
  "Add the kit's status line to this workspace?";

const INFO = [
  `Status line (optional, Claude Code): the kit can add a statusLine to ${claudeSettingsRel} that shows your session and weekly used %.`,
  "It saves only those figures, in your Claude config folder, so /mca-cost can estimate this chat's part of the limits. It uses no network.",
];

export const STATUSLINE_UNANSWERED =
  "Status line not set up; rerun with --statusline on to add it.";

const IGNORED =
  "--statusline ignored: Claude Code is not enabled in this workspace";

const DECLINED = "declined";
const OFFERED = "offered";
const LOCAL_REL = ".claude/settings.local.json";
const MAX_SETTINGS_BYTES = 1024 * 1024;
const CORE_SCRIPT = ".agents/core/bin/mca.mjs";
const KIT_SHAPE = /^node (?:"([^"]*)"|'((?:[^']|'\\'')*)') statusline(?: |$)/;

const MANAGED_DIRS = {
  darwin: ["/Library/Application Support/ClaudeCode"],
  win32: ["C:\\Program Files\\ClaudeCode", "C:\\ProgramData\\ClaudeCode"],
  linux: ["/etc/claude-code"],
};

function quotePath(path) {
  return /["$`\\]/.test(path)
    ? `'${path.replaceAll("'", "'\\''")}'`
    : `"${path}"`;
}

function scriptCommand(path, platform) {
  const flat = platform === "win32" ? path.replaceAll("\\", "/") : path;
  return `node ${quotePath(flat)} statusline`;
}

export function statusLineCommand(workspace, platform = process.platform) {
  const paths = platform === "win32" ? win32 : posix;
  return scriptCommand(
    paths.join(workspace, ...CORE_SCRIPT.split("/")),
    platform,
  );
}

function entryFor(command) {
  return { type: "command", command };
}

function isCommand(record) {
  return typeof record === "string" && record.startsWith("node ");
}

function isExactly(value, record) {
  return isCommand(record) && isDeepStrictEqual(value, entryFor(record));
}

export function statusLineRecord(manifestOrLock) {
  const entry =
    manifestOrLock.get?.(claudeSettingsRel) ??
    manifestOrLock.entries?.find((item) => item.path === claudeSettingsRel);
  return entry?.target ?? null;
}

function readSettings(path) {
  let stat;
  try {
    stat = statSync(path);
  } catch (error) {
    return error.code === "ENOENT" || error.code === "ENOTDIR"
      ? { state: "absent" }
      : { state: "unreadable" };
  }
  if (!stat.isFile() || stat.size > MAX_SETTINGS_BYTES) {
    return { state: "unreadable" };
  }
  try {
    const parsed = parseJsonObject(readFileSync(path, "utf8"));
    return parsed.ok
      ? { state: "read", value: parsed.value }
      : { state: "unreadable" };
  } catch {
    return { state: "unreadable" };
  }
}

function jsonNames(dir) {
  try {
    return readdirSync(dir)
      .filter((name) => name.endsWith(".json"))
      .sort();
  } catch {
    return [];
  }
}

function managedFiles(dirs) {
  return dirs.flatMap((dir) => {
    const drop = join(dir, "managed-settings.d");
    return [
      join(dir, "managed-settings.json"),
      ...jsonNames(drop).map((name) => join(drop, name)),
    ];
  });
}

function otherStatusLines({
  workspace,
  env,
  homedir,
  platform,
  managedDirs = MANAGED_DIRS[platform] ?? [],
  record,
}) {
  const ours = [record, statusLineCommand(workspace, platform)];
  const places = [
    ["user", join(configDir(env, homedir), "settings.json")],
    ["project", join(workspace, claudeSettingsRel)],
    ["local", join(workspace, LOCAL_REL)],
    ...managedFiles(managedDirs).map((path) => ["managed", path]),
  ];
  return places.flatMap(([scope, path]) => {
    const { state, value } = readSettings(path);
    if (state === "unreadable") return [{ scope, path, unreadable: true }];
    const line = value?.statusLine ?? null;
    if (line === null) return [];
    const kits =
      scope === "project" && ours.some((item) => isExactly(line, item));
    return kits ? [] : [{ scope, path }];
  });
}

function wrapperLines(found, { workspace, engine, platform }) {
  const shared = found.some(
    ({ scope }) => scope === "user" || scope === "managed",
  );
  const script = shared
    ? scriptCommand(
        join(engine, "current", "payload", "core", "bin", "mca.mjs"),
        platform,
      )
    : statusLineCommand(workspace, platform);
  const where = found.map(({ scope, path }) => `${scope}: ${path}`).join(", ");
  return [
    `Status line: you already have one (${where}), so the kit leaves it as it is.`,
    "To save the usage limits too, put this in front of your own command in that setting yourself:",
    `  ${script} --pass | (<your command>)`,
  ];
}

export async function chooseStatusLine({
  flag = null,
  enabled,
  record,
  workspace,
  engine,
  env = {},
  homedir,
  platform = process.platform,
  managedDirs,
  yes = false,
  interactive = true,
  dryRun = false,
  note = false,
  ask,
  print,
}) {
  if (!enabled) {
    if (flag !== null) print(IGNORED);
    return null;
  }
  if (flag === "off") return "off";
  if (flag === "on" && isCommand(record)) return "on";
  if (flag === null && record !== null && record !== OFFERED) return null;
  const where = { workspace, env, homedir, platform, managedDirs, record };
  const found = otherStatusLines(where);
  const broken = found.find((item) => item.unreadable);
  if (broken !== undefined) {
    print(
      `Status line not set up: ${broken.path} cannot be read as JSON, so the kit cannot tell whether you already have one.`,
    );
    return null;
  }
  if (found.length > 0) {
    if (flag === null && record === OFFERED) return null;
    const lines = wrapperLines(found, { workspace, engine, platform });
    for (const line of lines) print(line);
    return OFFERED;
  }
  if (flag === "on") return "on";
  if (yes || !interactive) {
    if (note) print(STATUSLINE_UNANSWERED);
    return null;
  }
  if (dryRun) return null;
  for (const line of INFO) print(line);
  return (await ask(STATUSLINE_QUESTION)) ? "on" : "off";
}

export function forgetUsageLimits({ env = {}, homedir }) {
  try {
    removeLimits({ env, homedir });
  } catch (error) {
    if (!error.code) throw error;
  }
}

function nextRecord({ choice, record }) {
  if (choice === "off") return DECLINED;
  if (choice === OFFERED && !isCommand(record)) return OFFERED;
  return record;
}

function planChange({ enabled, supported, choice, record, current, desired }) {
  const ours = isExactly(current, record);
  const wanted =
    enabled &&
    supported &&
    (choice === "on" || (choice !== "off" && isCommand(record)));
  if (!wanted) {
    const next = nextRecord({ choice, record });
    if (ours) {
      return { line: null, record: choice === "off" ? DECLINED : null };
    }
    const kept = choice === "off" && isCommand(record) && current !== undefined;
    return { record: next, changed: kept };
  }
  const free = current === undefined;
  if (!free && !ours && !isExactly(current, desired)) {
    return { record, changed: true };
  }
  if (free && choice !== "on") return { record: DECLINED };
  return { line: entryFor(desired), record: desired };
}

export function syncStatusLine(session, { enabled, journal }) {
  const { ws, manifest, confinement, report, backups, options } = session;
  const rel = claudeSettingsRel;
  const choice = options.statusline ?? null;
  const entry = manifest.get(rel);
  const record = entry?.target ?? null;
  if (choice === null && !isCommand(record)) return;
  const abs = join(ws, rel);
  const exists = existsSync(abs);
  const text = exists ? readFileSync(abs, "utf8") : "";
  const parsed = parseJsonObject(text);
  if (!parsed.ok) return;
  const current = parsed.value.statusLine;
  const plan = planChange({
    enabled,
    supported: existsSync(
      join(session.payloadRoot, "core", "lib", "statusline", "cli.mjs"),
    ),
    choice,
    record,
    current,
    desired: statusLineCommand(ws, options.platform),
  });
  if (plan.changed) {
    report.notice(
      `the statusLine in ${rel} is not the one the kit wrote; left as it is`,
    );
  }
  const writes =
    plan.line !== undefined &&
    !isDeepStrictEqual(plan.line ?? undefined, current);
  if (!writes && plan.record === record) return;
  if (!writes && !entry) return;
  const value = { ...parsed.value };
  if (writes && plan.line === null) delete value.statusLine;
  if (writes && plan.line !== null) value.statusLine = plan.line;
  const mode = entry?.mode ?? (exists ? "merged" : "created");
  const empty = mode === "created" && Object.keys(value).length === 0;
  const next = renderJson(value);
  manifest.upsert({
    ...(entry ?? { path: rel, mode, backup: backups.ensure(rel) }),
    sha256: writes ? sha256(next) : (entry?.sha256 ?? null),
    target: plan.record,
  });
  journal();
  if (!writes) return;
  if (empty) {
    confinement.remove(rel);
    manifest.remove(rel);
    report.changeOnce("remove", rel, "no kit entries left");
  } else {
    confinement.writeFile(rel, next);
    report.changeOnce(
      exists ? "merge" : "create",
      rel,
      plan.line === null ? "statusLine removed" : "statusLine",
    );
  }
  if (plan.line === null) {
    forgetUsageLimits({ env: options.env, homedir: session.homedir });
  }
}

export function releaseStatusLine(value, record) {
  if (!isCommand(record) || value.statusLine === undefined) {
    return { value, removed: false, changed: false };
  }
  if (!isExactly(value.statusLine, record)) {
    return { value, removed: false, changed: true };
  }
  const rest = { ...value };
  delete rest.statusLine;
  return { value: rest, removed: true, changed: false };
}

function kitScript(line) {
  const found = KIT_SHAPE.exec(line?.command ?? "");
  if (found === null) return null;
  const path = found[1] ?? found[2].replaceAll("'\\''", "'");
  return path.endsWith(`/${CORE_SCRIPT}`) ? path : null;
}

export function statusLineHealth({ workspace, lock, enabled }) {
  const lines = [claudeSettingsRel, LOCAL_REL].map((rel) => ({
    rel,
    line: readSettings(join(workspace, rel)).value?.statusLine,
  }));
  const gone = lines.find(({ line }) => {
    const script = kitScript(line);
    return script !== null && !existsSync(script);
  });
  if (gone !== undefined) {
    return {
      status: "warn",
      message: `the statusLine in ${gone.rel} points at a kit core that is gone (${kitScript(gone.line)}); remove it, then run mca update --statusline on`,
    };
  }
  if (!enabled) return null;
  const record = statusLineRecord(lock);
  const ok = (message) => ({ status: "ok", message });
  if (isExactly(lines[0].line, record)) {
    return ok(`status line on (${claudeSettingsRel})`);
  }
  if (isCommand(record)) {
    return ok("status line changed or removed since the kit wrote it");
  }
  const why =
    record === DECLINED ? "status line declined" : "no kit status line";
  return ok(`${why}; mca update --statusline on adds it`);
}
