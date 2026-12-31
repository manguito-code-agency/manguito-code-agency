import { existsSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { InstallerError } from "./confine.mjs";
import { findChildRepos } from "./detect.mjs";

const MAX_TEXT_BYTES = 4 * 1024 * 1024;
const BODY_SEPARATORS = new Set(" \t\r\n&;|()<>`$\"'");
const NON_SCRIPT_WORDS = new Set([
  "recursive",
  "multi",
  "workspaces",
  "workspace",
]);

function isFile(path) {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function readSmallText(path) {
  try {
    const info = statSync(path);
    if (!info.isFile() || info.size > MAX_TEXT_BYTES) return null;
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

function isStringList(value) {
  return (
    Array.isArray(value) && value.every((item) => typeof item === "string")
  );
}

function invalid(what) {
  return new InstallerError(
    "CATALOG_INVALID",
    `permissions.json is invalid: ${what}`,
  );
}

function validateGroup(group) {
  if (typeof group?.id !== "string" || typeof group.when !== "string") {
    throw invalid("every group needs an id and a when");
  }
  if (group.when === "plugin-installed" && typeof group.plugin !== "string") {
    throw invalid(`group ${group.id} needs a plugin`);
  }
  if (group.rules !== undefined && !isStringList(group.rules)) {
    throw invalid(`group ${group.id} rules must be strings`);
  }
  if (group.tools !== undefined && !isStringList(group.tools)) {
    throw invalid(`group ${group.id} tools must be strings`);
  }
}

function validatePackageManager(name, spec) {
  if (!isStringList(spec?.lockfiles) || spec.lockfiles.length === 0) {
    throw invalid(`${name} needs lockfiles`);
  }
  if (!isStringList(spec.forms) || spec.forms.length === 0) {
    throw invalid(`${name} needs forms`);
  }
}

function validateEcosystem(entry) {
  if (
    typeof entry?.id !== "string" ||
    typeof entry.marker !== "string" ||
    !isStringList(entry.exact)
  ) {
    throw invalid("every ecosystem needs id, marker and exact rules");
  }
}

export function validateCatalog(parsed) {
  if (!Number.isInteger(parsed?.schema) || parsed.schema > 1) {
    throw new InstallerError(
      "CATALOG_SCHEMA_NEWER",
      "permissions.json uses a newer schema",
    );
  }
  if (!Array.isArray(parsed.groups)) throw invalid("groups must be a list");
  parsed.groups.forEach(validateGroup);
  const scripts = parsed.scripts;
  const listed = ["names", "screen", "screenWords", "runners"];
  if (!listed.every((key) => isStringList(scripts?.[key]))) {
    throw invalid("scripts needs names, screen, screenWords and runners");
  }
  if (!Number.isInteger(scripts.maxDepth) || scripts.maxDepth < 1) {
    throw invalid("scripts.maxDepth must be a positive integer");
  }
  const managers = Object.entries(parsed.packageManagers ?? {});
  if (managers.length === 0) throw invalid("packageManagers is empty");
  for (const [name, spec] of managers) validatePackageManager(name, spec);
  if (!Array.isArray(parsed.ecosystems))
    throw invalid("ecosystems is not a list");
  parsed.ecosystems.forEach(validateEcosystem);
  if (!isStringList(parsed.neverAllowed))
    throw invalid("neverAllowed is missing");
  return parsed;
}

export function readPermissionsCatalog(payloadRoot) {
  const file = join(payloadRoot, "core", "permissions.json");
  const text = readSmallText(file);
  if (text === null) {
    throw new InstallerError("CATALOG_MISSING", "permissions.json is missing");
  }
  return validateCatalog(JSON.parse(text));
}

function isWordChar(char) {
  return (
    (char >= "a" && char <= "z") || (char >= "0" && char <= "9") || char === "_"
  );
}

function hasWord(text, word) {
  let from = 0;
  for (;;) {
    const at = text.indexOf(word, from);
    if (at === -1) return false;
    const before = at === 0 ? "" : text[at - 1];
    const after = text[at + word.length] ?? "";
    if (!isWordChar(before) && !isWordChar(after)) return true;
    from = at + 1;
  }
}

function collapseSpace(text) {
  const parts = [];
  let current = "";
  for (const char of text) {
    if (char === " " || char === "\t" || char === "\r" || char === "\n") {
      if (current !== "") parts.push(current);
      current = "";
      continue;
    }
    current += char;
  }
  if (current !== "") parts.push(current);
  return parts.join(" ");
}

function bodyTokens(body) {
  const tokens = [];
  let current = "";
  for (const char of body) {
    if (BODY_SEPARATORS.has(char)) {
      if (current !== "") tokens.push(current);
      current = "";
      continue;
    }
    current += char;
  }
  if (current !== "") tokens.push(current);
  return tokens;
}

export function screenBody(body, screen) {
  const text = collapseSpace(body.toLowerCase());
  for (const word of screen.screen) {
    if (text.includes(word)) return `contains "${word}"`;
  }
  for (const word of [...screen.screenWords, ...screen.runners]) {
    if (hasWord(text, word)) return `contains "${word}"`;
  }
  return null;
}

function calledScriptName(tokens, at, packageManagers) {
  if (!packageManagers.has(tokens[at].toLowerCase())) return null;
  let next = at + 1;
  if (tokens[next] === "run" || tokens[next] === "run-script") next += 1;
  return tokens[next] ?? null;
}

function screenScript(name, scripts, screen, packageManagers, state) {
  const body = scripts[name];
  if (typeof body !== "string") return `script "${name}" is not a command`;
  if (state.depth > screen.maxDepth) {
    return `calls scripts more than ${screen.maxDepth} deep`;
  }
  const found = screenBody(body, screen);
  if (found !== null) return found;
  const tokens = bodyTokens(body);
  for (let at = 0; at < tokens.length; at += 1) {
    const called = calledScriptName(tokens, at, packageManagers);
    if (called === null) continue;
    if (called.startsWith("-") || NON_SCRIPT_WORDS.has(called)) {
      return "runs scripts in other packages";
    }
    const reason = screenNamed(called, scripts, screen, packageManagers, state);
    if (reason !== null) return `calls ${called}, which ${reason}`;
  }
  return null;
}

function screenNamed(name, scripts, screen, packageManagers, state) {
  if (!Object.hasOwn(scripts, name)) return null;
  if (state.seen.has(name)) return null;
  state.seen.add(name);
  state.depth += 1;
  const names = [`pre${name}`, name, `post${name}`];
  let reason = null;
  for (const candidate of names) {
    if (!Object.hasOwn(scripts, candidate)) continue;
    reason = screenScript(candidate, scripts, screen, packageManagers, state);
    if (reason !== null) break;
  }
  state.depth -= 1;
  return reason;
}

export function screenGateScripts(scripts, catalog) {
  const allowed = [];
  const screened = [];
  const packageManagers = new Set([
    "npm",
    ...Object.keys(catalog.packageManagers),
  ]);
  for (const name of catalog.scripts.names) {
    if (!Object.hasOwn(scripts, name)) continue;
    const state = { depth: 0, seen: new Set() };
    const reason = screenNamed(
      name,
      scripts,
      catalog.scripts,
      packageManagers,
      state,
    );
    if (reason === null) {
      allowed.push(name);
      continue;
    }
    screened.push({ name, reason });
  }
  return { allowed, screened };
}

export function readPackageJson(repoDir) {
  const text = readSmallText(join(repoDir, "package.json"));
  if (text === null) return null;
  try {
    const parsed = JSON.parse(text);
    if (parsed === null || typeof parsed !== "object") return null;
    return parsed;
  } catch {
    return null;
  }
}

function scriptTable(pkg) {
  const scripts = pkg?.scripts;
  if (scripts === null || typeof scripts !== "object") return {};
  if (Array.isArray(scripts)) return {};
  return scripts;
}

export function detectPackageManager(repoDir, catalog, pkg = null) {
  const declared = pkg?.packageManager;
  if (typeof declared === "string") {
    const name = declared.split("@")[0];
    if (Object.hasOwn(catalog.packageManagers, name)) return name;
  }
  for (const [name, spec] of Object.entries(catalog.packageManagers)) {
    if (spec.lockfiles.some((file) => isFile(join(repoDir, file)))) return name;
  }
  return null;
}

export function detectEcosystems(repoDir, catalog) {
  return catalog.ecosystems
    .filter((entry) => isFile(join(repoDir, entry.marker)))
    .map((entry) => entry.id);
}

function gitConfigPath(repoDir) {
  const dotGit = join(repoDir, ".git");
  let info;
  try {
    info = statSync(dotGit);
  } catch {
    return null;
  }
  if (info.isDirectory()) return join(dotGit, "config");
  const pointer = readSmallText(dotGit);
  if (pointer === null || !pointer.startsWith("gitdir:")) return null;
  const target = pointer.slice("gitdir:".length).split("\n")[0].trim();
  const gitDir = isAbsolute(target) ? target : resolve(repoDir, target);
  const own = join(gitDir, "config");
  const common = readSmallText(join(gitDir, "commondir"));
  if (existsSync(own) || common === null) return own;
  return join(resolve(gitDir, common.trim()), "config");
}

function remoteHost(url) {
  const lower = url.trim().toLowerCase();
  const schemeAt = lower.indexOf("://");
  let rest = lower;
  let terminator = ":";
  if (schemeAt !== -1) {
    rest = lower.slice(schemeAt + 3);
    terminator = "/";
  }
  const slash = rest.indexOf("/");
  const colon = rest.indexOf(":");
  let end = rest.length;
  if (terminator === "/" && slash !== -1) end = slash;
  if (terminator === ":" && colon !== -1) end = colon;
  let authority = rest.slice(0, end);
  const at = authority.lastIndexOf("@");
  if (at !== -1) authority = authority.slice(at + 1);
  if (terminator === "/") {
    const port = authority.indexOf(":");
    if (port !== -1) authority = authority.slice(0, port);
  }
  return authority;
}

export function remoteHosts(repoDir) {
  const path = gitConfigPath(repoDir);
  if (path === null) return [];
  const text = readSmallText(path);
  if (text === null) return [];
  const hosts = [];
  let inRemote = false;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line.startsWith("[")) {
      inRemote = line.toLowerCase().startsWith("[remote ");
      continue;
    }
    if (!inRemote) continue;
    const eq = line.indexOf("=");
    if (eq === -1) continue;
    if (line.slice(0, eq).trim().toLowerCase() !== "url") continue;
    hosts.push(remoteHost(line.slice(eq + 1)));
  }
  return hosts;
}

export function hasGithubRemote(repoDir) {
  return remoteHosts(repoDir).includes("github.com");
}

export function detectRepoStacks(repoDir, catalog) {
  const pkg = readPackageJson(repoDir);
  const packageManager = detectPackageManager(repoDir, catalog, pkg);
  let scripts = { allowed: [], screened: [] };
  if (packageManager !== null) {
    scripts = screenGateScripts(scriptTable(pkg), catalog);
  }
  return {
    packageManager,
    scripts,
    ecosystems: detectEcosystems(repoDir, catalog),
    github: hasGithubRemote(repoDir),
  };
}

export function detectWorkspaceStacks(workspace, catalog) {
  return findChildRepos(workspace).map((name) => ({
    name,
    ...detectRepoStacks(join(workspace, name), catalog),
  }));
}
