import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { packageVersion, repoRoot } from "./helpers/mca-fixture.mjs";
import { posixOnly } from "./helpers/platform.mjs";
import { makeSandbox } from "./helpers/installer-fixture.mjs";

const script = join(repoRoot, "install.sh");

let box;
let ws;
let engine;

beforeEach(() => {
  box = makeSandbox("mca-install-sh-");
  box.mkdir("home");
  engine = box.mkdir("engine");
  chmodSync(engine, 0o700);
  box.mkdir("ws");
  box.repo("ws", "alpha");
  box.repo("ws", "beta");
  ws = box.path("ws");
});

afterEach(() => box.cleanup());

const noNetwork = new URL("./helpers/no-network.mjs", import.meta.url).href;

function install(args, { cwd = ws, path = process.env.PATH, env = {} } = {}) {
  return spawnSync("/bin/sh", [script, ...args], {
    cwd,
    encoding: "utf8",
    env: {
      PATH: path,
      HOME: box.path("home"),
      npm_config_cache: box.path("npm-cache"),
      npm_config_offline: "true",
      MCA_ENGINE_HOME: engine,
      MCA_INSTALL_SPEC: repoRoot,
      NODE_OPTIONS: `--import=${noNetwork}`,
      ...env,
    },
  });
}

function fakeNode(version) {
  const bin = box.mkdir("fake-bin");
  const file = box.write(
    "fake-bin/node",
    `#!/bin/sh\nif [ "$1" = "-v" ]; then echo v${version}.0.0; else echo ${version}; fi\n`,
  );
  chmodSync(file, 0o755);
  return bin;
}

test("shellcheck is clean when available", (t) => {
  const probe = spawnSync("shellcheck", ["--version"], { encoding: "utf8" });
  if (probe.error) {
    t.skip("shellcheck is not on PATH");
    return;
  }
  const run = spawnSync("shellcheck", ["--shell=sh", script], {
    encoding: "utf8",
  });
  assert.equal(run.status, 0, run.stdout + run.stderr);
});

test("install.sh is POSIX sh with set -eu, a pinned tag and no sudo", () => {
  const text = readFileSync(script, "utf8");
  assert.match(text, /^#!\/bin\/sh\n/);
  assert.match(text, /^set -eu$/m);
  assert.match(text, /^TAG="v\d+\.\d+\.\d+"$/m);
  assert.doesNotMatch(text, /\bsudo\b/);
  assert.doesNotMatch(text, /^\s*#(?!!)/m);
  assert.match(text, /npx -y "\$SPEC" init "\$@"/);
  assert.match(text, /npx -y "\$SPEC" update "\$@"/);
});

test("install.sh, INSTALL.md, README.md and the docs pin the package version tag", () => {
  const tag = `v${packageVersion}`;
  assert.match(readFileSync(script, "utf8"), new RegExp(`^TAG="${tag}"$`, "m"));
  for (const file of [
    "INSTALL.md",
    "README.md",
    "docs/UPGRADING-FROM-CLAUDE-AGENTS-SETUP.md",
  ]) {
    const tags =
      readFileSync(join(repoRoot, file), "utf8").match(/\bv\d+\.\d+\.\d+\b/g) ??
      [];
    assert.ok(tags.length > 0, file);
    assert.deepEqual([...new Set(tags)], [tag], file);
  }
});

test(
  "installs into the workspace and the engine from a local package",
  posixOnly("install.sh runs under /bin/sh"),
  () => {
    const run = install(["--yes", "--no-third-party"]);
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /installed version/);
    assert.ok(existsSync(join(ws, ".agents", "kit.json")));
    assert.ok(existsSync(join(ws, "AGENTS.md")));
    assert.ok(lstatSync(join(ws, ".agents", "core")).isSymbolicLink());
    assert.ok(existsSync(join(engine, "current", "payload", "core")));
  },
);

const PERMISSION_ROWS = [
  [["--yes"], undefined, false],
  [["--yes", "--no-permissions"], "off", false],
  [["--yes", "--permissions", "off"], "off", false],
];

for (const [flags, answer, hasRules] of PERMISSION_ROWS) {
  test(
    `permission flags reach init: ${flags.join(" ")}`,
    posixOnly("install.sh runs under /bin/sh"),
    () => {
      const run = install([...flags, "--no-third-party"]);
      assert.equal(run.status, 0, run.stderr);
      const kit = JSON.parse(
        readFileSync(join(ws, ".agents", "kit.json"), "utf8"),
      );
      assert.equal(kit.permissions?.defaults, answer);
      const settings = JSON.parse(
        readFileSync(join(ws, ".claude", "settings.json"), "utf8"),
      );
      assert.equal(
        settings.permissions?.allow?.includes("WebSearch") ?? false,
        hasRules,
      );
    },
  );
}

test(
  "permissions on is refused when the shell is not a terminal",
  posixOnly("install.sh runs under /bin/sh"),
  () => {
    const run = install(["--yes", "--permissions", "on", "--no-third-party"]);
    assert.equal(run.status, 2);
    assert.match(run.stderr, /in your own terminal/);
    assert.equal(existsSync(join(ws, ".agents", "kit.json")), false);
  },
);

test(
  "--allow-scripts reaches init and needs a terminal",
  posixOnly("install.sh runs under /bin/sh"),
  () => {
    const run = install([
      "--yes",
      "--allow-scripts",
      "impeccable",
      "--no-third-party",
    ]);
    assert.equal(run.status, 2);
    assert.match(run.stderr, /--allow-scripts needs a person at the keyboard/);
    assert.equal(existsSync(join(ws, ".agents", "kit.json")), false);
  },
);

test(
  "flags are passed through to init",
  posixOnly("install.sh runs under /bin/sh"),
  () => {
    const run = install(["--dry-run", "--no-third-party"]);
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /Dry run: nothing was written/);
    assert.equal(existsSync(join(ws, ".agents")), false);
    assert.equal(existsSync(join(engine, "current")), false);
  },
);

test(
  "a second run changes nothing",
  posixOnly("install.sh runs under /bin/sh"),
  () => {
    const args = ["--yes", "--no-third-party"];
    assert.equal(install(args).status, 0);
    const again = install(args);
    assert.equal(again.status, 0, again.stderr);
    assert.match(again.stdout, /No file changes\./);
  },
);

test(
  "refuses inside a git work tree with the CLI message",
  posixOnly("install.sh runs under /bin/sh"),
  (t) => {
    const git = spawnSync("git", ["init", "-q", box.path("tree")], {
      encoding: "utf8",
    });
    if (git.error || git.status !== 0) {
      t.skip("git is not available");
      return;
    }
    box.mkdir("tree", "sub");
    const run = install(["--yes", "--no-third-party"], {
      cwd: box.path("tree", "sub"),
    });
    assert.equal(run.status, 1);
    assert.match(run.stderr, /Refusing to install inside the git work tree /);
    assert.equal(existsSync(join(engine, "current")), false);
  },
);

const workspaceFlags = [
  ["--workspace <dir>", (dir) => ["--workspace", dir]],
  ["--workspace=<dir>", (dir) => [`--workspace=${dir}`]],
];

for (const [label, flag] of workspaceFlags) {
  test(
    `the git check follows ${label}, not the current folder`,
    posixOnly("install.sh runs under /bin/sh"),
    (t) => {
      const git = spawnSync("git", ["init", "-q", box.path("tree")], {
        encoding: "utf8",
      });
      if (git.error || git.status !== 0) {
        t.skip("git is not available");
        return;
      }
      box.mkdir("tree", "sub");
      const inside = install([
        ...flag(box.path("tree", "sub")),
        "--yes",
        "--no-third-party",
      ]);
      assert.equal(inside.status, 1);
      assert.match(
        inside.stderr,
        /Refusing to install inside the git work tree /,
      );
      const outside = install([...flag(ws), "--yes", "--no-third-party"], {
        cwd: box.path("tree", "sub"),
      });
      assert.equal(outside.status, 0, outside.stderr);
      assert.ok(existsSync(join(ws, ".agents", "kit.json")));
    },
  );
}

test(
  "a Node older than 22 is refused with a clear message",
  posixOnly("install.sh runs under /bin/sh"),
  () => {
    const bin = fakeNode(20);
    const run = install(["--yes", "--no-third-party"], {
      path: `${bin}:/usr/bin:/bin`,
    });
    assert.equal(run.status, 1);
    assert.match(run.stderr, /Node\.js 22 or newer is required \(found v20/);
    assert.equal(existsSync(join(ws, ".agents")), false);
  },
);

test(
  "a missing Node is refused with a clear message",
  posixOnly("install.sh runs under /bin/sh"),
  () => {
    const empty = box.mkdir("empty-bin");
    const run = install(["--yes", "--no-third-party"], { path: empty });
    assert.equal(run.status, 1);
    assert.match(run.stderr, /Node\.js 22 or newer is required; install it/);
  },
);

const installed = () => {
  assert.equal(install(["--yes", "--no-third-party"]).status, 0);
};

test(
  "update as the first argument runs mca update in the workspace",
  posixOnly("install.sh runs under /bin/sh"),
  () => {
    installed();
    const run = install(["update"]);
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /New default skill: diagram-design/);
    assert.match(run.stdout, /this shell is not interactive/);
    assert.equal(
      existsSync(join(ws, ".agents", "skills", "diagram-design")),
      false,
    );
  },
);

test(
  "the rest of the arguments after update go to mca update",
  posixOnly("install.sh runs under /bin/sh"),
  () => {
    installed();
    const run = install(["update", "--rollback"]);
    assert.equal(run.status, 2);
    assert.match(run.stderr, /mca update has no --rollback/);
  },
);

for (const args of [
  ["--yes", "update", "--no-third-party"],
  ["--update", "--yes", "--no-third-party"],
]) {
  test(
    `${args.join(" ")} is not an update`,
    posixOnly("install.sh runs under /bin/sh"),
    () => {
      const run = install(args);
      assert.doesNotMatch(run.stdout, /New default skill/);
      assert.equal(existsSync(join(ws, ".agents", "kit.json")), false);
    },
  );
}

test(
  "update is not refused inside a git work tree",
  posixOnly("install.sh runs under /bin/sh"),
  (t) => {
    installed();
    const git = spawnSync("git", ["init", "-q", box.path("tree")], {
      encoding: "utf8",
    });
    if (git.error || git.status !== 0) {
      t.skip("git is not available");
      return;
    }
    box.mkdir("tree", "sub");
    const run = install(["update"], { cwd: box.path("tree", "sub") });
    assert.doesNotMatch(
      run.stderr,
      /Refusing to install inside the git work tree/,
    );
    assert.equal(run.status, 0, run.stderr);
  },
);

const PLUGIN_FLAGS = [
  "--plugins",
  "alpha,beta",
  "--plugin-config",
  "alpha.topic=a b",
  "--no-plugins",
];

for (const [name, lead, command] of [
  ["init", [], "init"],
  ["update", ["update"], "update"],
]) {
  test(
    `install.sh passes the plugin flags to mca ${name} unchanged`,
    posixOnly("install.sh runs under /bin/sh"),
    () => {
      const bin = box.mkdir("fake-npx");
      chmodSync(
        box.write("fake-npx/npx", '#!/bin/sh\nprintf "%s\\n" "$@"\n'),
        0o755,
      );
      const run = install([...lead, ...PLUGIN_FLAGS], {
        path: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`,
      });
      assert.equal(run.status, 0, run.stderr);
      assert.deepEqual(run.stdout.trimEnd().split("\n").slice(2), [
        command,
        ...PLUGIN_FLAGS,
      ]);
    },
  );
}

for (const doc of ["README.md", "INSTALL.md"]) {
  test(`${doc} pipes update through curl only with --yes`, () => {
    const lines = readFileSync(join(repoRoot, doc), "utf8").match(
      /sh -s -- update[^`)]*/g,
    );
    assert.ok(lines.length > 0);
    for (const line of lines) assert.match(line, /--yes/);
  });
}
