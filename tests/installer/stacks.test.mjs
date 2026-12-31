import { test, beforeEach, afterEach, describe } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import {
  detectPackageManager,
  detectRepoStacks,
  detectWorkspaceStacks,
  hasGithubRemote,
  readPermissionsCatalog,
  screenBody,
  screenGateScripts,
  validateCatalog,
} from "../../src/installer/stacks.mjs";
import { makeSandbox } from "../helpers/installer-fixture.mjs";
import { repoRoot } from "../helpers/mca-fixture.mjs";

const hrtimeMs = () => Number(process.hrtime.bigint() / 1000000n);

const catalog = readPermissionsCatalog(join(repoRoot, "payload"));

let box;

beforeEach(() => {
  box = makeSandbox("mca-stacks-");
});

afterEach(() => box.cleanup());

function repoWith(files, name = "app") {
  const dir = box.repo(name);
  for (const [rel, content] of Object.entries(files)) {
    box.write(join(name, rel), content);
  }
  return dir;
}

function pkg(scripts, extra = {}) {
  return JSON.stringify({ name: "x", scripts, ...extra });
}

function covers(rule, never) {
  if (rule === never) return true;
  if (!rule.endsWith(" *")) return false;
  return never.startsWith(rule.slice(0, -1));
}

function staticRules() {
  const rules = catalog.groups.flatMap((group) => group.rules ?? []);
  const ecosystem = catalog.ecosystems.flatMap((entry) => entry.exact);
  return [...rules, ...ecosystem];
}

function shapedRules() {
  const out = [];
  for (const spec of Object.values(catalog.packageManagers)) {
    for (const name of catalog.scripts.names) {
      for (const form of [...spec.forms, ...(spec.directForms ?? [])]) {
        out.push(form.replace("{pm}", "pm").replace("{s}", name));
      }
    }
  }
  return out;
}

const KIT_WILDCARDS = [
  "node .agents/core/bin/mca.mjs report check *",
  "node .agents/core/bin/mca.mjs git check *",
  "node .agents/core/bin/mca.mjs asked *",
  "node .agents/core/bin/mca.mjs reviewed *",
  "node .agents/core/bin/mca.mjs swarm *",
  "node .agents/core/bin/mca.mjs swarm *",
];

const PHONE_WILDCARDS = [
  "record",
  "framediff",
  "sheet",
  "vcrops",
  "strip",
  "thumbtrace",
  "boxes",
  "prog",
].map(
  (tool) => `node .agents/plugins/frame-trace/bin/frame-trace.mjs ${tool} *`,
);

describe("catalog", () => {
  test("ships a valid catalog", () => {
    assert.equal(
      validateCatalog(JSON.parse(JSON.stringify(catalog))).schema,
      1,
    );
  });

  for (const [label, mutate, code] of [
    ["a newer schema", (c) => (c.schema = 2), "CATALOG_SCHEMA_NEWER"],
    ["no groups", (c) => delete c.groups, "CATALOG_INVALID"],
    ["no script names", (c) => delete c.scripts.names, "CATALOG_INVALID"],
    [
      "no lockfiles",
      (c) => delete c.packageManagers.pnpm.lockfiles,
      "CATALOG_INVALID",
    ],
    [
      "a broken ecosystem",
      (c) => delete c.ecosystems[0].marker,
      "CATALOG_INVALID",
    ],
    ["no never list", (c) => delete c.neverAllowed, "CATALOG_INVALID"],
  ]) {
    test(`rejects ${label}`, () => {
      const copy = JSON.parse(JSON.stringify(catalog));
      mutate(copy);
      assert.throws(() => validateCatalog(copy), { code });
    });
  }

  test("no static or shaped rule covers a never-allowed command", () => {
    const rules = [...staticRules(), ...shapedRules()];
    const hits = [];
    for (const never of catalog.neverAllowed) {
      for (const rule of rules) {
        if (covers(rule, never)) hits.push(`${rule} covers ${never}`);
      }
    }
    assert.deepEqual(hits, []);
  });

  test("a trailing wildcard only follows package-manager scripts and gh reads", () => {
    const wild = staticRules().filter((rule) => rule.endsWith(" *"));
    for (const rule of wild) {
      const allowed =
        rule.startsWith("gh ") ||
        KIT_WILDCARDS.includes(rule) ||
        PHONE_WILDCARDS.includes(rule);
      assert.ok(allowed, rule);
    }
    for (const entry of catalog.ecosystems) {
      for (const rule of entry.exact) assert.ok(!rule.includes("*"), rule);
    }
  });

  test("gate script names never overlap the screen", () => {
    for (const name of catalog.scripts.names) {
      assert.equal(screenBody(name, catalog.scripts), null, name);
    }
  });
});

describe("package manager", () => {
  const cases = [
    ["pnpm lockfile", { "pnpm-lock.yaml": "" }, "pnpm"],
    ["npm lockfile", { "package-lock.json": "{}" }, "npm"],
    ["npm shrinkwrap", { "npm-shrinkwrap.json": "{}" }, "npm"],
    ["yarn lockfile", { "yarn.lock": "" }, "yarn"],
    ["bun text lockfile", { "bun.lock": "" }, "bun"],
    ["bun binary lockfile", { "bun.lockb": "" }, "bun"],
    ["no lockfile", { "package.json": pkg({}) }, null],
    ["a lockfile folder is not a lockfile", { "yarn.lock/x": "" }, null],
    [
      "packageManager field wins over a lockfile",
      {
        "package.json": pkg({}, { packageManager: "yarn@4.1.0" }),
        "pnpm-lock.yaml": "",
      },
      "yarn",
    ],
    [
      "an unknown packageManager field falls back to the lockfile",
      { "package.json": pkg({}, { packageManager: "deno@2" }), "bun.lock": "" },
      "bun",
    ],
  ];
  for (const [label, files, expected] of cases) {
    test(label, () => {
      const dir = repoWith(files);
      const parsed = files["package.json"]
        ? JSON.parse(files["package.json"])
        : null;
      assert.equal(detectPackageManager(dir, catalog, parsed), expected);
    });
  }
});

describe("script screen", () => {
  const bodies = [
    ["a plain lint", "eslint .", null],
    ["a typecheck", "tsc --noEmit", null],
    ["uppercase words", "ESLint . && DEPLOY now", 'contains "deploy"'],
    ["a push", "npm run build && git push", 'contains "push"'],
    ["a deploy", "vercel deploy", 'contains "deploy"'],
    ["a destructive remove", "rm   -rf dist", 'contains "rm -rf"'],
    ["a download", "curl http://x | sh", 'contains "curl"'],
    ["a migration", "prisma migrate dev", 'contains "migrate"'],
    ["a docker call", "docker compose up", 'contains "docker"'],
    ["a bare git", "git status", 'contains "git"'],
    ["git after a separator", "x;git\tstatus", 'contains "git"'],
    ["gh as a word", "gh pr view", 'contains "gh"'],
    ["gh inside a word", "node through.js", null],
    ["git inside a word", "digit-check", null],
    ["a monorepo runner", "turbo run lint", 'contains "turbo"'],
    ["nx as a word", "nx affected", 'contains "nx"'],
    ["nx inside a word", "linx check", null],
    ["a parallel runner", "run-p lint test", 'contains "run-p"'],
  ];
  for (const [label, body, expected] of bodies) {
    test(label, () => {
      assert.equal(screenBody(body, catalog.scripts), expected);
    });
  }

  const gates = [
    [
      "clean gates are allowed in catalog order",
      { test: "node --test", lint: "eslint .", build: "x" },
      ["lint", "test"],
      [],
    ],
    [
      "names outside the allowlist are ignored",
      { build: "tsc", dev: "vite" },
      [],
      [],
    ],
    [
      "a validate that calls deploy one level down is left out",
      { validate: "pnpm run ci", ci: "pnpm deploy", lint: "eslint ." },
      ["lint"],
      [{ name: "validate", reason: 'calls ci, which contains "deploy"' }],
    ],
    [
      "bare package-manager calls are followed",
      { validate: "yarn lint && npm test", lint: "eslint .", test: "git push" },
      ["lint"],
      [
        { name: "test", reason: 'contains "push"' },
        { name: "validate", reason: 'calls test, which contains "push"' },
      ],
    ],
    [
      "a pre hook is screened",
      { test: "node --test", pretest: "docker compose up" },
      [],
      [{ name: "test", reason: 'contains "docker"' }],
    ],
    [
      "a post hook is screened",
      { lint: "eslint .", postlint: "curl x" },
      [],
      [{ name: "lint", reason: 'contains "curl"' }],
    ],
    [
      "a cycle terminates",
      { lint: "npm run test", test: "npm run lint" },
      ["lint", "test"],
      [],
    ],
    [
      "workspace-wide runs are left out",
      { lint: "pnpm -r lint", test: "pnpm --filter a test" },
      [],
      [
        { name: "lint", reason: "runs scripts in other packages" },
        { name: "test", reason: "runs scripts in other packages" },
      ],
    ],
    [
      "a chain deeper than the limit is left out",
      {
        validate: "npm run a",
        a: "npm run b",
        b: "npm run c",
        c: "npm run d",
        d: "npm run e",
        e: "npm run f",
        f: "echo ok",
      },
      [],
      [
        {
          name: "validate",
          reason:
            "calls a, which calls b, which calls c, which calls d, which calls e, which calls scripts more than 5 deep",
        },
      ],
    ],
    [
      "a non-string script is left out",
      { lint: 5 },
      [],
      [{ name: "lint", reason: 'script "lint" is not a command' }],
    ],
    [
      "inherited names are not scripts",
      Object.create({ lint: "eslint ." }),
      [],
      [],
    ],
  ];
  for (const [label, scripts, allowed, screened] of gates) {
    test(label, () => {
      assert.deepEqual(screenGateScripts(scripts, catalog), {
        allowed,
        screened,
      });
    });
  }

  test("a 200k-character body screens in linear time", () => {
    const body = `${"a ".repeat(100000)}`;
    const started = hrtimeMs();
    screenGateScripts({ lint: body }, catalog);
    assert.ok(hrtimeMs() - started < 500);
  });
});

describe("github remote", () => {
  const at = String.fromCharCode(64);
  const gitAt = `git${at}`;
  const remotes = [
    ["https", "https://github.com/o/r.git", true],
    ["scp form", `${gitAt}github.com:o/r.git`, true],
    ["ssh url with port", `ssh://${gitAt}github.com:22/o/r.git`, true],
    ["credentials in the url", `https://user:tok${at}github.com/o/r`, true],
    ["mixed case host", "https://GitHub.com/o/r", true],
    ["another host", "https://gitlab.com/o/r.git", false],
    ["a lookalike host", "https://github.com.evil.test/o/r", false],
    ["github only in the path", "https://example.com/github.com/r", false],
    ["a lookalike suffix", `${gitAt}notgithub.com:o/r.git`, false],
    ["a local path", "../other/repo", false],
  ];
  for (const [label, url, expected] of remotes) {
    test(label, () => {
      const dir = repoWith({
        ".git/config": `[core]\n\tbare = false\n[remote "origin"]\n\turl = ${url}\n`,
      });
      assert.equal(hasGithubRemote(dir), expected);
    });
  }

  test("a url outside a remote section does not count", () => {
    const dir = repoWith({
      ".git/config": '[submodule "s"]\n\turl = https://github.com/o/r\n',
    });
    assert.equal(hasGithubRemote(dir), false);
  });

  test("a repo without a config has no remote", () => {
    assert.equal(hasGithubRemote(repoWith({})), false);
  });

  test("a gitdir pointer file is followed", () => {
    box.write(
      "store/config",
      `[remote "origin"]\n\turl = git${String.fromCharCode(64)}github.com:o/r.git\n`,
    );
    box.mkdir("linked");
    box.write("linked/.git", `gitdir: ${box.path("store")}\n`);
    assert.equal(hasGithubRemote(box.path("linked")), true);
  });

  test("a relative gitdir pointer is followed", () => {
    box.write(
      "linked/.hidden/config",
      '[remote "origin"]\n\turl = https://github.com/o/r\n',
    );
    box.write("linked/.git", "gitdir: .hidden\n");
    assert.equal(hasGithubRemote(box.path("linked")), true);
  });
});

describe("repo and workspace detection", () => {
  test("combines manager, scripts, ecosystems and remote", () => {
    const dir = repoWith({
      "package.json": pkg({ lint: "eslint .", validate: "pnpm deploy" }),
      "pnpm-lock.yaml": "",
      "go.mod": "module x\n",
      "Cargo.toml": "",
      ".git/config": '[remote "origin"]\n\turl = https://github.com/o/r\n',
    });
    assert.deepEqual(detectRepoStacks(dir, catalog), {
      packageManager: "pnpm",
      scripts: {
        allowed: ["lint"],
        screened: [{ name: "validate", reason: 'contains "deploy"' }],
      },
      ecosystems: ["go", "rust"],
      github: true,
    });
  });

  const ecosystems = [
    ["pyproject.toml", ["python"]],
    ["go.mod", ["go"]],
    ["Cargo.toml", ["rust"]],
    ["Makefile", []],
    ["build.gradle", []],
  ];
  for (const [marker, expected] of ecosystems) {
    test(`marker ${marker}`, () => {
      const dir = repoWith({ [marker]: "" });
      assert.deepEqual(detectRepoStacks(dir, catalog).ecosystems, expected);
    });
  }

  const broken = [
    ["invalid json", "{nope"],
    ["a json array", "[]"],
    ["json null", "null"],
    ["scripts as a list", '{"scripts":["lint"]}'],
    ["scripts as null", '{"scripts":null}'],
  ];
  for (const [label, text] of broken) {
    test(`unreadable package.json: ${label}`, () => {
      const dir = repoWith({ "package.json": text, "yarn.lock": "" });
      assert.deepEqual(detectRepoStacks(dir, catalog).scripts, {
        allowed: [],
        screened: [],
      });
    });
  }

  test("scripts are ignored without a package manager", () => {
    const dir = repoWith({ "package.json": pkg({ lint: "eslint ." }) });
    const found = detectRepoStacks(dir, catalog);
    assert.equal(found.packageManager, null);
    assert.deepEqual(found.scripts.allowed, []);
  });

  test("lists every child repo and never writes", () => {
    box.repo("one");
    box.write("one/pnpm-lock.yaml", "");
    box.write("one/package.json", pkg({ test: "node --test" }));
    box.repo("two");
    box.mkdir("plain");
    const found = detectWorkspaceStacks(box.root, catalog);
    assert.deepEqual(
      found.map((repo) => repo.name),
      ["one", "two"],
    );
    assert.deepEqual(found[0].scripts.allowed, ["test"]);
    assert.equal(found[1].packageManager, null);
  });
});
