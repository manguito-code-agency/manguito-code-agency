import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sha256 } from "../digest.mjs";
import { isUnprintable, stripUnprintable } from "../printable.mjs";
import { assertPlain, readPlainFile } from "../safe-path.mjs";

export const STAGED_JOBS = ["create", "comment", "progress", "link-pr", "move"];
const FOLDER = ".agents/state/tracker";
const BODY_LIMIT = 60_000;
const NAMES_PER_DAY = 1000;
const AFTER = /^\d{4}-\d{2}-\d{2}-[A-Za-z0-9._-]{1,120}\.md$/;
const ISSUE = /^([1-9]\d{0,8}|[A-Za-z][A-Za-z0-9]{0,9}-\d{1,7})$/;
const REPO =
  /^(?:\.\/)?(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9._-]*(?:\/[A-Za-z0-9._-]+)*$/;

const string = (value) => (typeof value === "string" ? value : "");

const line = (value, max) =>
  stripUnprintable(string(value).replace(/\s+/g, " ")).trim().slice(0, max);

const block = (value) =>
  [...string(value).replace(/\r\n?/g, "\n")]
    .filter((char) => char === "\n" || !isUnprintable(char))
    .join("")
    .slice(0, BODY_LIMIT)
    .trim();

function pointer(job, request) {
  if (job === "create") return { issue: "new" };
  const named = line(request.issue, 160).replace(/^#/, "");
  if (AFTER.test(named)) return { issue: "new", after: named };
  if (ISSUE.test(named)) return { issue: named.toUpperCase() };
  return { issue: "new", unknown: named };
}

function bodyOf(job, request) {
  if (job === "move") return line(request.state, 40);
  if (job === "link-pr") return line(request.title, 200) || "Pull request";
  return block(request.body);
}

function entryOf(job, request, detail, at) {
  const { unknown, ...place } = pointer(job, request);
  const pr = line(request.pr, 500);
  const repo = line(request.repo, 200);
  const title = job === "create" ? line(request.title, 256) : "";
  const body = bodyOf(job, request);
  const hash = sha256(`${title}\0${body}`).slice(0, 16);
  return {
    head: {
      job,
      ...place,
      key: [job, place.issue, pr, hash].join(":"),
      pr: pr.startsWith("https://") ? pr : "",
      repo: REPO.test(repo) ? repo : "",
      branch: line(request.branch, 200),
      reason: "provider-error",
      tries: 0,
      created: at,
      updated: at,
      title,
      assign: request.assign === true ? "true" : "",
      detail: unknown ? `${detail}; issue given as ${unknown}` : detail,
    },
    body,
  };
}

function render({ head, body }) {
  const lines = Object.entries(head)
    .filter(([, value]) => value !== "" && value !== undefined)
    .map(([key, value]) => `${key}: ${value}`);
  return `---\n${lines.join("\n")}\n---\n${body}\n`;
}

function folderIn(workspace, name) {
  const rel = `${FOLDER}/${name}`;
  assertPlain(workspace, rel, { kind: "folder" });
  return join(workspace, ...rel.split("/"));
}

export function pendingNames(workspace) {
  try {
    return readdirSync(folderIn(workspace, "pending"));
  } catch {
    return [];
  }
}

const IDENTITY = ["job", "issue", "after", "pr", "title", "branch"];
const OWNER_NAME = /^[^./][^/]*\/[^/]+$/;

function sameRepo(value, repo) {
  if (value("reason") === "provider-error") return value("repo") === repo;
  if (!OWNER_NAME.test(repo)) return true;
  return [value("repo"), value("target")].includes(repo);
}

function sameEntry(raw, { head, body }) {
  const end = raw.indexOf("\n---\n");
  const lines = raw.slice(0, end).split("\n");
  const value = (key) =>
    lines.find((item) => item.startsWith(`${key}: `))?.slice(key.length + 2) ??
    "";
  return (
    raw.endsWith(`\n---\n${body}\n`) &&
    IDENTITY.every((key) => value(key) === (head[key] ?? "")) &&
    sameRepo(value, head.repo ?? "")
  );
}

function writtenByProvider(workspace, before, entry) {
  return pendingNames(workspace)
    .filter((name) => !before.includes(name))
    .find((name) => {
      try {
        const raw = readPlainFile(workspace, `${FOLDER}/pending/${name}`);
        return sameEntry(raw, entry);
      } catch {
        return false;
      }
    });
}

export function stageProviderError({
  workspace,
  job,
  request,
  detail,
  before,
  now = Date.now,
}) {
  const at = new Date(now()).toISOString();
  const entry = entryOf(job, request, line(detail, 200), at);
  const existing = writtenByProvider(workspace, before, entry);
  if (existing !== undefined) return existing;
  const pending = folderIn(workspace, "pending");
  const done = folderIn(workspace, "done");
  mkdirSync(pending, { recursive: true, mode: 0o700 });
  const stem = `${at.slice(0, 10)}-${entry.head.issue}-${job}`;
  for (let n = 1; n <= NAMES_PER_DAY; n += 1) {
    const name = `${stem}-${n}.md`;
    if (existsSync(join(done, name))) continue;
    try {
      writeFileSync(join(pending, name), render(entry), {
        flag: "wx",
        mode: 0o600,
      });
      return name;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
  }
  throw new Error("too many staged entries with the same name today");
}
