import assert from "node:assert/strict";
import fs, { existsSync, lstatSync, readdirSync, rmSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import {
  catalogFiles,
  fakeFetcher,
  recordAnswer,
  snapshotTree,
  writeExpoApp,
  writeWebRepo,
} from "./mca-fixture.mjs";
import { forgeLock } from "./lock-forge.mjs";
import { impeccableFetcher } from "./impeccable-program.mjs";

export const GATED = [
  { skill: "impeccable", app: writeExpoApp },
  { skill: "design-taste-frontend", app: writeWebRepo },
];

export function mirrorWorld(current) {
  const at = (rel) => join(current().ws, rel);
  const statOf = (rel) => lstatSync(at(rel), { throwIfNoEntry: false });
  const tree = (rel) => snapshotTree(at(rel));
  const skills = () => current().lock().thirdParty;
  const skill = (name) => skills().find((item) => item.name === name);
  const recorded = (name) => skill(name).files;
  const scriptsIn = (rel) =>
    existsSync(at(rel))
      ? [...tree(rel).keys()].filter((path) => path.startsWith("scripts"))
      : [];

  const refresh = () =>
    current().mca(["update", "--yes"], {
      interactive: false,
      fetcher: impeccableFetcher(),
    });

  return {
    at,
    tree,
    skills,
    skill,
    recorded,
    scriptsIn,
    isFolder: (rel) => statOf(rel)?.isDirectory() === true,
    isLink: (rel) => statOf(rel)?.isSymbolicLink() === true,
    assertMirrored(name) {
      assert.equal(statOf(`.claude/skills/${name}`)?.isDirectory(), true, name);
      assert.deepEqual(
        tree(`.claude/skills/${name}`),
        tree(`.agents/skills/${name}`),
      );
      assert.equal(recorded(name).includes(`.claude/skills/${name}`), true);
    },
    stripClaudeSide() {
      forgeLock(current(), (lock) => {
        for (const item of lock.thirdParty) {
          item.files = item.files.filter((file) => file.startsWith(".agents/"));
        }
      });
      for (const { name } of skills()) {
        rmSync(at(`.claude/skills/${name}`), { recursive: true, force: true });
      }
    },
    async install(flags = ["--copy"], extra = {}) {
      writeExpoApp(current().box);
      const result = await current().mca(["init", "--yes", ...flags], {
        fetcher: fakeFetcher({ files: catalogFiles() }),
        ...extra,
      });
      assert.equal(result.code, 0, result.err);
      return result;
    },
    async installGated(answer, { skill: name, app } = GATED[0], flags) {
      app(current().box);
      await current().mca(
        ["init", "--yes", "--no-third-party", ...(flags ?? ["--copy"])],
        { interactive: false },
      );
      if (answer !== null) recordAnswer(current(), answer, name);
      const result = await refresh();
      assert.equal(result.code, 0, result.err);
    },
    refresh,
    removedFiles() {
      const root = at(".agents/.removed");
      if (!existsSync(root)) return [];
      return readdirSync(root).flatMap((stamp) =>
        [...snapshotTree(join(root, stamp))]
          .filter(([, kind]) => kind !== "dir")
          .map(([path]) => path),
      );
    },
  };
}

export function failCopyWrites(t, name, { after }) {
  const real = fs.writeFileSync;
  let seen = 0;
  const mocked = t.mock.method(fs, "writeFileSync", (path, ...rest) => {
    const found = String(path).replaceAll("\\", "/");
    const copying =
      found.includes(`/${name}/`) && !found.includes("/.agents/skills/");
    if (copying && (seen += 1) > after) {
      throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
    }
    return real(path, ...rest);
  });
  syncBuiltinESMExports();
  return () => {
    mocked.mock.restore();
    syncBuiltinESMExports();
  };
}
