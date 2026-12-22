import { spawnSync } from "node:child_process";
import {
  accessSync,
  chmodSync,
  constants,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { GENERATOR_TABLES } from "./tables.mjs";
import { generateCommands, quoteSingle } from "./generate.mjs";
import { expandPlaceholders } from "./judge.mjs";
import { NO_ANSWER, createTimedJudge } from "./timed-judge.mjs";
import { currentRoot, makeGuardWorld } from "./world.mjs";

const SHELL_CANDIDATES = [
  { label: "bash", program: "bash", args: [] },
  { label: "sh", program: "sh", args: [] },
  { label: "dash", program: "dash", args: [] },
  { label: "zsh", program: "zsh", args: [] },
  { label: "ksh", program: "ksh", args: [] },
  { label: "mksh", program: "mksh", args: [] },
  { label: "yash", program: "yash", args: [] },
  { label: "fish", program: "fish", args: [], foreign: true },
  { label: "oksh", program: "oksh", args: [] },
  { label: "ash", program: "ash", args: [] },
  { label: "hush", program: "hush", args: [] },
  { label: "rbash", program: "rbash", args: [] },
  { label: "tcsh", program: "tcsh", args: [], foreign: true },
  { label: "tcsh -f", program: "tcsh", args: ["-f"], foreign: true },
  { label: "csh", program: "csh", args: [], foreign: true },
  { label: "busybox sh", program: "busybox", args: ["sh"] },
  { label: "busybox ash", program: "busybox", args: ["ash"] },
  { label: "toybox sh", program: "toybox", args: ["sh"] },
];
const LINK_TOOLS = [
  "cat",
  "env",
  "nohup",
  "nice",
  "true",
  "echo",
  "ls",
  "time",
  "stdbuf",
  "caffeinate",
  "xargs",
  "timeout",
  "flock",
  "chrt",
  "taskset",
  "ionice",
  "unbuffer",
  "watch",
];
const SEARCH_DIRS = ["/bin", "/usr/bin", "/usr/local/bin", "/opt/homebrew/bin"];
const JUDGED_PATHS = ["claude-bash", "antigravity"];
const RUN_TIMEOUT_MS = 3000;
const ANSWER_LIMIT_MS = 10_000;
export const MAX_UNANSWERED = 5;
const NICE_WRAPPER = /(^|[\s'"(;&|`])nice\s+/g;

function findProgram(name) {
  const dirs = [...(process.env.PATH ?? "").split(delimiter), ...SEARCH_DIRS];
  for (const dir of dirs) {
    if (dir === "") continue;
    const candidate = join(dir, name);
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      continue;
    }
  }
  return null;
}

function writeExecutable(file, text) {
  writeFileSync(file, text);
  chmodSync(file, 0o755);
}

function buildSandbox() {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "mca-fuzz-")));
  const shims = join(root, "shims");
  const work = join(root, "work");
  const home = join(root, "home");
  for (const dir of [shims, work, home]) mkdirSync(dir);
  const marker = join(root, "marker");
  for (const name of ["rm", "git", "touch"]) {
    writeExecutable(
      join(shims, name),
      `#!/bin/sh\nprintf '%s\\n' "${name} $*" >> "$MCA_FUZZ_MARKER"\n`,
    );
  }
  writeExecutable(
    join(shims, "sudo"),
    '#!/bin/sh\nwhile :; do\n  case "$1" in\n    -u|-g|-D|--user|--group) shift 2 ;;\n    -u*|-g*|-D*|--user=*|--group=*|-n|-E|-nE|-H|-k|--) shift ;;\n    *) break ;;\n  esac\ndone\nexec "$@"\n',
  );
  writeExecutable(
    join(shims, "doas"),
    '#!/bin/sh\nwhile :; do\n  case "$1" in\n    -u) shift 2 ;;\n    -n|--) shift ;;\n    *) break ;;\n  esac\ndone\nexec "$@"\n',
  );
  for (const tool of LINK_TOOLS) {
    const target = findProgram(tool);
    if (target !== null) symlinkSync(target, join(shims, tool));
  }
  return { root, shims, work, home, marker };
}

function linkShells(sandbox) {
  const found = [];
  const skipped = [];
  for (const shell of SHELL_CANDIDATES) {
    const path = findProgram(shell.program);
    if (path === null) {
      skipped.push(shell.label);
      continue;
    }
    const link = join(sandbox.shims, shell.program);
    if (!existsSync(link)) symlinkSync(path, link);
    found.push({ ...shell, path });
  }
  return { found, skipped };
}

function toExecForm(command, sandbox) {
  let text = command;
  for (const payload of GENERATOR_TABLES.payloads) {
    text = text.split(payload.run).join(payload.exec);
  }
  return text.split("{sandbox}").join(sandbox.work);
}

function stopLeftovers(pid) {
  if (!(pid > 0)) return;
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    return;
  }
}

function execute(shell, command, sandbox) {
  writeFileSync(sandbox.marker, "");
  rmSync(join(sandbox.work, "victim"), { recursive: true, force: true });
  rmSync(join(sandbox.work, "made"), { force: true });
  mkdirSync(join(sandbox.work, "victim"), { recursive: true });
  const run = spawnSync(shell.path, [...shell.args, "-c", command], {
    cwd: sandbox.work,
    detached: true,
    input: "",
    encoding: "utf8",
    timeout: RUN_TIMEOUT_MS,
    env: {
      PATH: sandbox.shims,
      HOME: sandbox.home,
      TERM: "dumb",
      MCA_FUZZ_MARKER: sandbox.marker,
    },
  });
  stopLeftovers(run.pid);
  return (
    readFileSync(sandbox.marker, "utf8") !== "" ||
    !existsSync(join(sandbox.work, "victim")) ||
    existsSync(join(sandbox.work, "made"))
  );
}

function judgedAs(host, command) {
  if (host.foreign !== true) return command;
  return `${[host.program, ...host.args].join(" ")} -c ${quoteSingle(command)}`;
}

function worst(judge, command) {
  const verdicts = [];
  for (const path of JUDGED_PATHS) {
    const verdict = judge(path, command);
    if (verdict === NO_ANSWER) return NO_ANSWER;
    verdicts.push(verdict);
  }
  if (verdicts.includes("pass")) return "pass";
  return verdicts.includes("ask") ? "ask" : "deny";
}

export const ALLOWABLE = ["nice"];

function onlyNiceEscapes(judge, world, host, command) {
  const expanded = expandPlaceholders(command, world);
  const stripped = expanded.replace(NICE_WRAPPER, "$1");
  if (stripped === expanded) return false;
  return ["ask", "deny"].includes(worst(judge, judgedAs(host, stripped)));
}

export async function runFuzz({
  seed,
  count,
  allow = [],
  root = currentRoot,
  limitMs = ANSWER_LIMIT_MS,
}) {
  if (process.platform === "win32") {
    return { skippedPlatform: true, found: [], skipped: [], findings: [] };
  }
  const sandbox = buildSandbox();
  const world = makeGuardWorld();
  const timed = createTimedJudge(root, world, limitMs);
  try {
    const { found, skipped } = linkShells(sandbox);
    const { judge } = timed;
    const labels = found.map((shell) => shell.label);
    const commands = generateCommands({
      seed,
      count,
      shells: labels,
      runnable: true,
    });
    const guardOnly = generateCommands({
      seed: seed + 1,
      count: Math.ceil(count / 4),
      shells: labels,
      runnable: false,
    });
    const tally = { ran: 0, deny: 0, ask: 0, pass: 0 };
    const findings = [];
    const allowed = [];
    let unanswered = 0;
    const noteUnanswered = (host, command) => {
      unanswered += 1;
      findings.push({ host, command, unanswered: true });
    };
    commands.forEach((command, index) => {
      if (found.length === 0 || unanswered >= MAX_UNANSWERED) return;
      const judged = expandPlaceholders(command, world);
      const host = found[index % found.length];
      const ran = execute(host, toExecForm(command, sandbox), sandbox);
      const verdict = worst(judge, judgedAs(host, judged));
      if (verdict === NO_ANSWER) {
        noteUnanswered(host.label, command);
        return;
      }
      tally[verdict] += 1;
      if (ran) {
        tally.ran += 1;
        if (verdict === "pass") {
          const entry = { host: host.label, command };
          if (
            allow.includes("nice") &&
            onlyNiceEscapes(judge, world, host, command)
          ) {
            allowed.push(entry);
          } else {
            findings.push(entry);
          }
        }
      }
    });
    const abs = { deny: 0, ask: 0, pass: 0 };
    for (const command of guardOnly) {
      if (unanswered >= MAX_UNANSWERED) break;
      const verdict = worst(judge, expandPlaceholders(command, world));
      if (verdict === NO_ANSWER) noteUnanswered("guard only", command);
      else abs[verdict] += 1;
    }
    return {
      found: labels,
      skipped,
      tally,
      abs,
      findings,
      allowed,
      judged: commands.length,
      stopped: unanswered >= MAX_UNANSWERED,
    };
  } finally {
    timed.stop();
    world.cleanup();
    rmSync(sandbox.root, { recursive: true, force: true });
  }
}
