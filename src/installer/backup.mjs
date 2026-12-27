import {
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmdirSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { renameRetry } from "../../payload/core/lib/fs-retry.mjs";
import { BLOCK_FILES } from "./manifest.mjs";
import { isBlockOnly, withoutBlock } from "./md-block.mjs";

export function backupStamp(date) {
  return date
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d+Z$/, "Z");
}

export function createBackups({ confinement, manifest, now = Date.now }) {
  let stamp = null;
  return {
    ensure(rel) {
      const known = manifest.get(rel);
      if (known) return known.backup;
      const abs = join(confinement.workspaceRoot, rel);
      let stat;
      try {
        stat = lstatSync(abs);
      } catch (error) {
        if (error.code === "ENOENT") return null;
        throw error;
      }
      if (!stat.isFile()) return null;
      const bytes = readFileSync(abs);
      if (BLOCK_FILES.includes(rel) && isBlockOnly(bytes.toString("utf8"))) {
        return null;
      }
      stamp ??= backupStamp(new Date(now()));
      const dest = `.agents/.backup/${stamp}/${rel}`;
      const stored = BLOCK_FILES.includes(rel)
        ? Buffer.from(withoutBlock(bytes.toString("utf8")))
        : bytes;
      confinement.writeFile(dest, stored, { mode: stat.mode & 0o777 });
      return dest;
    },
  };
}

export const REMOVED_ROOT = ".agents/.removed";

function pruneUp({ workspaceRoot }, from) {
  for (let dir = from; dir !== workspaceRoot;) {
    if (readdirSync(dir).length > 0) break;
    rmdirSync(dir);
    dir = dirname(dir);
  }
}

function neutralName(rel) {
  return rel.replace(/^\.claude\/skills(?=\/|$)/, "claude-skills");
}

function freeDest(confinement, dest) {
  for (let count = 1; ; count += 1) {
    const candidate = count === 1 ? dest : `${dest}.${count}`;
    const abs = confinement.check(candidate, { leaf: "self" });
    if (lstatSync(abs, { throwIfNoEntry: false }) === undefined) {
      return candidate;
    }
  }
}

export function moveAside(session, rel, name = neutralName(rel)) {
  const { confinement, now = Date.now } = session;
  session.removedStamp ??= backupStamp(new Date(now()));
  const dest = freeDest(
    confinement,
    `${REMOVED_ROOT}/${session.removedStamp}/${name}`,
  );
  const target = confinement.check(dest);
  mkdirSync(dirname(target), { recursive: true });
  const source = confinement.check(rel, { leaf: "self" });
  try {
    renameRetry(source, target);
  } catch (error) {
    pruneUp(confinement, dirname(target));
    throw error;
  }
  pruneUp(confinement, dirname(source));
  session.report.notice(`${rel} moved to ${dest}`);
  return dest;
}
