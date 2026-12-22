import { randomBytes } from "node:crypto";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { mergeKit } from "../compiler/kit.mjs";
import {
  LOCK_KEY_BYTES,
  LOCK_KEY_FILE,
  keyIdOf,
  lockMac,
} from "../lock-verify.mjs";
import { folderInputs } from "../workspace-integrity.mjs";

const here = dirname(fileURLToPath(import.meta.url));
export const currentCore = resolve(here, "..", "..");
export const currentRoot = resolve(currentCore, "..", "..");

export function makeGuardWorld({ core = currentCore } = {}) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "mca-guard-")));
  const workspace = join(root, "ws");
  const home = join(root, "home");
  const engine = join(home, "engine");
  mkdirSync(join(workspace, "alpha", ".git"), { recursive: true });
  mkdirSync(join(workspace, "alpha", "src"), { recursive: true });
  mkdirSync(engine, { recursive: true });
  cpSync(join(core, "..", "workspace"), join(workspace, ".agents"), {
    recursive: true,
  });
  const defaults = JSON.parse(
    readFileSync(join(core, "defaults", "kit.json"), "utf8"),
  );
  const kit = mergeKit(defaults, {});
  kit.engine = { ...kit.engine, home: engine };
  writeFileSync(
    join(workspace, ".agents", "kit.json"),
    `${JSON.stringify(kit, null, 2)}\n`,
  );
  writeFileSync(
    join(engine, "workspaces.json"),
    JSON.stringify({ schema: 1, workspaces: [{ path: workspace }] }),
  );
  symlinkSync(core, join(workspace, ".agents", "core"));
  const key = randomBytes(LOCK_KEY_BYTES);
  writeFileSync(join(engine, LOCK_KEY_FILE), key, { mode: 0o600 });
  const body = {
    inputs: folderInputs(workspace),
    schema: 1,
    engineVersion: null,
    entries: [],
    thirdParty: [],
    keyId: keyIdOf(key),
  };
  writeFileSync(
    join(workspace, ".agents", "kit.lock.json"),
    JSON.stringify({ ...body, signature: lockMac(body, key, workspace) }),
  );
  return {
    workspace,
    home,
    engine,
    env: {
      HOME: home,
      USERPROFILE: home,
      MCA_ENGINE_HOME: engine,
      MCA_HOOKS_DIR: join(home, "queue"),
    },
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}
