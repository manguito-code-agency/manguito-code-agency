import { fileURLToPath } from "node:url";
import { ALLOWABLE, runFuzz } from "../payload/core/lib/guard-check/fuzz.mjs";
import { fuzzDetail } from "../payload/core/lib/guard-check/report.mjs";

function parseArgs(argv) {
  const options = { seed: 1, count: 200, allow: [] };
  for (let index = 0; index < argv.length; index += 2) {
    if (argv[index] === "--seed") options.seed = Number(argv[index + 1]);
    if (argv[index] === "--count") options.count = Number(argv[index + 1]);
    if (argv[index] === "--allow") options.allow.push(argv[index + 1]);
  }
  return options;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const unknown = options.allow.filter((name) => !ALLOWABLE.includes(name));
  if (unknown.length > 0) {
    process.stderr.write(`unknown --allow value: ${unknown.join(", ")}\n`);
    return 2;
  }
  const result = await runFuzz(options);
  process.stdout.write(`${fuzzDetail(options, result).join("\n")}\n`);
  return result.findings.length === 0 ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = await main();
}
