import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, join, resolve } from "node:path";
import { runGit } from "../git/repo.mjs";
import { buildContext } from "../hooks/config.mjs";
import { ensureHooksDir, hooksDir, isPrivateDir } from "../hooks/queue.mjs";
import { readRegularFile } from "../hooks/regular-file.mjs";
import { answerEntries, readAnswer } from "./ask-answer.mjs";
import { notTypedIds, promptSource } from "./ask-origin.mjs";
import {
  actionsIn,
  foldText,
  holdsBack,
  INTENTS,
  isBareYes,
  NOTE_ONLY,
  ownerParts,
  readPart,
  tokens,
} from "./ask-words.mjs";

export { INTENTS };

const MAX_RECORD_BYTES = 8192;
const MAX_ENTRIES = 8;
const MAX_DONE = 16;
const MAX_QUOTES = 6;
const MAX_REPO_CHARS = 64;
const MAX_SCAN_ENTRIES = 500;
const FALLBACK_MS = 10 * 60_000;
const STALE_MS = 24 * 60 * 60_000;
const REFLOG_ENTRIES = 200;
const SESSION_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RECORD_NAME = /^[0-9a-f]{32}\.json$/;
const MAX_MARKER_BYTES = 128;
const RESULT_KEYS = new Set(["questions", "answers", "annotations"]);

const ACCEPTS = {
  checkpoint: ["checkpoint"],
  push: ["push", "ship"],
  ship: ["ship", "push"],
  draft: ["draft"],
  send: ["send"],
};

const REFUSED_BY = {
  checkpoint: ["checkpoint"],
  push: ["push", "checkpoint"],
  ship: ["ship", "push", "checkpoint"],
  draft: ["draft", "push", "checkpoint"],
  send: ["send"],
};

const LIFTED_BY = {
  checkpoint: ["checkpoint", "push", "ship", "draft"],
  push: ["push", "ship", "draft"],
  ship: ["ship"],
  draft: ["draft"],
  send: ["send"],
};

const REFLOG_PROOF = {
  checkpoint: /^(?:commit|cherry-pick)\b/,
  push: /^update by push$/,
  ship: /^update by push$/,
  draft: /^update by push$/,
};

const QUESTIONS = {
  checkpoint: "Commit",
  push: "Push",
  ship: "Ship",
  draft: "Open a draft pull request for",
  send: "Send the tracker update for",
};

const WHY_NOT = {
  nothing: (intent) => `nothing you wrote in this chat asks for ${intent}`,
  refusal: (intent) => `your newest words say no or wait on ${intent}`,
  used: (intent) => `your yes for ${intent} was already used`,
  expired: (intent) => `your yes for ${intent} is more than 24 hours old`,
  unread: () => "your answer in the question tool could not be read",
};

export function canonicalWorkspace(workspace) {
  try {
    return realpathSync.native(workspace);
  } catch {
    return resolve(workspace);
  }
}

export function recordKey(sessionId, workspace) {
  return createHash("sha256")
    .update(`${sessionId}\n${canonicalWorkspace(workspace)}`)
    .digest("hex")
    .slice(0, 32);
}

function askedDirFor(env, { create }) {
  if (!create) {
    const dir = join(hooksDir(env), "asked");
    return isPrivateDir(dir) ? dir : null;
  }
  const parent = ensureHooksDir(env);
  if (parent === null) return null;
  const dir = join(parent, "asked");
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  } catch {
    return null;
  }
  return isPrivateDir(dir) ? dir : null;
}

function sweep(dir, now) {
  let names;
  try {
    names = readdirSync(dir).slice(0, MAX_SCAN_ENTRIES);
  } catch {
    return;
  }
  for (const name of names) {
    try {
      const path = join(dir, name);
      if (now - lstatSync(path).mtimeMs > STALE_MS) unlinkSync(path);
    } catch {
      continue;
    }
  }
}

function removeRecord(path) {
  try {
    unlinkSync(path);
  } catch {
    return;
  }
}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

const isText = (value) => typeof value === "string";

function isSaid(entry) {
  return (
    isObject(entry) &&
    Number.isFinite(entry.at) &&
    Number.isFinite(entry.turn) &&
    Array.isArray(entry.parts) &&
    entry.parts.every(isText) &&
    (entry.q === undefined || isText(entry.q)) &&
    (entry.id === undefined || isText(entry.id))
  );
}

function isDone(entry) {
  return (
    isObject(entry) &&
    Number.isFinite(entry.at) &&
    Object.hasOwn(ACCEPTS, entry.intent) &&
    (entry.repo === null || isText(entry.repo))
  );
}

function isShapeOk(value) {
  return (
    isObject(value) &&
    value.v === 3 &&
    isText(value.workspace) &&
    Number.isFinite(value.at) &&
    Number.isFinite(value.turn) &&
    Array.isArray(value.said) &&
    value.said.every(isSaid) &&
    Array.isArray(value.done) &&
    value.done.every(isDone) &&
    (value.log === undefined || isText(value.log))
  );
}

export function readAskedRecord(path) {
  try {
    if (!lstatSync(path).isFile()) return null;
  } catch {
    return null;
  }
  const text = readRegularFile(path, MAX_RECORD_BYTES);
  if (text === null) return null;
  try {
    const value = JSON.parse(text);
    return isShapeOk(value) ? value : null;
  } catch {
    return null;
  }
}

function writeText(path, body, now) {
  const temp = `${path}.${process.pid}.${now}.tmp`;
  try {
    writeFileSync(temp, body, { flag: "wx", mode: 0o600 });
    renameSync(temp, path);
  } catch {
    removeRecord(temp);
    return false;
  }
  return true;
}

const fresh = (now) => (entry) => now - entry.at <= STALE_MS;

function writeRecord(path, record, now) {
  const said = record.said.filter(fresh(now)).slice(-MAX_ENTRIES);
  const done = record.done.filter(fresh(now)).slice(-MAX_DONE);
  const body = () => JSON.stringify({ ...record, said, done });
  while (said.length > 1 && Buffer.byteLength(body()) > MAX_RECORD_BYTES) {
    said.shift();
  }
  if (Buffer.byteLength(body()) > MAX_RECORD_BYTES) {
    removeRecord(path);
    return false;
  }
  return writeText(path, body(), now);
}

function emptyRecord(root) {
  return { v: 3, workspace: root, at: 0, turn: 0, said: [], done: [] };
}

function addTurn(
  { env, sessionId, workspace, now },
  entries,
  { unread = false, log } = {},
) {
  const create = entries.length > 0 || unread;
  const dir = askedDirFor(env, { create });
  if (dir === null) return !create;
  sweep(dir, now);
  const root = canonicalWorkspace(workspace);
  const path = join(dir, `${recordKey(sessionId, root)}.json`);
  const previous = readAskedRecord(path);
  if (previous === null && !create) return true;
  const record = previous ?? emptyRecord(root);
  const turn = record.turn + 1;
  const said = [
    ...record.said,
    ...entries.map((entry) => ({ at: now, turn, ...entry })),
  ];
  const next = { ...record, at: now, turn, said };
  if (unread) next.unread = now;
  if (log !== undefined) next.log = log;
  return writeRecord(path, next, now);
}

export function recordAsk({
  message,
  promptId = "",
  transcriptPath = "",
  extraPhrases = null,
  now = Date.now(),
  ...call
}) {
  const own = ownerParts(message, extraPhrases);
  if (own === null) return true;
  const { id, log } = promptSource(promptId, transcriptPath);
  const { parts, open } = own;
  const entry = { parts, ...(open && { open }), ...(id && { id }) };
  return addTurn({ ...call, now }, parts.length > 0 ? [entry] : [], { log });
}

function digest(value) {
  return createHash("sha256").update(value).digest("hex");
}

function questionsDigest(questions) {
  if (!Array.isArray(questions)) return null;
  return digest(
    JSON.stringify(
      questions.map((one) => [
        one?.question,
        one?.header ?? "",
        Array.isArray(one?.options)
          ? one.options.map((option) => option?.label)
          : [],
        one?.multiSelect === true,
      ]),
    ),
  );
}

function markerPath(dir, { sessionId, workspace, toolUseId }) {
  const key = recordKey(sessionId, canonicalWorkspace(workspace));
  return join(dir, `${key}.${digest(toolUseId).slice(0, 32)}.question`);
}

export function noteQuestion({ env, now = Date.now(), questions, ...call }) {
  const seen = questionsDigest(questions);
  if (seen === null || call.sessionId === "" || call.toolUseId === "") return;
  const dir = askedDirFor(env, { create: true });
  if (dir === null) return;
  sweep(dir, now);
  writeText(markerPath(dir, call), JSON.stringify(seen), now);
}

function takeQuestion(env, call) {
  if (call.sessionId === "" || call.toolUseId === "") return null;
  const dir = askedDirFor(env, { create: false });
  if (dir === null) return null;
  const path = markerPath(dir, call);
  const text = readRegularFile(path, MAX_MARKER_BYTES);
  removeRecord(path);
  return text;
}

function isReadable(response, seen) {
  return (
    isObject(response) &&
    Object.keys(response).every((key) => RESULT_KEYS.has(key)) &&
    JSON.stringify(questionsDigest(response.questions)) === seen &&
    isObject(response.answers)
  );
}

export function recordAnswer({
  toolUseId,
  response,
  extraPhrases = null,
  now = Date.now(),
  ...call
}) {
  const seen = takeQuestion(call.env, { ...call, toolUseId });
  if (seen === null) return;
  const readable = isReadable(response, seen);
  const entries = readable ? answerEntries(response, extraPhrases) : [];
  addTurn({ ...call, now }, entries, { unread: !readable });
}

function ownRecord(dir, sessionId, root) {
  const path = join(dir, `${recordKey(sessionId, root)}.json`);
  const record = readAskedRecord(path);
  return record !== null && record.workspace === root ? [{ path, record }] : [];
}

function workspaceRecords(dir, root) {
  let names;
  try {
    names = readdirSync(dir).filter((name) => RECORD_NAME.test(name));
  } catch {
    return [];
  }
  return names.slice(0, MAX_SCAN_ENTRIES).flatMap((name) => {
    const path = join(dir, name);
    const record = readAskedRecord(path);
    return record?.workspace === root ? [{ path, record }] : [];
  });
}

function findRecords({ env, root, now }) {
  const dir = askedDirFor(env, { create: false });
  if (dir === null) return [];
  const claude = env.CLAUDE_CODE_SESSION_ID ?? "";
  if (SESSION_ID.test(claude)) return ownRecord(dir, claude, root);
  const antigravity = env.ANTIGRAVITY_CONVERSATION_ID ?? "";
  if (antigravity !== "") return ownRecord(dir, antigravity, root);
  const recent = (entry) => Math.abs(now - entry.at) <= FALLBACK_MS;
  return workspaceRecords(dir, root).map(({ path, record }) => ({
    path,
    record: { ...record, said: record.said.filter(recent) },
  }));
}

function repoFolders(workspace, kit) {
  return [workspace, ...buildContext({ workspace, kit, env: {} }).repoDirs()];
}

const spaced = (text) =>
  ` ${tokens(foldText(text).replace(/[-_]/g, " ")).join(" ")} `;

function namedIn(text, names) {
  const said = spaced(text);
  return names.filter((name) => said.includes(spaced(name)));
}

function typedOnly(records, env) {
  return records.map(({ path, record }) => {
    const ids = record.said.flatMap((entry) => entry.id ?? []);
    const dropped = notTypedIds({ env, path: record.log, ids });
    const said = record.said.filter((entry) => !dropped.has(entry.id));
    return { path, record: { ...record, said } };
  });
}

function readEntry(entry, extra) {
  if (entry.q !== undefined) return [readAnswer(entry, extra)];
  if (entry.parts.length === 1 && isBareYes(entry.parts[0])) {
    return [{ yes: [], no: [], all: false, bare: true }];
  }
  return entry.parts.flatMap((part) => readPart(part, extra));
}

function eventsFrom(records, { names, extra }) {
  const latest = Math.max(0, ...records.map(({ record }) => record.at));
  return records
    .flatMap(({ record }) =>
      record.said.map((entry) => ({
        entry,
        current: entry.turn === record.turn && entry.at >= latest,
      })),
    )
    .sort((a, b) => a.entry.at - b.entry.at || a.entry.turn - b.entry.turn)
    .flatMap(({ entry, current }) => {
      const repos = namedIn(saidIn(entry), names);
      return readEntry(entry, extra).map((event) => ({
        ...event,
        bare: event.bare === true && current,
        entry,
        repos,
      }));
    });
}

const shares = (list, other) => list.some((one) => other.includes(one));

function judgeEvents(intent, events) {
  const lastAt = (test) => events.findLastIndex(test);
  const request = lastAt((one) => one.bare || shares(one.yes, ACCEPTS[intent]));
  const refused =
    lastAt((one) => one.all && !one.entry.open) > request ||
    REFUSED_BY[intent].some(
      (action) =>
        lastAt((one) => one.no.includes(action)) >
        lastAt((one) => one.bare || shares(one.yes, LIFTED_BY[action])),
    );
  return { refused, request: request < 0 ? null : events[request] };
}

const saidIn = ({ q = "", parts }) => [q, ...parts].join(". ");

function isAbout(intent, event, extra) {
  const actions = [...ACCEPTS[intent], ...REFUSED_BY[intent]];
  return (
    event.bare ||
    event.all ||
    shares(actionsIn(saidIn(event.entry), extra), actions) ||
    event.entry.parts.some(holdsBack)
  );
}

function ageOf(at, now) {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
  const hours = Math.floor(minutes / 60);
  return `${hours} hour${hours === 1 ? "" : "s"} ago`;
}

function quote({ at, q, parts }, now) {
  const words = parts.map((part) => `"${part}"`).join(" ");
  const asked = q === undefined ? "" : `, answering "${q}"`;
  return `${ageOf(at, now)}${asked}: ${words}`;
}

function quotes(intent, events, { request, extra, now }) {
  const about = events.filter(
    (event) => fresh(now)(event.entry) && isAbout(intent, event, extra),
  );
  const newest = [...new Set(about.map((event) => event.entry))].reverse();
  const shown = newest.slice(0, MAX_QUOTES);
  if (request !== null && fresh(now)(request.entry)) {
    if (!shown.includes(request.entry)) shown.push(request.entry);
  }
  const no = events.findLast(
    (one) => one.all || shares(one.no, REFUSED_BY[intent]),
  );
  if (no !== undefined && fresh(now)(no.entry) && !shown.includes(no.entry)) {
    shown.push(no.entry);
  }
  if (shown.length === 0) return "";
  const list = shown.map((entry) => quote(entry, now)).join("; ");
  return ` Your words, newest first: ${list}.`;
}

function usedInRepo(repo, { intent, since, spans }) {
  const log = runGit(repo, [
    "log",
    "-g",
    "--date=unix",
    "--format=%gd%x09%gs",
    "-n",
    String(REFLOG_ENTRIES),
    "--branches",
    "--remotes",
    "HEAD",
  ]);
  return log.out.split("\n").some((line) => {
    const found = /@\{(\d+)\}\t(.*)$/.exec(line);
    if (found === null || !REFLOG_PROOF[intent]?.test(found[2])) return false;
    const at = Number(found[1]);
    return at >= since && !spans.some(([from, to]) => at >= from && at <= to);
  });
}

const seconds = (ms) => Math.floor(ms / 1000);
const sameRepo = (one, other) => one.toLowerCase() === other.toLowerCase();

const draftOnly = (entry) =>
  actionsIn(saidIn(entry)).includes("draft") && !/\bship/i.test(saidIn(entry));

function servedBy(intent, request) {
  if (intent === "push") return ["push", "ship"];
  return intent === "ship" && draftOnly(request.entry)
    ? ["ship", "draft"]
    : [intent];
}

function draftSpans(marks, events) {
  const drafts = marks
    .filter((mark) => mark.intent === "draft")
    .sort((a, b) => a.at - b.at);
  return drafts.flatMap((mark, index) => {
    const spent = drafts[index - 1]?.at ?? 0;
    const yes = events.findLast(
      (one) =>
        one.yes.includes("draft") &&
        one.entry.at > spent &&
        one.entry.at <= mark.at,
    );
    return yes ? [[seconds(yes.entry.at), seconds(mark.at)]] : [];
  });
}

function wasUsed(intent, request, { records, folders, repo, events }) {
  const marks = records
    .flatMap(({ record }) => record.done)
    .filter(
      (mark) =>
        repo === null || mark.repo === null || sameRepo(mark.repo, repo),
    );
  const served = servedBy(intent, request);
  const { at } = request.entry;
  if (marks.some((mark) => served.includes(mark.intent) && mark.at >= at)) {
    return true;
  }
  const spans = intent === "ship" ? draftSpans(marks, events) : [];
  const wanted = repo === null ? request.repos : [repo];
  const named = folders.filter((dir) => wanted.includes(basename(dir)));
  return (named.length > 0 || repo !== null ? named : folders)
    .filter((dir) => existsSync(join(dir, ".git")))
    .some((dir) => usedInRepo(dir, { intent, since: seconds(at), spans }));
}

function reasonAgainst(intent, { refused, request }, context) {
  if (refused) return "refusal";
  const unread = context.records.some(
    ({ record }) => record.unread > (request?.entry.at ?? 0),
  );
  if (unread) return "unread";
  if (request === null) return "nothing";
  const { at } = request.entry;
  if (!fresh(context.now)(request.entry) || at - context.now > FALLBACK_MS) {
    return "expired";
  }
  return wasUsed(intent, request, context) ? "used" : null;
}

function addDone(records, mark, now) {
  for (const { path } of records) {
    const stored = readAskedRecord(path);
    if (stored === null) continue;
    writeRecord(path, { ...stored, done: [...stored.done, mark] }, now);
  }
}

function dropStale(records, now) {
  for (const { path, record } of records) {
    if (record.said.every(fresh(now))) continue;
    const stored = readAskedRecord(path);
    if (stored !== null) writeRecord(path, stored, now);
  }
}

const repoName = (repo) =>
  repo === null ? null : basename(repo).slice(0, MAX_REPO_CHARS);

const knownRepo = (name, names) =>
  (name && names.find((one) => sameRepo(one, name))) || null;

export function markDone(
  intent,
  { env, workspace, kit, repo = null, now = Date.now() },
) {
  if (NOTE_ONLY.includes(intent)) {
    return answer("ok", intent, null, `${intent} needs no record`);
  }
  const root = canonicalWorkspace(workspace);
  const names = repoFolders(root, kit).map((dir) => basename(dir));
  const known = knownRepo(repoName(repo), names);
  const records = findRecords({ env, root, now });
  addDone(records, { at: now, intent, repo: known }, now);
  return {
    verdict: "ok",
    intent,
    matched: null,
    detail: `${intent} noted as done`,
  };
}

const answer = (verdict, intent, matched, detail) => ({
  verdict,
  intent,
  matched,
  detail,
});

export function askedVerdict(
  intent,
  { env, workspace, kit, repo = null, now = Date.now() },
) {
  if (NOTE_ONLY.includes(intent)) {
    return answer("ok", intent, null, `${intent} needs no record`);
  }
  if (
    kit?.gates?.ownerAsk?.enabled !== true ||
    env.MCA_SKIP_OWNER_ASK === "1"
  ) {
    const detail = "not recorded (gates.ownerAsk is off)";
    return answer("warn", intent, null, detail);
  }
  const root = canonicalWorkspace(workspace);
  const named = repoName(repo);
  const records = typedOnly(findRecords({ env, root, now }), env);
  const folders = repoFolders(root, kit);
  const extra = kit?.rules?.git?.askPhrases ?? null;
  const names = folders.map((dir) => basename(dir));
  const known = knownRepo(named, names);
  const events = eventsFrom(records, { names, extra }).filter(
    (one) =>
      known === null || one.repos.length === 0 || one.repos.includes(known),
  );
  const judged = judgeEvents(intent, events);
  const why = reasonAgainst(intent, judged, {
    records,
    folders,
    events,
    repo: known,
    now,
  });
  const context = { request: judged.request, extra, now };
  const said = quotes(intent, events, context);
  dropStale(records, now);
  if (why !== null) {
    const ask = `${QUESTIONS[intent]} ${known ?? "it"} now?`;
    const detail = `${WHY_NOT[why](intent)}.${said} Ask the owner one yes or no question such as "${ask}"`;
    return answer("refuse", intent, null, detail);
  }
  if (intent === "send") {
    addDone(records, { at: now, intent, repo: known }, now);
  }
  const bare = judged.request.bare
    ? " A bare yes counts only for the question you asked right before it."
    : "";
  const detail = `${intent}.${said}${bare} Go on only if these words ask for this work now.`;
  const matched = judged.request.entry.parts.join(" ");
  return answer("ok", intent, matched, detail);
}
