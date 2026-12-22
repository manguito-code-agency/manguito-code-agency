import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { currentEngineVersion } from "../hooks/config.mjs";
import { LOCK_UNTRUSTED_MESSAGE, readVerifiedLock } from "../lock-verify.mjs";
import { trustedEngineDirs } from "../workspace-trust.mjs";
import { loadKit } from "../compiler/kit.mjs";
import { resolveWorkspace } from "../compiler/workspace.mjs";
import { formatChecks, hasFailure, runWorkspaceChecks } from "./index.mjs";

const coreDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

export const usage = "mca.mjs doctor [--workspace <dir>]";

function readLockFile(workspace, engineDirs) {
  const verified = readVerifiedLock(workspace, engineDirs);
  const lock = verified.state === "verified" ? verified.lock : {};
  return {
    state: verified.state,
    engineVersion: lock.engineVersion ?? null,
    entries: lock.entries ?? [],
    plugins: lock.plugins ?? [],
  };
}

export async function runDoctorCommand(argv, env = process.env) {
  const { values } = parseArgs({
    args: argv,
    options: { workspace: { type: "string" } },
  });
  const workspace = resolveWorkspace({
    workspace: values.workspace,
    cwd: process.cwd(),
  });
  const kit = loadKit(workspace);
  const homeDir = env.HOME || homedir();
  const engineDirs = trustedEngineDirs({ env, homedir: homeDir, coreDir });
  const engineDir =
    engineDirs.find((dir) => currentEngineVersion(dir) !== null) ??
    engineDirs[0] ??
    "";
  const currentVersion = engineDir ? currentEngineVersion(engineDir) : null;
  const checks = [];
  if (currentVersion === null) {
    checks.push({
      id: "engine",
      status: "fail",
      message: `${engineDir || "engine home unknown"} has no current version`,
    });
  } else if (existsSync(engineDir)) {
    checks.push({
      id: "engine",
      status: "ok",
      message: `${engineDir} version ${currentVersion}`,
    });
  }
  const lock = readLockFile(workspace, engineDirs);
  if (lock.state === "untrusted") {
    checks.push({
      id: "lock-signature",
      status: "fail",
      message: LOCK_UNTRUSTED_MESSAGE,
    });
  }
  checks.push(
    ...(await runWorkspaceChecks({
      ws: workspace,
      kit,
      lock,
      homedir: homeDir,
      currentVersion,
      env,
    })),
  );
  process.stdout.write(`${formatChecks(checks).join("\n")}\n`);
  return hasFailure(checks) ? 1 : 0;
}
