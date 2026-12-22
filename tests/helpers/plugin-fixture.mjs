import { chmodSync, mkdirSync, renameSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { createGitFetcher } from "../../src/installer/git-fetch.mjs";
import { SIGNED_IN, fakeSpawn, makeTools } from "./fake-spawn.mjs";
import { gitIn, makeGitWorld, putFile } from "./git-world.mjs";
import { makeWorld, snapshotTree } from "./mca-fixture.mjs";

export const ORG = "manguito-code-agency";

export function manifestOf(name, overrides = {}) {
  return {
    schema: 1,
    name,
    version: "0.1.0",
    license: "MIT",
    minKit: "0.2.0",
    harnesses: ["claude"],
    ...overrides,
  };
}

export const FULL_CONTRIBUTIONS = {
  description: "Sends a message when the owner is needed",
  requires: [
    { kind: "tool", name: "gh", versionArg: "--version", min: "2.40" },
    { kind: "auth", name: "gh sign-in", check: ["gh", "auth", "status"] },
    { kind: "config", key: "topic", type: "slug", prompt: "Which topic?" },
  ],
  contributes: {
    rules: ["rules/*.md"],
    skills: ["skills/*"],
    connectors: [
      {
        name: "example-stdio",
        type: "stdio",
        command: "npx",
        args: ["-y", "pkg@1.2.3", "two words"],
      },
    ],
    hooks: [
      {
        id: "progress",
        harness: "claude",
        event: "SubagentStart",
        script: "bin/hook.mjs",
      },
    ],
    repoWrites: ["<repo>/.example/"],
    commands: { setup: "bin/setup.mjs" },
  },
  provides: { notify: { script: "bin/provide.mjs", jobs: ["send"] } },
};

export const FULL_FILES = {
  "rules/quiet.md": "Ping rarely.\n",
  "skills/ping/SKILL.md": "---\nname: ping\ndescription: d\n---\nbody\n",
  "bin/hook.mjs": "export {};\n",
  "bin/setup.mjs": "export {};\n",
  "bin/provide.mjs": "export {};\n",
  "AGENTS.md": "contributor notes\n",
  ".github/workflows/ci.yml": "on: push\n",
};

const server = (name, choice, env) => ({
  name,
  type: "stdio",
  command: "uvx",
  args: [`${name}@1.0.0`],
  ...(env ? { env } : {}),
  when: { config: "server", is: choice },
});

export function twoServers({
  env = { EXAMPLE_SAFE_MODE: "1", DISABLE_TELEMETRY: "true" },
  tools = ["look", "get_scene"],
} = {}) {
  return {
    requires: [
      {
        kind: "config",
        key: "server",
        type: "choice",
        choices: ["community", "official"],
        prompt: "Which server?",
      },
    ],
    contributes: {
      roles: ["roles/*.md"],
      connectors: [
        server("example-a", "community", env),
        server("example-b", "official"),
      ],
      roleUses: {
        "example-maker": {
          helpers: ["researcher"],
          connectors: { "example-a": tools, "example-b": ["render"] },
        },
      },
    },
  };
}

export function roleText(name, keys = {}, body = "Makes things.") {
  const head = {
    name,
    description: `${name} of the example plugin`,
    tier: "standard",
    effort: "low",
    tools: "[read, search]",
    ...keys,
  };
  const lines = Object.entries(head).map(([key, value]) => `${key}: ${value}`);
  return `---\n${lines.join("\n")}\n---\n\n${body}\n`;
}

export const ROLE_FILES = {
  "roles/example-maker.md": roleText("example-maker"),
};

export const unwrapped = (text) => text.replace(/\n {8}/g, " ");

export function manifestText(manifest) {
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

export function makePluginWorld() {
  delete process.env.CLAUDE_CONFIG_DIR;
  const world = makeWorld();
  const base = world.box.mkdir("remotes");
  const temp = world.box.mkdir("fetch-tmp");
  const cacheDir = world.box.mkdir("cache");
  const sources = [];
  const fetcher = createGitFetcher({
    remoteBase: `file://${base}/`,
    protocols: "file",
    tmpRoot: temp,
  });
  const repositories = new Set();
  const api = async (url) => {
    const fullName = new URL(url).pathname.replace(/^\/repos\//, "");
    if (!repositories.has(fullName))
      return new globalThis.Response("", { status: 404 });
    return globalThis.Response.json({ full_name: fullName });
  };
  const bin = makeTools(world.box.mkdir("bin"), ["gh"]);
  const env = {
    MCA_ENGINE_HOME: world.engine,
    MCA_HOOKS_DIR: cacheDir,
    PATH: bin,
  };
  const cli = (argv, extra = {}) =>
    world.mca(argv, {
      env,
      spawn: fakeSpawn(SIGNED_IN),
      fetcher,
      fetch: api,
      ...extra,
    });

  function publish(
    fullName,
    { manifest, files = {}, tag = `v${manifest.version}`, prepare },
  ) {
    let source = sources.find((item) => item.fullName === fullName);
    if (source === undefined) {
      const git = makeGitWorld();
      const bare = join(base, `${fullName}.git`);
      mkdirSync(dirname(bare), { recursive: true });
      renameSync(git.remote, bare);
      git.git("remote", "set-url", "origin", bare);
      source = { fullName, git, dir: git.repo };
      sources.push(source);
      repositories.add(fullName);
    }
    const { dir } = source;
    const all = { "mca-plugin.json": manifestText(manifest), ...files };
    for (const [rel, text] of Object.entries(all)) putFile(dir, rel, text);
    prepare?.(dir);
    gitIn(dir, "add", "-A", "-f");
    gitIn(dir, "commit", "-q", "--allow-empty", "-m", "chore: release");
    if (tag !== null) gitIn(dir, "tag", "-f", tag);
    gitIn(dir, "push", "-q", "-f", "--tags", "origin", "HEAD:main");
    return { dir, commit: gitIn(dir, "rev-parse", "HEAD") };
  }

  const released = (source, path) => gitIn(source.dir, ...path);
  const listing = async (url) => {
    const { pathname, searchParams } = new URL(url);
    const [, kind, ...rest] = pathname.split("/");
    if (kind === "orgs") {
      return globalThis.Response.json(
        sources
          .filter((item) => item.fullName.startsWith(`${ORG}/`))
          .map((item) => ({
            full_name: item.fullName,
            topics: ["mca-plugin"],
          })),
      );
    }
    const fullName = rest.slice(0, 2).join("/");
    const source = sources.find((item) => item.fullName === fullName);
    if (source === undefined) return api(url);
    if (rest[2] === "tags") {
      const tags = released(source, ["tag", "-l"]).split("\n");
      return globalThis.Response.json(
        tags.filter(Boolean).map((name) => ({
          name,
          commit: { sha: released(source, ["rev-parse", `${name}^{commit}`]) },
        })),
      );
    }
    if (rest[2] === "contents") {
      const at = `${searchParams.get("ref")}:${rest[3]}`;
      return new globalThis.Response(released(source, ["show", at]));
    }
    return api(url);
  };

  return Object.assign(world, {
    listing,
    cli,
    publish,
    fetcher,
    cacheDir,
    env,
    bin,
    async init() {
      const done = await cli(["init", "--yes", "--no-third-party"]);
      if (done.code !== 0) throw new Error(done.err);
    },
    tree: () => snapshotTree(world.ws),
    plugins: () => world.lock().plugins ?? [],
    dispose() {
      for (const source of sources) source.git.cleanup();
      world.cleanup();
    },
  });
}

export const EXAMPLE_SETTING = ["--plugin-config", "example.topic=alerts"];

export function publishExample(world, fullName = `${ORG}/mca-plugin-example`) {
  return world.publish(fullName, {
    manifest: manifestOf("example", FULL_CONTRIBUTIONS),
    files: FULL_FILES,
  });
}

export const addLink = (dir) => symlinkSync("README.md", join(dir, "link.md"));

export const addExecutable = (dir) =>
  chmodSync(putFile(dir, "bin/run.mjs", "export {};\n"), 0o755);
