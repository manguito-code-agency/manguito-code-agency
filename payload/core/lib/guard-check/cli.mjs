import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { resolveWorkspace } from "../compiler/workspace.mjs";
import { engineOfCore } from "../workspace-trust.mjs";
import { GuardCheckError, resolveBase } from "./base.mjs";
import { corpusShips, loadCorpus } from "./corpus.mjs";
import { runDifferential } from "./differential.mjs";
import { ALLOWABLE, runFuzz } from "./fuzz.mjs";
import {
  diffDetail,
  diffSummary,
  findingLines,
  fuzzDetail,
  fuzzSummary,
  weakerLines,
} from "./report.mjs";
import { currentCore } from "./world.mjs";

export const usage = [
  "mca.mjs guard diff [--base <tag|version>] [--generate <n>] [--seed <n>] [--workspace <dir>]",
  "mca.mjs guard fuzz [--seed <n>] [--count <n>] [--allow nice] [--workspace <dir>]",
].join("\n");

const DEFAULT_GENERATE = 500;
const DEFAULT_COUNT = 200;
const DEFAULT_SEED = 1;

function count(text, fallback) {
  if (text === undefined) return fallback;
  const value = Number(text);
  return Number.isInteger(value) && value >= 0 ? value : null;
}

function logDirectory(workspaceOption) {
  if (workspaceOption !== undefined || engineOfCore(currentCore) !== null) {
    let workspace = null;
    try {
      workspace = resolveWorkspace({
        workspace: workspaceOption,
        cwd: process.cwd(),
      });
    } catch (error) {
      if (workspaceOption !== undefined) throw error;
    }
    if (workspace !== null) {
      const dir = join(workspace, ".agents", "state", "logs");
      mkdirSync(dir, { recursive: true });
      return dir;
    }
  }
  return mkdtempSync(join(tmpdir(), "mca-guard-log-"));
}

function writeLog(name, lines, workspaceOption) {
  const stamp = new Date()
    .toISOString()
    .replace(/\.\d+Z$/, "")
    .replace(/[-:]/g, "")
    .replace("T", "-");
  const path = join(logDirectory(workspaceOption), `${name}-${stamp}.log`);
  writeFileSync(path, `${lines.join("\n")}\n`);
  return path;
}

function write(lines) {
  process.stdout.write(`${lines.join("\n")}\n`);
}

function fail(message) {
  process.stderr.write(`${message}\n`);
  return 2;
}

function failUsage() {
  return fail(`Usage: ${usage.split("\n").join("\n       ")}`);
}

async function runDiff(values) {
  const generate = count(values.generate, DEFAULT_GENERATE);
  const seed = count(values.seed, DEFAULT_SEED);
  if (generate === null || seed === null) return failUsage();
  const base = resolveBase({ spec: values.base });
  try {
    const shipped = corpusShips();
    const result = await runDifferential({
      baseRoot: base.root,
      corpus: shipped ? loadCorpus() : [],
      generate: shipped || generate > 0 ? generate : DEFAULT_GENERATE,
      seed,
    });
    const corpusLine = shipped
      ? "corpus: shipped corpus plus seeded generated commands"
      : "corpus: not shipped here (over 256 KB), seeded generated commands only";
    const log = writeLog(
      "guard-diff",
      [
        corpusLine,
        ...diffDetail({ label: base.label, seed, result, strongerLimit: 200 }),
      ],
      values.workspace,
    );
    write([
      `base: ${base.label}`,
      corpusLine,
      diffSummary(result),
      ...weakerLines(result),
      `log: ${log}`,
    ]);
    return result.weaker.length === 0 ? 0 : 1;
  } finally {
    base.cleanup();
  }
}

async function runFuzzCommand(values) {
  const options = {
    seed: count(values.seed, DEFAULT_SEED),
    count: count(values.count, DEFAULT_COUNT),
    allow: values.allow ?? [],
  };
  const unknown = options.allow.filter((name) => !ALLOWABLE.includes(name));
  if (options.seed === null || options.count === null || unknown.length > 0) {
    return failUsage();
  }
  const result = await runFuzz(options);
  const log = writeLog(
    "guard-fuzz",
    fuzzDetail(options, result),
    values.workspace,
  );
  write([fuzzSummary(options, result), ...findingLines(result), `log: ${log}`]);
  return result.findings.length === 0 ? 0 : 1;
}

export async function runGuardCommand(argv) {
  const [name, ...rest] = argv;
  const modes = { diff: runDiff, fuzz: runFuzzCommand };
  if (!Object.hasOwn(modes, name)) return failUsage();
  let parsed;
  try {
    parsed = parseArgs({
      args: rest,
      options: {
        base: { type: "string" },
        generate: { type: "string" },
        seed: { type: "string" },
        count: { type: "string" },
        allow: { type: "string", multiple: true },
        workspace: { type: "string" },
      },
    });
  } catch {
    return failUsage();
  }
  try {
    return await modes[name](parsed.values);
  } catch (error) {
    if (error instanceof GuardCheckError) return fail(`mca: ${error.message}`);
    throw error;
  }
}
