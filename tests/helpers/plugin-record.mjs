import {
  pluginRecord,
  verifySnapshot,
} from "../../payload/core/lib/plugins/install.mjs";
import { manifestText, roleText } from "./plugin-fixture.mjs";

const ROLE = "roles/example-maker.md";
export const PIN = { old: "a".repeat(40), next: "b".repeat(40) };

export const PLUGIN_FILES = {
  [ROLE]: roleText("example-maker"),
  "rules/quiet.md": "Ping rarely.\n",
  "path-rules/scenes.md":
    '---\npaths: "**/*.blend"\n---\n\nNever overwrite a scene.\n',
  "skills/ping/SKILL.md": "---\nname: ping\ndescription: d\n---\nbody\n",
  "bin/a.mjs": "export {};\n",
  "bin/b.mjs": "export {};\n",
};

export function snapshot(manifest, files = PLUGIN_FILES) {
  const all = { "mca-plugin.json": manifestText(manifest), ...files };
  return {
    entries: Object.entries(all).map(([path, content]) => ({
      path,
      mode: "100644",
      type: "blob",
      content: Buffer.from(content),
    })),
  };
}

export function recordOf(manifest, { files, commit = PIN.old, build } = {}) {
  const make = build ?? { pluginRecord, verifySnapshot };
  const verified = make.verifySnapshot(snapshot(manifest, files), {
    tag: null,
    kitVersion: "0.3.1",
  });
  return make.pluginRecord(verified, {
    repo: "https://github.com/manguito-code-agency/mca-plugin-example",
    ref: `v${manifest.version}`,
    commit,
    tree: commit,
    inOrg: true,
  });
}

export function released(base, edit, { files } = {}) {
  const manifest = JSON.parse(manifestText(base));
  manifest.version = "0.2.0";
  edit(manifest);
  const record = recordOf(manifest, { files, commit: PIN.next });
  return { record, texts: [base, manifest].map(manifestText) };
}
