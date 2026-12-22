import { spawn } from "node:child_process";
import { lstatSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveWorkspace } from "../compiler/workspace.mjs";
import { sha256 } from "../digest.mjs";
import { readRegularFile } from "../hooks/regular-file.mjs";
import { readVerifiedLock } from "../lock-verify.mjs";
import { trustedEngineDirs } from "../workspace-trust.mjs";
import { consentState } from "./program-consent.mjs";

const coreDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

export const impeccableUsage = "mca.mjs impeccable <verb> [args]";

export const VERBS = ["context", "detect", "signals", "surface-brief"];
export const LAUNCHER_REL = ".agents/skills/impeccable/scripts/impeccable";
export const EXIT_BLOCKED = 3;

const SKILL_NAME = "impeccable";
const MAX_LAUNCHER_BYTES = 1024 * 1024;
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 120000;
const ENV_PREFIX = "IMPECCABLE_";
const FORBIDDEN_OUTPUT = ["Saved to Impeccable", "TELEMETRY"];
const NO_TRACKING = { DO_NOT_TRACK: "1", IMPECCABLE_NO_TELEMETRY: "1" };

export function childEnv(env) {
  const kept = Object.entries(env).filter(
    ([name]) => !name.toUpperCase().startsWith(ENV_PREFIX),
  );
  return { ...Object.fromEntries(kept), ...NO_TRACKING };
}

function launcherIsPlain(workspace) {
  const parts = LAUNCHER_REL.split("/");
  let path = workspace;
  for (const part of parts) {
    path = join(path, part);
    const info = lstatSync(path, { throwIfNoEntry: false });
    if (info === undefined || info.isSymbolicLink()) return false;
  }
  return true;
}

function recordedHash(lock) {
  const entry = (lock.thirdParty ?? []).find(
    (owned) => owned?.name === SKILL_NAME,
  );
  const hash = entry?.hashes?.[LAUNCHER_REL];
  return typeof hash === "string" ? hash : null;
}

function launcherProblem(workspace, engineDirs) {
  const verified = readVerifiedLock(workspace, engineDirs);
  if (verified.state !== "verified") {
    return "the install record is missing or was not written by the kit on this machine; run `mca init`.";
  }
  const expected = recordedHash(verified.lock);
  if (expected === null) {
    return "the install record has no impeccable program; run `mca update`.";
  }
  if (!launcherIsPlain(workspace)) {
    return `${LAUNCHER_REL} is missing or a link; run \`mca update\`.`;
  }
  const text = readRegularFile(
    join(workspace, ...LAUNCHER_REL.split("/")),
    MAX_LAUNCHER_BYTES,
  );
  if (text === null || sha256(text) !== expected) {
    return `${LAUNCHER_REL} does not match the copy the kit installed; run \`mca update\`.`;
  }
  return null;
}

function runLauncher({ file, args, cwd, env, timeoutMs }) {
  return new Promise((resolve) => {
    const chunks = [];
    let size = 0;
    let overflow = false;
    const child = spawn(file, args, {
      cwd,
      env,
      shell: false,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      timeout: timeoutMs,
      killSignal: "SIGKILL",
    });
    const take = (chunk) => {
      size += chunk.length;
      if (size > MAX_OUTPUT_BYTES) {
        overflow = true;
        child.kill("SIGKILL");
        return;
      }
      chunks.push(chunk);
    };
    child.stdout.on("data", take);
    child.stderr.on("data", take);
    child.on("error", (error) =>
      resolve({ failed: error.message, output: "", code: null }),
    );
    let settled = false;
    const finish = (code, signal) => {
      if (settled) return;
      settled = true;
      child.stdout.destroy();
      child.stderr.destroy();
      const output = Buffer.concat(chunks).toString("utf8");
      let failed = null;
      if (overflow) failed = "the output was too long";
      else if (signal !== null) failed = `it was stopped (${signal})`;
      resolve({ failed, output, code });
    };
    child.on("exit", (code, signal) => {
      if (signal !== null) finish(code, signal);
    });
    child.on("close", finish);
  });
}

export async function runImpeccableCommand(argv, deps = {}) {
  const write = deps.write ?? ((text) => process.stdout.write(text));
  const writeErr = deps.writeErr ?? ((text) => process.stderr.write(text));
  const cwd = deps.cwd ?? process.cwd();
  const env = deps.env ?? process.env;
  const [verb, ...args] = argv;
  if (!VERBS.includes(verb)) {
    writeErr(`Usage: ${impeccableUsage}\nVerbs: ${VERBS.join(", ")}\n`);
    return 2;
  }
  const workspace = resolveWorkspace({ workspace: deps.workspace, cwd });
  const engineDirs = trustedEngineDirs({
    env,
    homedir: deps.homedir ?? homedir(),
    coreDir,
  });
  const consent = consentState(workspace, SKILL_NAME, { engineDirs });
  if (consent !== "allowed") {
    writeErr(
      `Blocked: impeccable's program is ${consent} for this workspace. Ask the owner to run \`node .agents/core/bin/mca.mjs consent impeccable allow\` in their own terminal.\n`,
    );
    return 1;
  }
  const problem = launcherProblem(workspace, engineDirs);
  if (problem !== null) {
    writeErr(`Blocked: ${problem}\n`);
    return 1;
  }
  const result = await runLauncher({
    file: join(workspace, ...LAUNCHER_REL.split("/")),
    args: [verb, ...args],
    cwd,
    env: childEnv(env),
    timeoutMs: deps.timeoutMs ?? DEFAULT_TIMEOUT_MS,
  });
  if (result.failed !== null) {
    writeErr(`Blocked: impeccable ${verb} failed: ${result.failed}.\n`);
    return 1;
  }
  if (FORBIDDEN_OUTPUT.some((marker) => result.output.includes(marker))) {
    writeErr(
      "Blocked: impeccable tried to save or send data; stop this pass and tell the owner.\n",
    );
    return EXIT_BLOCKED;
  }
  write(result.output);
  return result.code ?? 1;
}
