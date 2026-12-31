import { statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative } from "node:path";
import { runGit } from "../../git/repo.mjs";
import { isInside, realNearest, relativePosix } from "../paths.mjs";
import { readRegularFile } from "../regular-file.mjs";
import { resolveInWorkspace } from "../../safe-path.mjs";
import {
  lastHumanEntry,
  readEntries,
  turnToolResults,
} from "../transcript.mjs";
import {
  DEFAULT_HUMAN_PLAN_DIR,
  noteSession,
  planFile,
  readSession,
  recordWork,
} from "./checklist-session.mjs";

const DAY_MS = 86_400_000;
const DEADLINE_MS = 3000;
const MAX_CHECKLIST_BYTES = 1024 * 1024;
const CLOSED = /^(?:done|skipped|replaced|cancelled|canceled|dropped|n\/a)\b/;
const WAITING = /^waiting\b/;
const OPT_OUT =
  "To turn this check off, set gates.checklist.enabled to false in .agents/kit.json or set MCA_SKIP_CHECKLIST=1.";

export function splitCells(line) {
  return line
    .split(/(?<!\\)\|/)
    .slice(1, -1)
    .map((cell) => cell.replaceAll("\\|", "|").trim());
}

function isSeparator(cells) {
  return cells.every((cell) => /^:?-+:?$/.test(cell) || cell === "");
}

const RELEASE_WORDS = new Set(["released", "shipped"]);
const STATUS_WORDS = new Set([
  "skip",
  "skipped",
  "ship",
  "accept",
  "approved",
  "cancel",
]);
const LOOK_WORDS_ALONE =
  /\b(?:done|drop|pause|replace|stop)\b(?=\s*(?:[^\w\s]|$)|\s+(?:and|here|it|now|row|step|that|these|this)\b)/gi;
const DONE_LINE =
  /\bDone:\s*(\d+)\s+of\s+(\d+)(?:[^\d|]{0,10}(\d+)\s+waiting\b)?/i;
const MAX_CHECKED_FILES = 100;
const MAX_WORDS_TEXT = 200_000;
const MAX_NAMED = 5;
const MAX_ISSUES = 10;
const STATUS_WORDS_HINT =
  "mark it skipped (why, who said), replaced (by what), stopped (what it left) or done (proof)";

function wordsOf(text) {
  return String(text)
    .toLowerCase()
    .split(/[^a-z]+/);
}

function hasWord(text, words) {
  return wordsOf(text).some((word) => words.has(word));
}

function stateOf(status) {
  const word = status.replace(/^[^\p{L}]+/u, "").toLowerCase();
  if (CLOSED.test(word)) return "done";
  return WAITING.test(word) ? "waiting" : "open";
}

function parseSections(text) {
  const sections = [];
  let current = null;
  let column = -1;
  let inTable = false;
  const begin = (heading) => {
    current = { heading, done: null, released: false, rows: [] };
    if (hasWord(heading, RELEASE_WORDS)) current.released = true;
    sections.push(current);
  };
  begin("");
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line.startsWith("|")) {
      inTable = false;
      if (line.startsWith("#")) {
        begin(line.replace(/^#+\s*/, ""));
        continue;
      }
      const done = DONE_LINE.exec(line);
      if (done && current.done === null) {
        current.done = {
          n: Number(done[1]),
          m: Number(done[2]),
          waiting: done[3] === undefined ? null : Number(done[3]),
        };
      }
      if (hasWord(line, RELEASE_WORDS)) current.released = true;
      continue;
    }
    const cells = splitCells(line);
    if (!inTable) {
      inTable = true;
      column = cells.findIndex((cell) => cell.toLowerCase() === "status");
      continue;
    }
    if (column < 0 || isSeparator(cells)) continue;
    current.rows.push({
      label: (cells[0] ?? "").slice(0, 20),
      state: stateOf(cells[column] ?? ""),
    });
  }
  return sections;
}

function hasOpenRow(sections) {
  return sections.some((section) =>
    section.rows.some((row) => row.state === "open"),
  );
}

function sectionName(section) {
  return section.heading === ""
    ? "the top of the file"
    : `"${section.heading.slice(0, 60)}"`;
}

function doneText(n, m, waiting) {
  const suffix = waiting > 0 ? `, ${waiting} waiting for you` : "";
  return `Done: ${n} of ${m}${suffix}`;
}

function topicIssues(topic) {
  const issues = [];
  for (const section of topic.sections) {
    const total = section.rows.length;
    if (total === 0) continue;
    const left = section.rows.filter((row) => row.state !== "done");
    const waiting = left.filter((row) => row.state === "waiting").length;
    const closed = total - left.length;
    const { done } = section;
    const wrong =
      done !== null &&
      (done.n !== closed ||
        done.m !== total ||
        (done.waiting !== null && done.waiting !== waiting));
    if (wrong) {
      issues.push(
        `${topic.path}: "${doneText(done.n, done.m, done.waiting)}" under ${sectionName(section)} disagrees with its rows (${closed} of ${total} done, ${waiting} waiting). Write ${doneText(closed, total, waiting)}.`,
      );
    }
    if (section.released && left.length > 0) {
      const labels = left.slice(0, MAX_NAMED).map((row) => row.label);
      issues.push(
        `${topic.path}: rows ${labels.join(", ")} are still open under ${sectionName(section)}, which says released or shipped. Mark each done (proof), skipped (why, who said), replaced (by what) or cancelled.`,
      );
    }
  }
  return issues;
}

function mtimeOf(path) {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return 0;
  }
}

export function confinedDir(workspace, rel) {
  if (rel.split(/[\\/]/).includes("..")) return null;
  try {
    const resolved = resolveInWorkspace(workspace, rel);
    const inside = relative(workspace, resolved);
    if (inside.startsWith("..") || isAbsolute(inside)) return null;
    return resolved;
  } catch {
    return null;
  }
}

function loadTopic(ctx, root, name) {
  const folder = confinedDir(root, name);
  if (folder === null) return null;
  const file = join(folder, "CHECKLIST.md");
  try {
    const { mtimeMs } = statSync(file);
    const text = readRegularFile(file, MAX_CHECKLIST_BYTES);
    if (text === null) return null;
    return {
      name,
      file,
      mtimeMs,
      text,
      path: relativePosix(ctx.workspace, file) ?? file,
      sections: parseSections(text),
    };
  } catch {
    return null;
  }
}

function loadTopics(ctx, names, deadline) {
  const { humanPlanDir = DEFAULT_HUMAN_PLAN_DIR } = ctx.config;
  const root = confinedDir(ctx.workspace, humanPlanDir);
  if (root === null) return [];
  const found = [];
  for (const name of names) {
    if (Date.now() >= deadline) break;
    const topic = loadTopic(ctx, root, name);
    if (topic !== null) found.push(topic);
  }
  return found;
}

function openInWindow(ctx, topics) {
  const windowDays = Number(ctx.config.windowDays ?? 10);
  const cutoff = Date.now() - windowDays * DAY_MS;
  return topics.filter(
    (topic) => topic.mtimeMs >= cutoff && hasOpenRow(topic.sections),
  );
}

function namesRepo(text, name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![\\w-])${escaped}(?![\\w-])`, "i").test(text);
}

function reposOf(ctx, topic, repos) {
  const rest = [
    planFile(ctx, topic.name),
    join(dirname(topic.file), "README.md"),
  ].map((file) =>
    mtimeOf(file) > 0 ? readRegularFile(file, MAX_CHECKLIST_BYTES) : null,
  );
  const text = [topic.text, ...rest].join("\n");
  const named = repos.filter((repo) => namesRepo(text, basename(repo)));
  return named.length > 0 ? named : repos;
}

function ignoredIn(repo, files, deadline) {
  const timeout = deadline - Date.now();
  if (timeout <= 0) return files;
  const result = runGit(repo, ["check-ignore", "--", ...files], { timeout });
  return result.ok ? result.out.split("\n") : [];
}

function changedIn(repo, writes, since, deadline) {
  const files = writes
    .filter(([file, at]) => at > since && isInside(file, repo))
    .map(([file]) => file)
    .slice(-MAX_CHECKED_FILES);
  if (files.length === 0) return false;
  const ignored = new Set(ignoredIn(repo, files, deadline));
  return files.some((file) => !ignored.has(file));
}

function staleFromWrites(ctx, open, log, deadline) {
  if (open.length === 0 || log.writes.size === 0) return [];
  const repos = ctx.repoDirs().map((dir) => realNearest(dir));
  const writes = [...log.writes];
  return open.filter((topic) =>
    reposOf(ctx, topic, repos).some(
      (repo) =>
        Date.now() < deadline &&
        changedIn(repo, writes, topic.mtimeMs, deadline),
    ),
  );
}

function named(topics) {
  return topics.map((topic) => ({ name: topic.name, path: topic.path }));
}

export function staleChecklists(ctx, log, { deadlineMs = DEADLINE_MS } = {}) {
  const deadline = Date.now() + deadlineMs;
  const open = openInWindow(ctx, loadTopics(ctx, log.topics, deadline));
  return named(staleFromWrites(ctx, open, log, deadline));
}

function statusWordsIn(text) {
  const alone = (text.match(LOOK_WORDS_ALONE) ?? []).map((word) =>
    word.toLowerCase(),
  );
  return [
    ...new Set(
      wordsOf(text).filter(
        (word) => STATUS_WORDS.has(word) || alone.includes(word),
      ),
    ),
  ];
}

function turnOf(event) {
  const entries = readEntries(event.transcriptPath);
  const human = lastHumanEntry(entries);
  if (human === null) return { turnStartMs: null, reasons: [] };
  const results = turnToolResults(entries, human.index);
  const words = statusWordsIn(human.text.slice(0, MAX_WORDS_TEXT));
  const reasons = [];
  if (results.agent) reasons.push("a subagent finished");
  if (results.answered) reasons.push("the owner answered a question");
  if (words.length > 0) {
    reasons.push(`the owner said ${words.slice(0, 3).join(", ")}`);
  }
  return { turnStartMs: human.timestampMs, reasons };
}

function unsavedSince(open, turn, heldAt) {
  const cutoff = Math.max(
    turn.reasons.length > 0 ? (turn.turnStartMs ?? 0) : 0,
    heldAt ?? 0,
  );
  return open.filter((topic) => topic.mtimeMs < cutoff);
}

function inspectStop(event, ctx, log) {
  const deadline = Date.now() + DEADLINE_MS;
  const topics = loadTopics(ctx, log.topics, deadline);
  const turn = turnOf(event);
  const { heldAt } = log;
  const unsaved = unsavedSince(openInWindow(ctx, topics), turn, heldAt);
  const reasons =
    heldAt === null
      ? turn.reasons
      : [...new Set(["a subagent finished", ...turn.reasons])];
  const issues = topics.flatMap(topicIssues).slice(0, MAX_ISSUES);
  return { unsaved, reasons, issues };
}

function listing(stale) {
  return stale.map((topic) => `${topic.name} (${topic.path})`).join(", ");
}

function stopMessage({ unsaved, reasons, issues }) {
  const lines = [];
  if (unsaved.length > 0) {
    lines.push(
      `Checklist not updated this turn, but ${reasons.join(" and ")}: ${listing(unsaved)}. Update the affected rows: ${STATUS_WORDS_HINT}. Then bump the Updated line.`,
    );
  }
  if (issues.length > 0) {
    lines.push(`Checklist counts or rows do not match:\n${issues.join("\n")}`);
  }
  lines.push(OPT_OUT);
  return lines.join("\n");
}

function promptMessage(stale) {
  return `Checklist out of date: ${listing(stale)} is older than the latest changes in this chat. Update it with the next step that finishes.`;
}

function noteAgents(event, ctx, log) {
  if (!event.agentsRunning && log.heldAt === null) return;
  const entry = { agents: event.agentsRunning, at: Date.now() };
  noteSession(event.sessionId, [entry], ctx.env);
}

function onStop(event, ctx) {
  const log = readSession(event.sessionId, ctx.env);
  noteAgents(event, ctx, log);
  if (event.agentsRunning || event.continuation) return null;
  const found = inspectStop(event, ctx, log);
  const hold = found.unsaved.length > 0;
  if (!hold && found.issues.length === 0) return null;
  const action = hold && event.harness === "claude" ? "block" : "warn";
  return { action, message: stopMessage(found) };
}

function onPrompt(event, ctx) {
  if (!event.turnStart) return null;
  const log = readSession(event.sessionId, ctx.env);
  if (log.heldAt !== null) return null;
  const stale = staleChecklists(ctx, log);
  if (stale.length === 0) return null;
  return { action: "warn", message: promptMessage(stale) };
}

function onPreTool(event, ctx) {
  recordWork(event, ctx);
  return null;
}

const HANDLERS = { "pre-tool": onPreTool, prompt: onPrompt, stop: onStop };

export const checklist = {
  key: "checklist",
  events: Object.keys(HANDLERS),
  run(event, ctx) {
    if (event.subagent && event.event !== "pre-tool") return null;
    return HANDLERS[event.event](event, ctx);
  },
};
