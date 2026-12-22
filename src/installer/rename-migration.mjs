import { join } from "node:path";
import { CORE_REL, classifyLink, payloadSource } from "./links.mjs";
import {
  LEGACY_CLI_FORWARD,
  LEGACY_CLI_REL,
  LEGACY_SKILL_PATH,
} from "../../payload/core/lib/legacy-names.mjs";
import { readRegularFile } from "../../payload/core/lib/hooks/regular-file.mjs";

function retireSkills(session) {
  const { ws, manifest, report, locked, engineRoot } = session;
  let removed = false;
  for (const entry of manifest.list()) {
    if (!LEGACY_SKILL_PATH.test(entry.path)) continue;
    const found = classifyLink({
      abs: join(ws, entry.path),
      rel: entry.path,
      expected: entry.target ?? "",
      engineRoot,
      entry: entry.mode === "copied" ? entry : undefined,
      source: payloadSource(engineRoot, entry.path),
    });
    if (found.state === "foreign") {
      report.skip(entry.path, "not a kit link or copy; left alone");
    } else if (found.state !== "absent") {
      locked.remove(entry.path);
      report.change("remove", entry.path);
      removed = true;
    }
    manifest.remove(entry.path);
  }
  return removed;
}

function restartNotice(ws) {
  const forward = readRegularFile(
    join(ws, LEGACY_CLI_REL),
    LEGACY_CLI_FORWARD.length,
  );
  if (forward === LEGACY_CLI_FORWARD) {
    return `restart open agent sessions in ${ws}; they still call agency.mjs, which forwards to mca.mjs until 0.4.0`;
  }
  return `restart open agent sessions in ${ws} now; they still call agency.mjs, and your edited ${CORE_REL} has no forward from it to mca.mjs, so they may run an old CLI or none`;
}

export function retireRenamed(session) {
  if (retireSkills(session)) {
    session.report.notice(restartNotice(session.ws));
  }
}
