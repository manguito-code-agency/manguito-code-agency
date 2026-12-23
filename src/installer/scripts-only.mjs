import { existsSync } from "node:fs";
import { openSession, writeLock } from "./apply.mjs";
import { InstallerError } from "./confine.mjs";
import { askProgramConsents, recordProgramConsent } from "./consent-ask.mjs";
import { assertCurrentVouched, requireEngine } from "./engine.mjs";
import { effectiveKit } from "./manifest.mjs";
import { loadCatalog, reconcilePrograms } from "./skills.mjs";
import { isSealed } from "./surface.mjs";
import { consentState } from "../../payload/core/lib/state/program-consent.mjs";

async function turnOn(path, context) {
  const { engineDir, homedir, now, consent, fetcher, print, report } = context;
  const session = openSession({ workspace: path, engineDir, homedir, now });
  const installed = consent.allow.filter((name) =>
    session.manifest.thirdPartyGet(name),
  );
  for (const name of consent.allow) {
    if (installed.includes(name)) continue;
    print(`${name}: not installed in ${path}; nothing to turn on`);
  }
  if (installed.length === 0) return true;
  const engineDirs = [engineDir];
  const answering = { ...consent, ownTerminal: false, engineDirs, print };
  const answers = await askProgramConsents(session.ws, installed, answering);
  for (const [skill, answer] of answers) {
    recordProgramConsent(session.ws, skill, answer, answering);
  }
  const names = installed.filter(
    (name) => consentState(session.ws, name, { engineDirs }) === "allowed",
  );
  const kit = effectiveKit(session.ws, session.payloadRoot);
  const trusted = isSealed(session.ws, session.manifest.inputs);
  const catalog = loadCatalog(session.payloadRoot, kit, { trusted });
  let failed;
  try {
    failed = await reconcilePrograms(session, { names, catalog, fetcher });
  } finally {
    writeLock(session);
  }
  report(session.report);
  return failed.length === 0;
}

export async function runScriptsOnly({
  engineHome,
  workspaces,
  all,
  vouched,
  printError,
  ...context
}) {
  const { homedir } = context;
  const engineDir = requireEngine({ engineHome, homedir });
  assertCurrentVouched(engineDir, vouched);
  let done = true;
  for (const path of workspaces.filter((item) => existsSync(item))) {
    if (all) context.print(`Skills in ${path}`);
    try {
      done = (await turnOn(path, { ...context, engineDir })) && done;
    } catch (error) {
      if (!(error instanceof InstallerError)) throw error;
      printError(`mca: ${path}: ${error.message} [${error.code}]`);
      done = false;
    }
  }
  return done ? 0 : 1;
}
