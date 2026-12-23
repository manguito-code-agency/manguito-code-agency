import { checkAntigravity, checkClaude } from "./harness.mjs";
import {
  checkGenerated,
  checkLinks,
  checkMarkdown,
  checkPathRules,
} from "./files.mjs";
import { checkMemory } from "./memory.mjs";
import { checkPlugins } from "./plugins.mjs";
import { checkPluginRequires } from "./plugin-requires.mjs";
import { checkProviders } from "./providers.mjs";
import { checkHelperMap, checkKitSkills } from "./kit-owned.mjs";
import { checkLanes } from "./lanes.mjs";
import { oneLine } from "./message.mjs";
import { checkRenamed } from "./renamed.mjs";
import { checkReportPdf } from "./report-pdf.mjs";

export function checkWorkspaceVersion(add, { lockVersion, currentVersion }) {
  if (currentVersion === null) return;
  if (lockVersion === currentVersion) {
    add("workspace-version", "ok", `workspace is on ${currentVersion}`);
  } else {
    add(
      "workspace-version",
      "warn",
      `workspace is on ${lockVersion ?? "none"}, engine current is ${currentVersion}; run mca upgrade`,
    );
  }
}

export async function runWorkspaceChecks(ctx) {
  const checks = [];
  const add = (id, status, message) =>
    checks.push({ id, status, message: oneLine(message) });
  checkWorkspaceVersion(add, {
    lockVersion: ctx.lock.engineVersion,
    currentVersion: ctx.currentVersion ?? null,
  });
  checkLinks(add, ctx);
  checkGenerated(add, ctx);
  checkPathRules(add, ctx);
  checkPlugins(add, ctx);
  await checkPluginRequires(add, ctx);
  checkProviders(add, ctx);
  checkKitSkills(add, ctx);
  checkHelperMap(add, ctx);
  checkMarkdown(add, ctx);
  checkClaude(add, ctx);
  checkAntigravity(add, ctx);
  checkMemory(add, ctx);
  checkRenamed(add, ctx);
  checkLanes(add, ctx);
  checkReportPdf(add, ctx);
  return checks;
}

export function hasFailure(checks) {
  return checks.some((check) => check.status === "fail");
}

export function formatChecks(checks) {
  return [
    ...checks.map(
      (check) =>
        `${check.status.toUpperCase().padEnd(4)} ${check.id}: ${check.message}`,
    ),
    hasFailure(checks) ? "Doctor: failures found." : "Doctor: no failures.",
  ];
}
