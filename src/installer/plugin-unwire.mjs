import { existsSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { moveAside } from "./backup.mjs";
import { antigravityHooksRel } from "./config.mjs";
import { InstallerError } from "./confine.mjs";
import {
  deletePath,
  getPath,
  parseJsonObject,
  renderJson,
} from "./json-merge.mjs";
import { sha256 } from "../../payload/core/lib/digest.mjs";
import {
  claudeDenyPath,
  claudeSettingsRel,
  mcpRel,
} from "../../payload/core/lib/compiler/settings/claude.mjs";
import { antigravityMcpRel } from "../../payload/core/lib/compiler/settings/antigravity.mjs";
import { antigravityPluginPrefix } from "../../payload/core/lib/compiler/hooks/antigravity.mjs";
import { extractBlock } from "../../payload/core/lib/compiler/managed-block.mjs";
import {
  isPathRulePath,
  ruleState,
} from "../../payload/core/lib/compiler/path-rules.mjs";
import { parseFrontmatter } from "../../payload/core/lib/frontmatter.mjs";
import { isWanted } from "../../payload/core/lib/plugins/contributions.mjs";
import {
  completeRecord,
  recordedText,
} from "../../payload/core/lib/plugins/install.mjs";
import { GRANTED_CORE_ROLE } from "../../payload/core/lib/plugins/manifest.mjs";

export const AGENTS = "AGENTS.md";
export const EXPLORER = `.claude/agents/${GRANTED_CORE_ROLE}.md`;

const mcpTool = (connector, tool) => `mcp__${connector}__${tool}`;
const baseName = (path) => posix.basename(path, ".md");
const without = (list, other) => list.filter((item) => !other.includes(item));

function shape(record) {
  if (record === null) {
    return {
      connectors: [],
      hooks: [],
      roles: [],
      rules: [],
      pathRules: [],
      skills: [],
      grants: [],
    };
  }
  const { contributions, choices } = record;
  const connectors = (contributions.connectors ?? []).filter((item) =>
    isWanted(item, choices),
  );
  const granted = contributions.roleUses?.[GRANTED_CORE_ROLE]?.connectors ?? {};
  return {
    connectors,
    hooks: contributions.hooks ?? [],
    roles: contributions.roles,
    rules: contributions.rules,
    pathRules: contributions.pathRules,
    skills: contributions.skills,
    grants: connectors.flatMap(({ name }) =>
      (granted[name] ?? []).map((tool) => mcpTool(name, tool)),
    ),
  };
}

function rolePowers({ contributions }, name) {
  const powers = contributions.rolePowers?.[name];
  const uses = contributions.roleUses?.[name] ?? {};
  return [
    ...(powers?.tools ?? []),
    ...(uses.helpers ?? []),
    ...Object.entries(uses.connectors ?? {}).flatMap(([server, tools]) =>
      tools.map((tool) => mcpTool(server, tool)),
    ),
  ];
}

function keepsRole(previous, next, path) {
  if (next === null || !next.contributions.roles.includes(path)) return false;
  const name = baseName(path);
  const known = [previous, next].every(
    (record) => record.contributions.rolePowers?.[name] !== undefined,
  );
  return (
    known &&
    without(rolePowers(previous, name), rolePowers(next, name)).length === 0
  );
}

export function droppedBy(workspace, previous, next = null) {
  const before = completeRecord(workspace, previous);
  const old = shape(before);
  const kept = shape(next);
  const serverNames = (list) => list.map((item) => item.name);
  const servers = without(
    serverNames(old.connectors),
    serverNames(kept.connectors),
  );
  return {
    plugin: previous.name,
    all: next === null,
    servers,
    deny: old.connectors
      .filter((item) => servers.includes(item.name))
      .flatMap(({ name, deny = [] }) =>
        deny.map((tool) => mcpTool(name, tool)),
      ),
    grants: without(old.grants, kept.grants),
    hooks: old.hooks.filter(
      (hook) => !kept.hooks.some((other) => isDeepStrictEqual(hook, other)),
    ),
    roles: old.roles
      .filter((path) => !keepsRole(before, next, path))
      .map(baseName),
    pathRules: without(old.pathRules, kept.pathRules).map(baseName),
    skills: without(old.skills, kept.skills).map(
      (path) => `${previous.name}-${posix.basename(path)}`,
    ),
    rules: without(old.rules, kept.rules).map((path) => ({
      path,
      text: ruleBody(workspace, previous, path),
    })),
  };
}

function ruleBody(workspace, record, path) {
  const text = recordedText(workspace, record, path);
  return text === null
    ? null
    : parseFrontmatter(text.replaceAll("\r\n", "\n")).body.trim();
}

function ownedNow({ manifest }, rel) {
  return manifest.get(rel) ?? null;
}

function serverFiles({ servers }) {
  if (servers.length === 0) return [];
  return [mcpRel, antigravityMcpRel];
}

export function ownedSettings(session, gone) {
  const files = new Set([
    ...serverFiles(gone),
    claudeSettingsRel,
    antigravityHooksRel,
  ]);
  return new Map(
    [...files].map((rel) => {
      const entry = ownedNow(session, rel);
      return [
        rel,
        {
          keys: entry?.keys ?? [],
          deny: entry?.items?.[claudeDenyPath] ?? [],
        },
      ];
    }),
  );
}

function isPluginFile(gone, path) {
  if (gone.all) return true;
  const file = posix.basename(path);
  return (
    gone.roles.some(
      (name) =>
        path === `.claude/agents/${name}.md` ||
        path === `.agents/agents/${name}/agent.md`,
    ) ||
    gone.pathRules.some((name) => file === `mca-${gone.plugin}-${name}.md`) ||
    gone.skills.some((name) => path.includes(`/skills/${name}/`))
  );
}

function pluginEntries({ manifest }, gone) {
  return manifest
    .list()
    .filter(
      (entry) => entry.plugin === gone.plugin && isPluginFile(gone, entry.path),
    );
}

function isKitCopy(entry, bytes) {
  if (sha256(bytes) !== entry.sha256) return false;
  return (
    !isPathRulePath(entry.path) || ruleState(bytes.toString("utf8")) === "kit"
  );
}

export function removeFile(session, entry, pruneEmpty) {
  const { ws, locked, manifest, report } = session;
  if (existsSync(join(ws, entry.path))) {
    const bytes = readFileSync(locked.check(entry.path));
    if (isKitCopy(entry, bytes)) {
      locked.remove(entry.path);
      report.change("remove", entry.path);
    } else {
      moveAside(session, entry.path);
    }
    pruneEmpty(session, entry.path);
  }
  manifest.remove(entry.path);
}

function readJson(session, rel) {
  const abs = join(session.ws, rel);
  if (!existsSync(abs)) return { value: null };
  const parsed = parseJsonObject(readFileSync(abs, "utf8"));
  return parsed.ok ? { value: parsed.value } : { broken: true };
}

function isGoneHook(hook, gone) {
  const args = hook?.args ?? [];
  return (
    hook?.command === "node" &&
    args[1] === "plugin-hook" &&
    args[3] === gone.plugin &&
    gone.hooks.some(({ id }) => id === args[5])
  );
}

function withoutHooks(hooks, gone) {
  const result = {};
  for (const [event, groups] of Object.entries(hooks)) {
    const list = Array.isArray(groups)
      ? groups.flatMap((group) => {
          if (!group?.hooks?.some((hook) => isGoneHook(hook, gone))) {
            return [group];
          }
          const kept = group.hooks.filter((hook) => !isGoneHook(hook, gone));
          return kept.length === 0 ? [] : [{ ...group, hooks: kept }];
        })
      : groups;
    if (!Array.isArray(list) || list.length > 0) result[event] = list;
  }
  return result;
}

function goneKeys(gone, owned) {
  return owned.keys.filter(
    (key) =>
      gone.servers.some((name) => key === `mcpServers.${name}`) ||
      gone.hooks.some(
        ({ id }) => key === `${antigravityPluginPrefix}${gone.plugin}-${id}`,
      ),
  );
}

function editSettings(session, rel, gone, owned) {
  const { value } = readJson(session, rel);
  if (!value) return;
  const before = JSON.stringify(value);
  const keys = goneKeys(gone, owned);
  for (const key of keys) deletePath(value, key);
  const denied = gone.deny.filter((item) => owned.deny.includes(item));
  const deny = getPath(value, claudeDenyPath);
  if (rel === claudeSettingsRel && Array.isArray(deny.value)) {
    const left = without(deny.value, denied);
    if (left.length > 0) value.permissions.deny = left;
    else deletePath(value, claudeDenyPath);
  }
  if (rel === claudeSettingsRel && value.hooks) {
    value.hooks = withoutHooks(value.hooks, gone);
    if (Object.keys(value.hooks).length === 0) delete value.hooks;
  }
  if (JSON.stringify(value) === before) return;
  const text = renderJson(value);
  session.confinement.writeFile(rel, text);
  session.report.changeOnce("update", rel);
  const entry = ownedNow(session, rel);
  if (entry === null) return;
  session.manifest.upsert({
    ...entry,
    sha256: sha256(text),
    keys: (entry.keys ?? []).filter((key) => !keys.includes(key)),
    ...(entry.items?.[claudeDenyPath]
      ? {
          items: {
            ...entry.items,
            [claudeDenyPath]: without(entry.items[claudeDenyPath], denied),
          },
        }
      : {}),
  });
}

function rewrite(session, rel, text, previous, digest) {
  session.confinement.writeFile(rel, text);
  session.report.changeOnce("update", rel);
  const entry = ownedNow(session, rel);
  if (entry === null || entry.sha256 !== previous) return;
  session.manifest.upsert({ ...entry, sha256: digest });
}

function explorerTools(session) {
  const abs = join(session.ws, EXPLORER);
  if (!existsSync(abs)) return null;
  const text = readFileSync(abs, "utf8");
  const line = /^tools: (.*)$/m.exec(text);
  return line === null ? null : { text, line, tools: line[1].split(", ") };
}

function removeGrants(session, gone) {
  const found = explorerTools(session);
  if (found === null) return;
  const kept = without(found.tools, gone.grants);
  if (kept.length === found.tools.length) return;
  const next = found.text.replace(found.line[0], `tools: ${kept.join(", ")}`);
  rewrite(session, EXPLORER, next, sha256(found.text), sha256(next));
}

function agentsBlock(session) {
  const abs = join(session.ws, AGENTS);
  if (!existsSync(abs)) return null;
  const text = readFileSync(abs, "utf8");
  try {
    const block = extractBlock(text);
    return block === null ? null : { text, block };
  } catch {
    return null;
  }
}

const asLf = (text) => text.replaceAll("\r\n", "\n");

export function ruleMarks(rules) {
  return rules.map(({ plugin, path, text }) => {
    const written = asLf(text);
    return { plugin, path, length: written.length, digest: sha256(written) };
  });
}

function blockParts(block) {
  const text = asLf(block);
  const from = text.indexOf("\n") + 1;
  const to = text.lastIndexOf("\n");
  return {
    head: text.slice(0, from),
    content: text.slice(from, to),
    tail: text.slice(to),
  };
}

function writtenSpans(content, marks) {
  const spans = [];
  let end = content.length;
  for (const mark of marks.toReversed()) {
    const start = end - mark.length;
    if (start < 0) return null;
    const text = content.slice(start, end);
    const opens = start === 0 || content.slice(start - 2, start) === "\n\n";
    if (!opens || sha256(text) !== mark.digest) return null;
    spans.unshift({ mark, text });
    end = start - 2;
  }
  return { before: content.slice(0, Math.max(end, 0)), spans };
}

function unedited(block, entry) {
  return [block, asLf(block)].some((text) => sha256(text) === entry?.sha256);
}

function provenBlock(session) {
  const found = agentsBlock(session);
  const entry = ownedNow(session, AGENTS);
  if (found === null || !entry?.pluginRules) return null;
  if (!unedited(found.block, entry)) return null;
  const parts = blockParts(found.block);
  const written = writtenSpans(parts.content, entry.pluginRules);
  return written && { ...found, ...parts, ...written, entry };
}

function isGoneRule(gone, { plugin, path }) {
  if (plugin !== gone.plugin) return false;
  return gone.all || gone.rules.some((rule) => rule.path === path);
}

function cutRules(session, gone) {
  const proven = provenBlock(session);
  if (proven === null) return;
  const kept = proven.spans.filter(({ mark }) => !isGoneRule(gone, mark));
  if (kept.length === proven.spans.length) return;
  const content = [proven.before, ...kept.map(({ text }) => text)]
    .filter((text) => text !== "")
    .join("\n\n");
  const eol = proven.block.includes("\r\n") ? "\r\n" : "\n";
  const block = `${proven.head}${content}${proven.tail}`.replaceAll("\n", eol);
  session.confinement.writeFile(
    AGENTS,
    proven.text.replace(proven.block, () => block),
  );
  session.report.changeOnce("update", AGENTS);
  session.manifest.upsert({
    ...proven.entry,
    sha256: sha256(block),
    pluginRules: kept.map(({ mark }) => mark),
  });
}

function guarded(left, what, work) {
  try {
    work();
  } catch (error) {
    if (!(error instanceof InstallerError) && !error.code) throw error;
    left.push(`${what} (${error.message})`);
  }
}

export function takeOut(session, gone, owned, { activated, pruneEmpty }) {
  const failed = [];
  if (!activated) {
    for (const entry of pluginEntries(session, gone)) {
      guarded(failed, entry.path, () => removeFile(session, entry, pruneEmpty));
    }
    for (const [rel, keys] of owned) {
      guarded(failed, rel, () => editSettings(session, rel, gone, keys));
    }
    guarded(failed, EXPLORER, () => removeGrants(session, gone));
  }
  guarded(failed, AGENTS, () => cutRules(session, gone));
  const rules = rulesLeft(session, gone);
  return [...failed, ...stillActive(session, gone, owned, activated), ...rules];
}

const named = (path, how = "") => `the rule ${path} in ${AGENTS}${how}`;

const UNPROVEN = " may still be there";

const EDITED_BY_HAND =
  " (the mca block was edited by hand, so nothing in it was changed: delete the rule's text from it)";

function mayHold(block, text, wrote) {
  if (text === null) return block !== "";
  if (text === "") return false;
  if (block.includes(text)) return true;
  const lines = new Set(block.split("\n"));
  return wrote && text.split("\n").some((line) => line && lines.has(line));
}

function rulesLeft(session, gone) {
  const proven = provenBlock(session);
  if (proven !== null) {
    return proven.spans
      .filter(({ mark }) => isGoneRule(gone, mark))
      .map(({ mark }) => named(mark.path));
  }
  const abs = join(session.ws, AGENTS);
  const entry = ownedNow(session, AGENTS);
  const marks = entry?.pluginRules;
  const marked = (marks ?? [])
    .filter((mark) => isGoneRule(gone, mark))
    .map(({ path }) => path);
  if (gone.rules.length + marked.length === 0 || !existsSync(abs)) return [];
  const found = agentsBlock(session);
  const block = asLf(found?.block ?? readFileSync(abs, "utf8"));
  const edited = found === null || !unedited(found.block, entry);
  const present = gone.rules
    .filter(({ text }) => mayHold(block, text, marks === undefined))
    .map(({ path }) => path);
  const how = `${UNPROVEN}${edited ? EDITED_BY_HAND : ""}`;
  return [...new Set([...marked, ...present])].map((path) => named(path, how));
}

export function unwrittenRules(session, record) {
  const conflict = session.report.conflicts.find(({ path }) => path === AGENTS);
  if (conflict === undefined) return null;
  const marks = ownedNow(session, AGENTS)?.pluginRules ?? [];
  const written = (path) => {
    const text = ruleBody(session.ws, record, path);
    return (
      !text ||
      marks.some(
        (mark) =>
          mark.plugin === record.name &&
          mark.path === path &&
          mark.digest === sha256(text),
      )
    );
  };
  return record.contributions.rules.every(written) ? null : conflict.newPath;
}

function settingsLeft(session, gone, rel, owned, activated) {
  const found = readJson(session, rel);
  const named = goneKeys(gone, owned);
  if (found.broken) {
    const what = [
      ...named,
      ...gone.deny.filter((item) => owned.deny.includes(item)),
      ...(rel === claudeSettingsRel
        ? gone.hooks.map(({ id }) => `hook ${id}`)
        : []),
    ];
    return what.length === 0
      ? []
      : [`${what.join(", ")} in ${rel}, which is not plain JSON`];
  }
  if (activated || found.value === null) return [];
  const keys = named.filter((key) => getPath(found.value, key).found);
  const hooks = Object.values(found.value.hooks ?? {})
    .flat()
    .flatMap((group) => group?.hooks ?? [])
    .filter((hook) => isGoneHook(hook, gone));
  return [
    ...keys.map((key) => `${key} in ${rel}`),
    ...hooks.map((hook) => `hook ${hook.args[5]} in ${rel}`),
  ];
}

export function stillActive(session, gone, owned, activated) {
  const settings = [...owned].flatMap(([rel, keys]) =>
    settingsLeft(session, gone, rel, keys, activated),
  );
  const found = explorerTools(session);
  const grants =
    found === null || activated
      ? []
      : gone.grants
          .filter((tool) => found.tools.includes(tool))
          .map((tool) => `${tool} in ${EXPLORER}`);
  return [...settings, ...grants];
}
