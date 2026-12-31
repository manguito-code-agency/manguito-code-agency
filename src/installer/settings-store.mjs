import { sha256 } from "../../payload/core/lib/digest.mjs";
import { writeKitConfig, writeLock } from "./apply.mjs";
import { InstallerError } from "./confine.mjs";
import { withLock } from "./engine.mjs";
import { KIT_REL, parseKitConfig, readKitBytes } from "./manifest.mjs";
import { unsealedInputs } from "./surface.mjs";

export function reviewedConfig(session, read = readKitBytes) {
  const bytes = read(session.ws);
  if (bytes === null) {
    throw new InstallerError("NOT_A_WORKSPACE", `No ${KIT_REL} here`);
  }
  const config = parseKitConfig(session.ws, bytes);
  const { inputs } = session.manifest;
  const swapped = sha256(bytes) !== inputs[KIT_REL];
  if (swapped || unsealedInputs(session.ws, inputs).unsealed.length) {
    throw new InstallerError(
      "SETTINGS_UNREVIEWED",
      "Settings or files in this folder changed since the last mca init, so nothing was changed. Run mca init in this folder first",
    );
  }
  return config;
}

export function changeReviewed(open, work) {
  return withLock(open().engineDir, () => {
    const session = open();
    return work(session, reviewedConfig(session));
  });
}

export function valueAt(object, path) {
  return path.reduce(
    (node, key) =>
      node !== null && typeof node === "object" && Object.hasOwn(node, key)
        ? node[key]
        : undefined,
    object,
  );
}

function withValue(node, [key, ...rest], value) {
  const plain =
    node !== null && typeof node === "object" && !Array.isArray(node)
      ? node
      : {};
  const next =
    rest.length === 0 ? value : withValue(valueAt(plain, [key]), rest, value);
  return { ...plain, [key]: next };
}

export function saveKitValue(session, config, path, value) {
  writeKitConfig(session, withValue(config, path, value));
  writeLock(session);
}
