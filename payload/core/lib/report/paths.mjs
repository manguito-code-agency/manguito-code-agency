import { lstatSync, statSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { canonicalPath } from "../canonical-path.mjs";
import { plainProblem } from "../safe-path.mjs";

export const REPORTS_REL = ".agents/state/reports";

const SEGMENT = /^[A-Za-z0-9._-]+$/;

export const isPlainName = (name) => SEGMENT.test(name);

export class ReportPathError extends Error {
  constructor(rule, rel) {
    super(`${rel} ${rule}`);
    this.name = "ReportPathError";
    this.rule = rule;
    this.rel = rel;
  }
}

function insideRoot(root, target) {
  const rel = relative(root, target);
  if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`)) return null;
  if (isAbsolute(rel)) return null;
  return rel.split(sep).join("/");
}

function candidateRoots(workspace) {
  const roots = [resolve(workspace)];
  try {
    roots.push(canonicalPath(workspace));
  } catch {
    return roots;
  }
  return [...new Set(roots)];
}

function identityOf(path) {
  try {
    const stat = statSync(path, { bigint: true });
    return stat.ino === 0n ? null : `${stat.dev}:${stat.ino}`;
  } catch {
    return null;
  }
}

function heldByIdentity(workspace, abs) {
  const own = identityOf(workspace);
  if (own === null) return false;
  for (let at = resolve(abs); ; at = dirname(at)) {
    if (identityOf(at) === own) return true;
    if (dirname(at) === at) return false;
  }
}

export function withinWorkspace(workspace, abs) {
  const spelled = candidateRoots(workspace).some((root) => {
    const rel = relative(root, abs);
    return (
      rel === "" ||
      (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
    );
  });
  return spelled || heldByIdentity(workspace, abs);
}

export function locate(workspace, cwd, target) {
  const abs = resolve(cwd, target);
  for (const root of candidateRoots(workspace)) {
    const rel = insideRoot(root, abs);
    if (rel !== null) return { root, rel };
  }
  return null;
}

function underReports(rel) {
  return rel === REPORTS_REL || rel.startsWith(`${REPORTS_REL}/`);
}

function statOf(abs) {
  return lstatSync(abs, { throwIfNoEntry: false });
}

export function confine({ workspace, cwd, target, kind = "any" }) {
  const found = locate(workspace, cwd, target);
  if (found === null || !underReports(found.rel)) {
    throw new ReportPathError("outside-reports", target);
  }
  const { root, rel } = found;
  if (!rel.split("/").every(isPlainName)) {
    throw new ReportPathError("bad-name", rel);
  }
  const abs = resolve(root, ...rel.split("/"));
  const linked = plainProblem(root, rel, { kind: "folder" });
  if (linked !== null) {
    const rule = linked.code === "NOT_A_FILE" ? "not-a-file" : "symlink";
    throw new ReportPathError(rule, rel);
  }
  const stat = statOf(abs);
  if (stat === undefined) throw new ReportPathError("missing", rel);
  if (stat.isSymbolicLink()) throw new ReportPathError("symlink", rel);
  const isFolder = stat.isDirectory();
  if (isFolder && kind === "file") throw new ReportPathError("not-a-file", rel);
  if (!isFolder && !stat.isFile()) throw new ReportPathError("not-a-file", rel);
  if (!isFolder && !rel.toLowerCase().endsWith(".html")) {
    throw new ReportPathError("not-html", rel);
  }
  return { root, rel, abs, isFolder };
}
