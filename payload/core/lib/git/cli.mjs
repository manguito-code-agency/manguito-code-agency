import { lstatSync, realpathSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { resolveWorkspace } from "../compiler/workspace.mjs";
import { loadKitSafe } from "../hooks/config.mjs";
import { readRegularFile } from "../hooks/regular-file.mjs";
import { findMemorySecret } from "../hooks/secrets.mjs";
import { stripUnprintable } from "../printable.mjs";
import { resolveInWorkspace, SafePathError } from "../safe-path.mjs";
import {
  COMMIT_MODE,
  commitCheck,
  formatChecks,
  hasRefusal,
  MODES,
  resolveRepo,
  runChecks,
  UsageError,
} from "./check.mjs";
import { isBranchName } from "./repo.mjs";

export const usage = `mca.mjs git check <repo> --for <${MODES.join("|")}> [--base <branch>] [--on <branch>] [--workspace <dir>]\n       mca.mjs git check <repo> --for ${COMMIT_MODE} --message-file <file> [--workspace <dir>]\n       mca.mjs git redact <file> [--workspace <dir>]`;

const MAX_FILE_BYTES = 64 * 1024;
const MAX_REDACT_LINES = 200;
const MAX_LINE_CHARS = 200;
const WITHHELD = "(line withheld: looks like a secret)";

function redactLines(text) {
  return text
    .split("\n")
    .filter((line) => line.trim() !== "")
    .slice(0, MAX_REDACT_LINES)
    .map((line) => {
      if (findMemorySecret(line) !== null) return WITHHELD;
      return stripUnprintable(line).slice(0, MAX_LINE_CHARS);
    });
}

function readInside(workspace, target, cwd) {
  return readInsideFile(workspace, target, cwd).text;
}

function readInsideFile(workspace, target, cwd) {
  const root = realpathSync.native(workspace);
  const abs = isAbsolute(target) ? resolve(target) : resolve(cwd, target);
  const rel = relative(root, abs);
  if (
    rel === "" ||
    rel.startsWith(`..${sep}`) ||
    rel === ".." ||
    isAbsolute(rel)
  ) {
    throw new UsageError("the file must be inside the workspace");
  }
  let path;
  try {
    path = resolveInWorkspace(root, rel, { leaf: "self" });
  } catch (error) {
    if (error instanceof SafePathError) throw new UsageError(error.message);
    throw error;
  }
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat === undefined || !stat.isFile()) {
    throw new UsageError(`${rel} is not a regular file`);
  }
  const text = readRegularFile(path, MAX_FILE_BYTES);
  if (text === null) {
    throw new UsageError(
      `${rel} is over ${MAX_FILE_BYTES} bytes or unreadable`,
    );
  }
  return { text, path };
}

function runCommitCheck({ positionals, values, workspace, cwd, write }) {
  const file = values["message-file"];
  if (
    positionals.length !== 2 ||
    file === undefined ||
    values.base !== undefined
  ) {
    throw new UsageError("");
  }
  const repo = resolveRepo(workspace, positionals[1], cwd);
  const message = readInsideFile(workspace, file, cwd);
  const checks = commitCheck({
    repo,
    kit: loadKitSafe(workspace),
    text: message.text,
    messageFile: message.path,
  });
  write(`${formatChecks(checks).join("\n")}\n`);
  if (hasRefusal(checks)) return 1;
  return 0;
}

function runCheck(args) {
  if (args.values.for === COMMIT_MODE) return runCommitCheck(args);
  return runModeCheck(args);
}

function runModeCheck({ positionals, values, workspace, cwd, write }) {
  const mode = values.for;
  const base = values.base ?? null;
  const agreed = values.on ?? null;
  if (
    positionals.length !== 2 ||
    !MODES.includes(mode) ||
    values["message-file"] !== undefined
  ) {
    throw new UsageError("");
  }
  for (const [flag, name] of [
    ["--base", base],
    ["--on", agreed],
  ]) {
    if (name !== null && !isBranchName(name)) {
      throw new UsageError(
        `${flag} ${stripUnprintable(name)} is not a branch name`,
      );
    }
  }
  const repo = resolveRepo(workspace, positionals[1], cwd);
  const checks = runChecks({
    workspace,
    repo,
    mode,
    kit: loadKitSafe(workspace),
    baseOverride: base,
    agreed,
  });
  write(`${formatChecks(checks).join("\n")}\n`);
  if (hasRefusal(checks)) return 1;
  return 0;
}

function runRedact({ positionals, workspace, cwd, write }) {
  if (positionals.length !== 2) throw new UsageError("");
  const lines = redactLines(readInside(workspace, positionals[1], cwd));
  write(`${lines.join("\n")}\n`);
  return 0;
}

const ACTIONS = { check: runCheck, redact: runRedact };

export function runGitCommand(argv, deps = {}) {
  const write = deps.write ?? ((text) => process.stdout.write(text));
  const writeErr = deps.writeErr ?? ((text) => process.stderr.write(text));
  const cwd = deps.cwd ?? process.cwd();
  try {
    const { positionals, values } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        for: { type: "string" },
        base: { type: "string" },
        on: { type: "string" },
        "message-file": { type: "string" },
        workspace: { type: "string" },
      },
    });
    const action = Object.hasOwn(ACTIONS, positionals[0] ?? "")
      ? ACTIONS[positionals[0]]
      : null;
    if (action === null) throw new UsageError("");
    const workspace = resolveWorkspace({ workspace: values.workspace, cwd });
    return action({ positionals, values, workspace, cwd, write });
  } catch (error) {
    const parseProblem = String(error.code).startsWith("ERR_PARSE_ARGS");
    if (!(error instanceof UsageError) && !parseProblem) throw error;
    const reason =
      error.message === "" ? "" : `${stripUnprintable(error.message)}\n`;
    writeErr(`${reason}Usage: ${usage}\n`);
    return 2;
  }
}
