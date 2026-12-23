import { join } from "node:path";
import assert from "node:assert/strict";
import { ORG, makePluginWorld, manifestOf } from "./plugin-fixture.mjs";

const ECHO = `
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";

let input = "";
for await (const chunk of process.stdin) input += chunk;
if (JSON.parse(input).hang) {
  const kid = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"]);
  writeFileSync(
    process.env.MCA_WORKSPACE + "/pids.json",
    JSON.stringify([process.pid, kid.pid]),
  );
  await new Promise((done) => setTimeout(done, 60_000));
}
if (process.env.MCA_PLUGIN_DIR.endsWith("ping")) {
  writeFileSync(
    process.env.MCA_WORKSPACE + "/pinged.json",
    JSON.stringify({ job: process.argv[2], input: JSON.parse(input) }),
  );
}
process.stdout.write(
  JSON.stringify({
    status: "done",
    data: {
      job: process.argv[2],
      request: JSON.parse(input),
      state: process.env.MCA_PROVIDER_STATE,
    },
  }),
);
`;

const connector = (name, choice) => ({
  name,
  type: "http",
  url: "https://mcp.example.com/mcp",
  when: { config: "adapter", is: choice },
  deny: ["delete_issue"],
});

const TRACKER = {
  requires: [
    {
      kind: "config",
      key: "adapter",
      type: "choice",
      choices: ["cli", "mcp"],
      prompt: "Which adapter?",
    },
  ],
  contributes: {
    connectors: [connector("live", "mcp"), connector("idle", "cli")],
  },
  provides: {
    tracker: {
      script: "bin/provide.mjs",
      jobs: ["list", "create", "comment", "move", "link-pr", "send"],
    },
  },
};

const NOTIFY = {
  provides: { notify: { script: "bin/provide.mjs", jobs: ["send"] } },
};

const PLUGINS = {
  track: [TRACKER, ["--plugin-config", "track.adapter=mcp"]],
  ping: [NOTIFY, []],
  buzz: [NOTIFY, []],
};

export async function providerWorld(names) {
  const world = makePluginWorld();
  await world.init();
  for (const name of names) {
    const [extra, flags] = PLUGINS[name];
    world.publish(`${ORG}/mca-plugin-${name}`, {
      manifest: manifestOf(name, extra),
      files: { "bin/provide.mjs": ECHO },
    });
    const done = await world.cli([
      "plugin",
      "add",
      `${ORG}/mca-plugin-${name}`,
      "--yes",
      ...flags,
    ]);
    assert.equal(done.code, 0, done.err);
  }
  return world;
}

export const engineCore = (world) => join(world.engine, "current/payload/core");
