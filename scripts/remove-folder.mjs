import { chmodSync, lstatSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";

function unlock(path) {
  try {
    const stat = lstatSync(path);
    if (!stat.isDirectory()) return;
    chmodSync(path, stat.mode | 0o700);
    for (const name of readdirSync(path)) unlock(join(path, name));
  } catch {
    return;
  }
}

export function removeFolder(path) {
  unlock(path);
  try {
    rmSync(path, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
  } catch (error) {
    process.stderr.write(`could not remove ${path}: ${error.message}\n`);
  }
}
