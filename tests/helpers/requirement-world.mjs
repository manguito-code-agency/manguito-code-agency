import { symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fakeSpawn, makeTools } from "./fake-spawn.mjs";
import { makeSandbox } from "./installer-fixture.mjs";
import { onWindows } from "./platform.mjs";

export const hostPlatform = onWindows ? "win32" : "linux";
export const testPlatforms = onWindows ? ["win32"] : ["linux", "win32"];
export const pathList = (platform, ...folders) =>
  folders.join(platform === "win32" ? ";" : ":");

export const tool = (extra) => ({
  kind: "tool",
  name: "gh",
  versionArg: "--version",
  min: "2.40",
  ...extra,
});

export const auth = (extra) => ({
  kind: "auth",
  name: "gh sign-in",
  check: ["gh", "auth", "status"],
  ...extra,
});

export const setting = (key, type, extra) => ({
  kind: "config",
  key,
  type,
  prompt: `Which ${key}?`,
  ...extra,
});

export const mcp = (extra) => ({
  kind: "mcp",
  connector: "example-http",
  ...extra,
});

export const plugin = (requires, extra) => ({
  name: "example",
  requires,
  harnesses: ["claude"],
  values: {},
  named: true,
  ...extra,
});

const picked = ({ rows, current }, reply) => {
  if (reply === "") return current ?? rows[0].value;
  const row = rows.find(
    (item) => item.value === reply || item.aliases?.includes(reply),
  );
  return row?.value ?? null;
};

export function scriptedUi(replies) {
  const said = [];
  const asked = [];
  const shown = [];
  const kept = {};
  const answer = (question) => {
    asked.push(question);
    const next = replies.shift() ?? "";
    return typeof next === "function" ? next() : next;
  };
  return {
    said,
    asked,
    shown,
    stored: kept,
    out: (line) => said.push(line),
    ask: async (question) => answer(question),
    select: async (question) => {
      shown.push(question);
      return picked(question, answer(question.title));
    },
    kept: (name) => ({ ...kept[name] }),
    keep: (name, values) => {
      kept[name] = { ...kept[name], ...values };
    },
  };
}

export function makeRequirementWorld(answers = {}) {
  const box = makeSandbox("mca-requires-");
  const workspace = box.mkdir("ws");
  const home = box.mkdir("home");
  const bin = makeTools(box.mkdir("bin"), ["gh", "adb"]);
  const spawn = fakeSpawn(answers);
  return {
    box,
    workspace,
    home,
    bin,
    spawn,
    context: (extra) => ({
      env: { PATH: bin },
      platform: hostPlatform,
      workspace,
      spawn,
      ui: null,
      ...extra,
    }),
    write(rel, text, mode = 0o755) {
      const path = join(box.path("."), rel);
      writeFileSync(path, text, { mode });
      return path;
    },
    link: (target, rel) => symlinkSync(target, box.path(rel)),
    cleanup: () => box.cleanup(),
  };
}
