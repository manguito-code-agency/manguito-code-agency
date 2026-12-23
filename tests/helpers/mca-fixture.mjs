import { createHash } from "node:crypto";
import {
  chmodSync,
  cpSync,
  lstatSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { run } from "../../src/cli.mjs";
import { InstallerError } from "../../src/installer/confine.mjs";
import { snapshotPackage } from "../../src/installer/engine.mjs";
import { STATUSLINE_QUESTION } from "../../src/installer/statusline.mjs";
import {
  GATED_SKILLS,
  consentState,
  writeConsent,
} from "../../payload/core/lib/state/program-consent.mjs";
import { makeSandbox } from "./installer-fixture.mjs";

export const consentIn = (world) => ({ engineDirs: [world.engine] });

export const recordAnswer = (world, answer, skill) =>
  writeConsent(world.ws, answer, skill, consentIn(world));

export const readAnswer = (world, skill) =>
  consentState(world.ws, skill, consentIn(world));

export function answerProgramConsent(world, answer) {
  for (const skill of GATED_SKILLS) recordAnswer(world, answer, skill);
}

export const repoRoot = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
);

export const packageVersion = JSON.parse(
  readFileSync(join(repoRoot, "package.json"), "utf8"),
).version;

const noNetwork = {
  async fetch() {
    throw new Error("unexpected network fetch in a test");
  },
  async head() {
    throw new Error("unexpected network fetch in a test");
  },
};

function declineStatusLine(confirm) {
  if (confirm === undefined) return undefined;
  return (question, options) =>
    question === STATUSLINE_QUESTION
      ? Promise.resolve(false)
      : confirm(question, options);
}

export function makeWorld({
  repos = ["alpha", "beta"],
  workspace = "ws",
} = {}) {
  const box = makeSandbox("mca-world-");
  const home = box.mkdir("home");
  const engine = box.mkdir("engine");
  chmodSync(engine, 0o700);
  box.mkdir(workspace);
  for (const name of repos) box.repo(workspace, name);
  const ws = box.path(workspace);
  const world = {
    box,
    home,
    engine,
    ws,
    ws2: null,
    async mca(argv, { askStatusLine = false, ...extra } = {}) {
      const out = [];
      const err = [];
      const code = await run(argv, {
        env: { MCA_ENGINE_HOME: engine, MCA_HOOKS_DIR: box.path("hooks") },
        fetch: async () => globalThis.Response.json([]),
        cwd: ws,
        homedir: home,
        stdout: (line) => out.push(line),
        stderr: (line) => err.push(line),
        confirm: askStatusLine
          ? async () => true
          : declineStatusLine(async () => true),
        fetcher: noNetwork,
        pathOptions: { pathEnv: "" },
        ...extra,
        ...(askStatusLine || !("confirm" in extra)
          ? {}
          : { confirm: declineStatusLine(extra.confirm) }),
      });
      return { code, out: out.join("\n"), err: err.join("\n") };
    },
    addWorkspace(name, repoNames = ["gamma", "delta"]) {
      box.mkdir(name);
      for (const repo of repoNames) box.repo(name, repo);
      return box.path(name);
    },
    read: (rel) => readFileSync(join(ws, rel), "utf8"),
    json: (rel) => JSON.parse(readFileSync(join(ws, rel), "utf8")),
    exists: (rel) =>
      lstatSync(join(ws, rel), { throwIfNoEntry: false }) !== undefined,
    lock: () =>
      JSON.parse(readFileSync(join(ws, ".agents", "kit.lock.json"), "utf8")),
    entry: (path) => world.lock().entries.find((item) => item.path === path),
    cleanup: () => box.cleanup(),
  };
  return world;
}

export function snapshotTree(root, { skip = () => false } = {}) {
  const found = new Map();
  const visit = (dir, rel) => {
    for (const entry of readdirSync(dir).sort()) {
      const childRel = rel === "" ? entry : `${rel}/${entry}`;
      if (skip(childRel)) continue;
      const abs = join(dir, entry);
      const stat = lstatSync(abs);
      if (stat.isSymbolicLink())
        found.set(childRel, `link:${readlinkSync(abs)}`);
      else if (stat.isDirectory()) {
        found.set(childRel, "dir");
        visit(abs, childRel);
      } else {
        found.set(
          childRel,
          `file:${createHash("sha256").update(readFileSync(abs)).digest("hex")}`,
        );
      }
    }
  };
  visit(root, "");
  return found;
}

export const KEPT = [
  ".agents/kit.json",
  ".agents/overlay",
  ".agents/memory",
  ".agents/state",
];

export function keptSkip(rel) {
  return KEPT.some((kept) => rel === kept || rel.startsWith(`${kept}/`));
}

export const repoRelease = { version: packageVersion, dir: repoRoot };

export function clonePackage(box, { version = "9.9.9", roleNote, lists } = {}) {
  const dest = box.path(`pkg-${version}`);
  for (const name of ["bin", "src", "payload", "docs"]) {
    cpSync(join(repoRoot, name), join(dest, name), { recursive: true });
  }
  const pkg = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8"));
  writeFileSync(
    join(dest, "package.json"),
    `${JSON.stringify({ ...pkg, version }, null, 2)}\n`,
  );
  if (roleNote) {
    const role = join(dest, "payload", "core", "roles", "explorer.md");
    writeFileSync(
      role,
      `${readFileSync(role, "utf8").trimEnd()}\n\n${roleNote}\n`,
    );
  }
  if (lists !== undefined) {
    writeFileSync(
      join(dest, "payload", "core", "releases.json"),
      JSON.stringify({
        schema: 1,
        releases: Object.fromEntries(
          lists.map((older) => [
            older.version,
            snapshotPackage(older.dir).hash,
          ]),
        ),
      }),
    );
  }
  return dest;
}

export const anySkillFetcher = {
  async fetch() {
    const content = Buffer.from(SKILL_BODY);
    return [{ path: "SKILL.md", content, executable: false }];
  },
  async head() {
    throw new Error("unexpected network fetch in a test");
  },
};

export const SKILL_BODY =
  "---\nname: demo\ndescription: demo skill\n---\nbody\n";

export function fakeFetcher({ heads = {}, files = {}, offline = false } = {}) {
  const calls = { fetch: [], head: [] };
  const offlineError = () =>
    new InstallerError("FETCH_FAILED", "network unreachable");
  return {
    calls,
    heads,
    files,
    async fetch({ repo, path, commit }) {
      calls.fetch.push({ repo, path, commit });
      if (offline) throw offlineError();
      const key = `${repo}@${commit}/${path}`;
      const list = files[key] ?? files[`${repo}/${path}`];
      if (!list)
        throw new InstallerError("FETCH_FAILED", `no fixture for ${key}`);
      return list.map(([name, content, executable]) => ({
        path: name,
        content: Buffer.from(content),
        executable: executable === true,
      }));
    },
    async head({ repo }) {
      calls.head.push(repo);
      if (offline) throw offlineError();
      if (!heads[repo]) throw offlineError();
      return heads[repo];
    },
  };
}

export function failFetchOnce(inner, makeError, match = () => true) {
  let failed = false;
  return {
    ...inner,
    async fetch(request) {
      if (!failed && match(request)) {
        failed = true;
        throw makeError();
      }
      return inner.fetch(request);
    },
  };
}

export const DIAGRAM = JSON.parse(
  readFileSync(
    join(repoRoot, "payload", "core", "skills-catalog.json"),
    "utf8",
  ),
).skills.find((entry) => entry.name === "diagram-design");

export const diagramFiles = (note = "v1") => ({
  [`${DIAGRAM.repo}/${DIAGRAM.path}`]: [
    ["SKILL.md", `---\nname: diagram-design\ndescription: d\n---\n${note}\n`],
  ],
});

export const SHA_A = "a".repeat(40);
export const SHA_B = "b".repeat(40);

export function writeExpoApp(box, repo = "alpha") {
  box.write(
    `ws/${repo}/package.json`,
    JSON.stringify({
      dependencies: { expo: "^52.0.0", "react-native": "0.76.0" },
    }),
  );
}

const shippedCatalog = JSON.parse(
  readFileSync(
    join(repoRoot, "payload", "core", "skills-catalog.json"),
    "utf8",
  ),
).skills;

export const stackSkillNames = (...tags) =>
  shippedCatalog
    .filter((entry) => entry.stacks.some((tag) => tags.includes(tag)))
    .map((entry) => entry.name);

export const catalogEntry = (name) =>
  shippedCatalog.find((entry) => entry.name === name);

const hooksBlock = (entry) =>
  (entry.programFrontmatter ?? []).includes("hooks")
    ? "hooks:\n  Stop:\n    - hooks:\n        - type: command\n          command: node scripts/launch\n          timeout: 600\n"
    : "";

export function catalogFiles(note = "v1") {
  return Object.fromEntries(
    shippedCatalog.map((entry) => [
      `${entry.repo}/${entry.path}`,
      [
        [
          "SKILL.md",
          `---\nname: ${entry.name}\ndescription: d\n${hooksBlock(entry)}---\n${note}\n`,
        ],
        ["notes/extra.md", `extra ${note}\n`],
        ...(entry.program ?? []).flatMap((prefix) => [
          [`${prefix}launch`, `#!/bin/sh\necho ${note}\n`, true],
          [`${prefix}lib/util.mjs`, `export const note = "${note}";\n`],
        ]),
      ],
    ]),
  );
}

export function writeWebRepo(box, repo = "site") {
  box.write(
    `ws/${repo}/package.json`,
    JSON.stringify({ dependencies: { "react-dom": "^19.0.0" } }),
  );
  box.write(`ws/${repo}/.git/HEAD`, "ref: refs/heads/main\n");
}

export const shippedHeads = () =>
  Object.fromEntries(shippedCatalog.map((entry) => [entry.repo, entry.commit]));

export const catalogFetcher = (note = "v1", heads = {}) =>
  fakeFetcher({
    files: catalogFiles(note),
    heads: { ...shippedHeads(), ...heads },
  });
