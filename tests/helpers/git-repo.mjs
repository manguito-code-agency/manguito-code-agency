import {
  appendFileSync,
  chmodSync,
  existsSync,
  lstatSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { delimiter, join } from "node:path";
import { execFileSync } from "node:child_process";
import { runLaneCommand } from "../../payload/core/lib/lanes/cli.mjs";
import { gitIn, makeGitWorld, putFile } from "./git-world.mjs";
import { makeTempDir } from "./temp-dir.mjs";

export const readIn = (dir, rel) => readFileSync(join(dir, rel), "utf8");

export const isThere = (dir, rel = ".") =>
  lstatSync(join(dir, rel), { throwIfNoEntry: false }) !== undefined;

export function plantProgram(lanes, then = "") {
  const marker = join(lanes, "ran");
  const program = join(lanes, "program.sh");
  writeFileSync(program, `#!/bin/sh\necho ran >> '${marker}'\n${then}\n`);
  chmodSync(program, 0o755);
  return { program, ran: () => isThere(marker) };
}

export const addConfig = (dir, text) =>
  appendFileSync(join(dir, ".git", "config"), text);

export function afterGit(world, script) {
  const folder = makeTempDir("mca-shim-");
  const real = execFileSync("sh", ["-c", "command -v git"], {
    encoding: "utf8",
  }).trim();
  const shim = join(folder, "git");
  writeFileSync(
    shim,
    `#!/bin/sh\n'${real}' "$@"\nstatus=$?\nreal='${real}'\n${script}\nexit $status\n`,
  );
  chmodSync(shim, 0o755);
  return { PATH: `${folder}${delimiter}${world.env.PATH}` };
}

export function commitIn(lane, message = "feat: x") {
  lane.git("add", "-A");
  lane.git("commit", "-q", "-m", message);
}

export function makeLaneWorld() {
  const world = makeGitWorld();
  const lanes = makeTempDir("mca-lanes-test-");
  world.git("config", "core.autocrlf", "false");
  world.put(".gitignore", "node_modules/\n.env*\n");
  world.put("src/app.txt", "one\ntwo\nthree\n");
  world.git("add", "-A");
  world.git("commit", "-q", "-m", "chore: app");
  const installs = [];
  const env = {
    ...process.env,
    MCA_LANES_DIR: lanes,
    MCA_HOOKS_DIR: makeTempDir("mca-lanes-hooks-"),
  };
  const lane = (argv, options = {}) => {
    const out = [];
    const err = [];
    const code = runLaneCommand([...argv, "--workspace", world.workspace], {
      cwd: world.workspace,
      env: { ...env, ...options.env },
      timeoutMs: options.timeoutMs,
      write: (text) => out.push(text),
      writeErr: (text) => err.push(text),
      spawn:
        options.spawn ??
        ((program, args, spawnOptions) => {
          installs.push({ program, args, cwd: spawnOptions.cwd });
          return { status: 0 };
        }),
    });
    return { code, out: out.join(""), err: err.join("") };
  };
  return Object.assign(world, {
    lanes,
    installs,
    env,
    lane,
    open(name = "one", options = {}) {
      const result = lane(["open", world.name, name], options);
      if (result.code !== 0) throw new Error(result.err);
      const dir = result.out.trim();
      return {
        dir,
        put: (rel, text) => putFile(dir, rel, text),
        read: (rel) => readIn(dir, rel),
        git: (...args) => gitIn(dir, ...args),
        remove: (rel) => rmSync(join(dir, rel), { recursive: true }),
        write: (rel, data) => writeFileSync(join(dir, rel), data),
        exists: () => existsSync(dir),
      };
    },
    land(name = "one", ...extra) {
      return lane(["land", world.name, name, ...extra]);
    },
    drop(name = "one", ...extra) {
      return lane(["drop", world.name, name, ...extra]);
    },
    status: () =>
      world.git("status", "--porcelain=v1", "--untracked-files=all"),
    dispose() {
      world.cleanup();
      rmSync(lanes, { recursive: true, force: true });
    },
  });
}

export function withLaneWorld(run) {
  return async () => {
    const world = makeLaneWorld();
    try {
      await run(world);
    } finally {
      world.dispose();
    }
  };
}
