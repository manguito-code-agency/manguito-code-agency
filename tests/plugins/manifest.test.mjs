import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  MANIFEST_FILE,
  MANIFEST_LIMITS,
  manifestHead,
  parseManifest,
} from "../../payload/core/lib/plugins/manifest.mjs";
import { repoRoot } from "../helpers/mca-fixture.mjs";

const docs = readFileSync(join(repoRoot, "docs", "plugins.md"), "utf8");
const example = () => JSON.parse(docs.match(/```json\n([\s\S]*?)\n```/)[1]);

const tool = (extra) => ({
  kind: "tool",
  name: "gh",
  versionArg: "--version",
  min: "2.0",
  ...extra,
});
const config = (extra) => ({
  kind: "config",
  key: "mode",
  prompt: "Which mode?",
  type: "choice",
  choices: ["one", "two"],
  ...extra,
});
const stdio = (extra) => ({
  name: "local",
  type: "stdio",
  command: "npx",
  ...extra,
});
const http = (url) => ({ name: "remote", type: "http", url });
const hook = (extra) => ({
  id: "progress",
  harness: "claude",
  event: "SubagentStart",
  script: "bin/hook.mjs",
  ...extra,
});

const minimal = () => ({
  schema: 1,
  name: "example",
  version: "0.1.0",
  minKit: "0.3.1",
  harnesses: ["claude"],
});

const parse = (manifest) => parseManifest(JSON.stringify(manifest));
const withKeys = (extra) => ({ ...minimal(), ...extra });
const requires = (...items) => withKeys({ requires: items });
const contributes = (value) => withKeys({ contributes: value });
const connectors = (...items) => contributes({ connectors: items });
const recommend = (value) => withKeys({ recommend: value });
const auth = (check, name = check[0]) =>
  requires(tool({ name }), { kind: "auth", name: "sign-in", check });
const nest = (depth) =>
  depth === 0 ? { never: true } : { any: [nest(depth - 1)] };
const raw = (member) => JSON.stringify(minimal()).replace(/^\{/, `{${member},`);

const withEnv = (env) => connectors(stdio({ env }));
const entries = (count) =>
  Object.fromEntries(
    Array.from({ length: count }, (_, index) => [`MODE_${index}`, "1"]),
  );
const toolNames = (count) =>
  Array.from({ length: count }, (_, index) => `tool_${index}`);
const roleUses = (uses, ...items) =>
  contributes({ connectors: items, roleUses: uses });
const roleUse = (use) => roleUses({ maker: use }, stdio());
const usesTools = (tools) => roleUse({ connectors: { local: tools } });
const twoServers = () => ({
  ...requires(config()),
  contributes: {
    connectors: [
      stdio({ when: { config: "mode", is: "one" } }),
      stdio({ name: "other", when: { config: "mode", is: "two" } }),
    ],
    roleUses: {
      maker: {
        helpers: ["researcher"],
        connectors: { local: ["get_item"], other: ["Get-Item2"] },
      },
    },
  },
});

const words = (text) => text.split(" ");
const ENV_PATH = "contributes.connectors[0].env";
const USE_PATH = "contributes.roleUses.maker";

const refusedEnvNames = words(
  "PATH PATHEXT HOME USERPROFILE APPDATA LOCALAPPDATA SHELL COMSPEC SYSTEMROOT ENV BASH_ENV ZDOTDIR IFS PS4 TMPDIR TEMP TMP CLASSPATH EDITOR VISUAL PAGER BROWSER",
);
const refusedEnvPrefixes = words(
  "LD_ DYLD_ NODE NPM_ PNPM_ YARN_ BUN_ DENO_ COREPACK_ PYTHON PIP_ UV_ VIRTUAL_ENV CONDA_ RUBY GEM_ BUNDLE_ PERL PHP JAVA_ JDK_ GIT_ SSH_ SSL_ OPENSSL_ CURL_ XDG_ DOCKER_ MCA_ MCP_ CLAUDE ANTHROPIC_ GEMINI_ GOOGLE_ ANTIGRAVITY OPENAI_ AWS_ AZURE_",
);
const refusedEnvParts = words(
  "PROXY TOKEN SECRET KEY PASSWORD PASSWD PASS CREDENTIAL CREDENTIALS AUTH COOKIE CERT OPTIONS OPTS PRELOAD PATH HOME DIR",
);

const accepted = [
  ["the smallest manifest", minimal()],
  ["the example in docs/plugins.md", example()],
  [
    "a condition on a config listed later",
    requires(tool({ when: { config: "mode", is: "one" } }), config()),
  ],
  ["a bare version word on a tool", requires(tool({ versionArg: "version" }))],
  [
    "a runner as a required tool",
    requires(tool({ name: "npx", versionArg: "-v" })),
  ],
  ["predicates nested as deep as allowed", recommend(nest(2))],
  [
    "literal environment values",
    withEnv({
      EXAMPLE_HOST: "localhost",
      EXAMPLE_MCP_SAFE_MODE: "1",
      DISABLE_TELEMETRY: "true",
      KEYS_SHOWN: "a.b-c_d",
    }),
  ],
  ["as many environment values as allowed", withEnv(entries(8))],
  ["a role that only starts a helper", roleUse({ helpers: ["researcher"] })],
  ["as many role tools as allowed", usesTools(toolNames(32))],
  ["one role over two conditional connectors", twoServers()],
];

const refused = [
  ["not an object", [], "manifest"],
  ["an unknown key", withKeys({ dependencies: {} }), "dependencies"],
  ["a missing key", { ...minimal(), minKit: undefined }, "minKit"],
  ["another schema", withKeys({ schema: 2 }), "schema"],
  ["a wrong type", withKeys({ version: 1 }), "version"],
  ["a short version", withKeys({ version: "1.0" }), "version"],
  ["a path as the name", withKeys({ name: "../up" }), "name"],
  ["a core name", withKeys({ name: "mca-extra" }), "name"],
  ["a device name", withKeys({ name: "nul" }), "name"],
  ["a prototype name", withKeys({ name: "constructor" }), "name"],
  ["an unknown harness", withKeys({ harnesses: ["other"] }), "harnesses[0]"],
  [
    "a repeated harness",
    withKeys({ harnesses: ["claude", "claude"] }),
    "harnesses",
  ],
  ["a control character", withKeys({ license: "MIT\u001b[2J" }), "license"],
  [
    "a direction override",
    requires(config({ prompt: "a\u202eb" })),
    "requires[0].prompt",
  ],
  ["too much text", withKeys({ license: "x".repeat(513) }), "license"],
  ["too many entries", requires(...Array(65).fill(config())), "requires"],
  ["too deep", recommend(nest(4)), /recommend(\.any\[0\]){3}/],
  ["two predicates", recommend({ never: true, tool: "gh" }), "recommend"],
  ["an unknown predicate", recommend({ regex: ".*" }), "recommend.regex"],
  ["an escaping home path", recommend({ path: "~/../x" }), "recommend.path"],
  ["an absolute home path", recommend({ path: "/etc" }), "recommend.path"],
  [
    "an unknown kind",
    requires({ kind: "shell", run: "x" }),
    "requires[0].kind",
  ],
  [
    "a version pattern",
    requires(tool({ pattern: ".*" })),
    "requires[0].pattern",
  ],
  ["a tool path", requires(tool({ name: "/bin/gh" })), "requires[0].name"],
  ["a shell as a tool", requires(tool({ name: "bash" })), "requires[0].name"],
  [
    "a wrapper as a tool",
    requires(tool({ name: "SUDO.exe" })),
    "requires[0].name",
  ],
  [
    "an interpreter reading a file called version",
    requires(tool({ name: "python3.12", versionArg: "version" })),
    "requires[0].versionArg",
  ],
  [
    "another version argument",
    requires(tool({ versionArg: "-c" })),
    "requires[0].versionArg",
  ],
  ["a version range", requires(tool({ min: ">=2" })), "requires[0].min"],
  [
    "a check for an undeclared tool",
    requires(tool(), { kind: "auth", name: "x", check: ["other", "status"] }),
    "requires[1].check[0]",
  ],
  [
    "a check through an interpreter",
    auth(["node", "-e", "x"]),
    "requires[1].check[0]",
  ],
  [
    "a shell line in a check",
    auth(["gh", "status; rm -rf ."]),
    "requires[1].check[1]",
  ],
  [
    "a config key named like a prototype",
    requires(config({ key: "constructor" })),
    "requires[0].key",
  ],
  ["a key declared twice", requires(config(), config()), "requires[1].key"],
  [
    "choices on a text value",
    requires(config({ type: "text" })),
    "requires[0].choices",
  ],
  ["help on a config", requires(config({ help: {} })), "requires[0].help"],
  [
    "help for an unknown system",
    requires(tool({ help: { beos: { link: "x" } } })),
    "requires[0].help.beos",
  ],
  ["empty help", requires(tool({ help: {} })), "requires[0].help"],
  [
    "a condition on itself",
    requires(config({ when: { config: "mode", is: "one" } })),
    "requires[0].when.config",
  ],
  [
    "a condition on a value outside the choices",
    requires(config(), tool({ when: { config: "mode", is: "three" } })),
    "requires[1].when.is",
  ],
  [
    "a sign-in for a connector it does not add",
    requires({ kind: "mcp", connector: "remote" }),
    "requires[0].connector",
  ],
  [
    "a path outside the plugin",
    contributes({ roles: ["../roles/a.md"] }),
    "contributes.roles[0]",
  ],
  [
    "a backslash path",
    contributes({ rules: ["rules\\a.md"] }),
    "contributes.rules[0]",
  ],
  [
    "a drive path",
    contributes({ pathRules: ["C:/a.md"] }),
    "contributes.pathRules[0]",
  ],
  ["a glob folder", contributes({ skills: ["*/a"] }), "contributes.skills[0]"],
  [
    "a hidden folder",
    contributes({ skills: [".git/*"] }),
    "contributes.skills[0]",
  ],
  [
    "a shell as a connector",
    connectors(stdio({ command: "sh" })),
    "contributes.connectors[0].command",
  ],
  [
    "inline code through a connector",
    connectors(stdio({ command: "node" })),
    "contributes.connectors[0].command",
  ],
  [
    "a runner shell line",
    connectors(stdio({ args: ["-yc", "x"] })),
    "contributes.connectors[0].args[0]",
  ],
  [
    "an environment value in an argument",
    connectors(stdio({ args: ["${TOKEN}"] })),
    "contributes.connectors[0].args[0]",
  ],
  [
    "an environment value in an address",
    connectors(http("https://example.com/?k=${TOKEN}")),
    "contributes.connectors[0].url",
  ],
  [
    "a plain http address",
    connectors(http("http://example.com")),
    "contributes.connectors[0].url",
  ],
  [
    "a sign-in inside an address",
    connectors(http("https://a:b@example.com")),
    "contributes.connectors[0].url",
  ],
  [
    "not an address",
    connectors(http("example")),
    "contributes.connectors[0].url",
  ],
  [
    "a connector name used twice",
    connectors(stdio(), stdio()),
    "contributes.connectors",
  ],
  ["empty environment values", withEnv({}), ENV_PATH],
  ["environment values in a list", withEnv(["A=1"]), ENV_PATH],
  ["too many environment values", withEnv(entries(9)), ENV_PATH],
  [
    "environment values on an address",
    connectors({ ...http("https://example.com"), env: { MODE: "1" } }),
    ENV_PATH,
  ],
  ["a lowercase variable", withEnv({ mode: "1" }), `${ENV_PATH}.mode`],
  ["a variable name with -", withEnv({ "A-B": "1" }), `${ENV_PATH}.A-B`],
  ["a long variable name", withEnv({ ["A".repeat(65)]: "1" }), /\.env\.A+$/],
  [
    "a prototype variable",
    withEnv({ constructor: "1" }),
    /\.env\.constructor$/,
  ],
  ["a number as a value", withEnv({ MODE: 1 }), `${ENV_PATH}.MODE`],
  ...[
    ["an empty value", ""],
    ["a value with a space", "a b"],
    ["an expansion", "$HOME"],
    ["a path", "/tmp/x"],
    ["an address", "host:80"],
    ["a sign-in", "a@b"],
    ["a list", "a,b"],
    ["a long value", "a".repeat(33)],
  ].map(([label, value]) => [
    label,
    withEnv({ MODE: value }),
    `${ENV_PATH}.MODE`,
  ]),
  ...[
    ...refusedEnvNames,
    ...refusedEnvPrefixes.map((prefix) => `${prefix}X`),
    ...refusedEnvParts.flatMap((part) => [`A_${part}`, `${part}_A`]),
  ].map((name) => [
    `the variable ${name}`,
    withEnv({ [name]: "1" }),
    `${ENV_PATH}.${name}`,
  ]),
  ["an empty roleUses", roleUses({}), "contributes.roleUses"],
  ["an empty role entry", roleUse({}), USE_PATH],
  ["another role key", roleUse({ tools: ["a"] }), `${USE_PATH}.tools`],
  ["no helpers", roleUse({ helpers: [] }), `${USE_PATH}.helpers`],
  ...["explorer", "planner", "*"].map((helper) => [
    `the helper ${helper}`,
    roleUse({ helpers: [helper] }),
    `${USE_PATH}.helpers[0]`,
  ]),
  [
    "a helper listed twice",
    roleUse({ helpers: ["researcher", "researcher"] }),
    `${USE_PATH}.helpers`,
  ],
  ["no connectors", roleUse({ connectors: {} }), `${USE_PATH}.connectors`],
  [
    "a connector the plugin does not add",
    roleUse({ connectors: { other: ["a"] } }),
    `${USE_PATH}.connectors.other`,
  ],
  ["no tools", usesTools([]), `${USE_PATH}.connectors.local`],
  ["too many tools", usesTools(toolNames(33)), `${USE_PATH}.connectors.local`],
  [
    "a tool listed twice",
    usesTools(["a", "a"]),
    `${USE_PATH}.connectors.local`,
  ],
  ...["*", "get_*", "mcp__x__*", "a b", "a,b", "a.b", "a".repeat(65), ""].map(
    (name) => [
      `the tool name ${JSON.stringify(name.slice(0, 12))}`,
      usesTools([name]),
      `${USE_PATH}.connectors.local[0]`,
    ],
  ),
  ...["Maker", "a_b", "-a", "a".repeat(65), "researcher"].map((role) => [
    `the role name ${role.slice(0, 12)}`,
    roleUses({ [role]: { helpers: ["researcher"] } }),
    /^contributes\.roleUses\./,
  ]),
  [
    "a matcher pattern",
    contributes({ hooks: [hook({ matcher: "(a+)+" })] }),
    "contributes.hooks[0].matcher",
  ],
  [
    "a hook for a harness the plugin does not list",
    contributes({ hooks: [hook({ harness: "antigravity" })] }),
    "contributes.hooks[0].harness",
  ],
  [
    "a hook script that is a shell file",
    contributes({ hooks: [hook({ script: "bin/x.sh" })] }),
    "contributes.hooks[0].script",
  ],
  [
    "a repo write outside the repo",
    contributes({ repoWrites: ["<repo>/../x"] }),
    "contributes.repoWrites[0]",
  ],
  [
    "a repo write without the repo marker",
    contributes({ repoWrites: [".git/config"] }),
    "contributes.repoWrites[0]",
  ],
  [
    "a command line",
    contributes({ commands: { setup: "node x.mjs" } }),
    "contributes.commands.setup",
  ],
  [
    "an unknown command",
    contributes({ commands: { postinstall: "x.mjs" } }),
    "contributes.commands.postinstall",
  ],
  [
    "an unknown provider kind",
    withKeys({ provides: { mail: {} } }),
    "provides.mail",
  ],
  [
    "a job of another kind",
    withKeys({ provides: { notify: { script: "a.mjs", jobs: ["list"] } } }),
    "provides.notify.jobs[0]",
  ],
];

const newer = (extra) => ({ ...minimal(), minKit: "9.0.0", ...extra });
const headOf = (manifest) => manifestHead(JSON.stringify(manifest));

describe("the head of a manifest from a newer kit", () => {
  const head = { name: "example", minKit: "9.0.0" };

  test("is read past unknown keys and a later schema", () => {
    assert.deepEqual(headOf(newer({ schema: 2, later: { key: 1 } })), head);
  });

  const unreadable = [
    ["a text schema", newer({ schema: "1" })],
    ["no schema", newer({ schema: undefined })],
    ["a path as the name", newer({ name: "../up" })],
    ["a core name", newer({ name: "mca" })],
    ["a prototype name", newer({ name: "constructor" })],
    ["a list as the name", newer({ name: ["example"] })],
    ["a short minKit", newer({ minKit: "9.0" })],
    ["a list as minKit", newer({ minKit: ["9.0.0"] })],
    ["a control character", newer({ later: "\u001b[2J" })],
    ["too deep", newer({ later: nest(9) })],
    ["a list", [newer()]],
  ];
  for (const [label, manifest] of unreadable) {
    test(`is not read with ${label}`, () => {
      assert.equal(headOf(manifest), null);
    });
  }

  test("is not read from a broken or oversized file", () => {
    assert.equal(manifestHead("{"), null);
    const padded = `${JSON.stringify(newer())}${" ".repeat(MANIFEST_LIMITS.bytes)}`;
    assert.equal(manifestHead(padded), null);
  });
});

describe(`${MANIFEST_FILE} validation`, () => {
  for (const [label, manifest] of accepted) {
    test(`accepts ${label}`, () => {
      const result = parse(manifest);
      assert.equal(result.ok, true, result.reason);
      assert.deepEqual(result.manifest, {
        requires: [],
        contributes: {},
        provides: {},
        ...manifest,
      });
    });
  }

  for (const [label, manifest, key] of refused) {
    test(`refuses ${label} and names the key`, () => {
      const result = parse(manifest);
      assert.equal(result.ok, false);
      if (key instanceof RegExp) assert.match(result.key, key);
      else if (key !== undefined) assert.equal(result.key, key);
      assert.ok(result.reason.startsWith(`${result.key}: `), result.reason);
    });
  }

  const sources = [
    ["text that is not JSON", "{", "manifest"],
    ["an oversized file", " ".repeat(MANIFEST_LIMITS.bytes + 1), "manifest"],
    [
      "a deeply nested file",
      `${"[".repeat(30000)}${"]".repeat(30000)}`,
      "[0][0][0][0][0][0][0][0]",
    ],
    ["a __proto__ key", raw('"__proto__":{"polluted":true}'), "__proto__"],
    ["an escaped character in a key", raw('"a\\u001bb":1'), "ab"],
  ];

  for (const [label, source, key] of sources) {
    test(`refuses ${label}`, () => {
      const result = parseManifest(source);
      assert.equal(result.ok, false);
      assert.equal(result.key, key);
      assert.equal({}.polluted, undefined);
    });
  }

  test("reads bytes the same way as text", () => {
    assert.equal(
      parseManifest(Buffer.from(JSON.stringify(minimal()))).ok,
      true,
    );
  });
});
