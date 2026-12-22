import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  GuardCheckError,
  resolveBase,
} from "../payload/core/lib/guard-check/base.mjs";
import {
  compactCorpus,
  corpusFile,
  loadCorpus,
} from "../payload/core/lib/guard-check/corpus.mjs";
import { runDifferential } from "../payload/core/lib/guard-check/differential.mjs";
import { diffDetail } from "../payload/core/lib/guard-check/report.mjs";

function parseArgs(argv) {
  const options = {
    generate: 0,
    seed: 1,
    corpus: corpusFile,
    raw: [],
    keep: [],
  };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    const value = argv[index + 1];
    if (flag === "--base") options.base = value;
    else if (flag === "--generate") options.generate = Number(value);
    else if (flag === "--seed") options.seed = Number(value);
    else if (flag === "--corpus") options.corpus = resolve(value);
    else if (flag === "--compact") options.raw.push(resolve(value));
    else if (flag === "--keep") options.keep.push(resolve(value));
    else if (flag === "--budget") options.budget = Number(value);
    else if (flag === "--out") options.out = resolve(value);
    else continue;
    index += 1;
  }
  return options;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.raw.length > 0) {
    const count = compactCorpus(options.raw, options.out ?? corpusFile, {
      keep: options.keep,
      ...(options.budget === undefined ? {} : { budgetBytes: options.budget }),
    });
    process.stdout.write(`corpus: ${count} commands\n`);
    return 0;
  }
  if (!existsSync(options.corpus)) {
    process.stderr.write(`corpus ${options.corpus} is missing\n`);
    return 2;
  }
  let base;
  try {
    base = resolveBase({ spec: options.base });
  } catch (error) {
    if (!(error instanceof GuardCheckError)) throw error;
    process.stderr.write(`${error.message}\n`);
    return 2;
  }
  try {
    const result = await runDifferential({
      baseRoot: base.root,
      corpus: loadCorpus(options.corpus),
      generate: options.generate,
      seed: options.seed,
    });
    const lines = diffDetail({
      label: base.label,
      seed: options.seed,
      result,
    });
    process.stdout.write(`${lines.join("\n")}\n`);
    return result.weaker.length === 0 ? 0 : 1;
  } finally {
    base.cleanup();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = await main();
}
