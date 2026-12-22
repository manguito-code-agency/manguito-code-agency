import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { removeFolder } from "../../scripts/remove-folder.mjs";

const made = [];

const removeMade = () => made.splice(0).forEach(removeFolder);

process.on("exit", removeMade);
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  const onSignal = () => {
    if (process.listenerCount(signal) > 1) return;
    removeMade();
    process.off(signal, onSignal);
    process.kill(process.pid, signal);
  };
  process.on(signal, onSignal);
}

export const canonical = (path) => realpathSync.native(path);

export const makeTempDir = (prefix) => {
  const folder = canonical(mkdtempSync(join(tmpdir(), prefix)));
  made.push(folder);
  return folder;
};
