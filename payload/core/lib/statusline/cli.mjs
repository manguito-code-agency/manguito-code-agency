import { parseJsonObject } from "../json-object.mjs";
import { freshLimits } from "./limits.mjs";
import { writeLimits } from "./store.mjs";

export const usage = "mca.mjs statusline [--pass]";

export const MAX_INPUT_BYTES = 256 * 1024;

const LABELS = { five_hour: "Session", seven_day: "Week" };

function forward(stream, chunk) {
  return new Promise((done) => stream.write(chunk, () => done()));
}

async function readInput(stdin, onChunk) {
  const kept = [];
  let size = 0;
  for await (const chunk of stdin) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    if (size <= MAX_INPUT_BYTES) kept.push(bytes);
    await onChunk(bytes);
  }
  return size > MAX_INPUT_BYTES ? "" : Buffer.concat(kept).toString("utf8");
}

function statusText(limits) {
  return Object.entries(limits)
    .map(
      ([name, window]) =>
        `${LABELS[name]} ${Math.round(window.used_percentage)}% used`,
    )
    .join(" | ");
}

function save(limits, options) {
  if (Object.keys(limits).length === 0) return;
  try {
    writeLimits(limits, options);
  } catch {
    return;
  }
}

export async function runStatuslineCommand(argv, deps = {}) {
  const stdin = deps.stdin ?? process.stdin;
  const stdout = deps.stdout ?? process.stdout;
  const writeErr = deps.writeErr ?? ((text) => process.stderr.write(text));
  const env = deps.env ?? process.env;
  const now = deps.now ?? Date.now;
  const pass = argv.length === 1 && argv[0] === "--pass";
  if ((argv.length > 0 && !pass) || stdin.isTTY === true) {
    writeErr(`Usage: ${usage} (reads Claude Code's status line JSON)\n`);
    return 0;
  }
  stdout.on("error", () => {});
  try {
    const text = await readInput(stdin, (chunk) =>
      pass ? forward(stdout, chunk) : null,
    );
    const parsed = parseJsonObject(text);
    const limits = freshLimits(
      parsed.ok ? parsed.value.rate_limits : null,
      now(),
    );
    save(limits, { env, homedir: deps.homedir });
    const line = statusText(limits);
    if (!pass && line !== "") await forward(stdout, `${line}\n`);
  } catch {
    return 0;
  }
  return 0;
}
