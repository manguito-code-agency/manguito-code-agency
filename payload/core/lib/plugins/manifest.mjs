import { HIDDEN } from "../printable.mjs";

export const MANIFEST_FILE = "mca-plugin.json";

export const MANIFEST_LIMITS = {
  bytes: 65536,
  depth: 8,
  items: 64,
  keys: 32,
  string: 512,
};

const HARNESSES = ["claude", "antigravity"];
export const SYSTEM_NAMES = {
  darwin: "macos",
  linux: "linux",
  win32: "windows",
};
const SYSTEMS = Object.keys(SYSTEM_NAMES);
const VERSION_ARGS = ["--version", "-version", "version", "-v"];
const CONFIG_TYPES = ["choice", "slug", "url", "email", "text"];
export const PROVIDER_JOBS = {
  tracker: [
    "list",
    "get",
    "create",
    "comment",
    "progress",
    "link-pr",
    "move",
    "pending",
    "send",
  ],
  notify: ["send"],
};

export const UNPRINTABLE = HIDDEN;
const NAME = /^[a-z][a-z0-9-]{0,38}[a-z0-9]$|^[a-z]$/;
const RESERVED_NAME = /^(mca(-.*)?|con|prn|aux|nul|com\d|lpt\d)$/;
const PROGRAM = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/;
const VERSION = /^(0|[1-9]\d{0,5})(\.(0|[1-9]\d{0,5})){2}$/;
const MINIMUM = /^\d{1,6}\.\d{1,6}(\.\d{1,6})?$/;
const LICENSE = /^[A-Za-z0-9.+() -]{1,64}$/;
const HOST = /^[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9-]+)+$/;
const CONNECTOR = /^[a-z0-9][a-z0-9-]{0,63}$/;
const HARNESS_CONNECTOR = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const CHECK_ARG = /^[A-Za-z0-9@_+=:,./-]{1,128}$/;
const CHOICE = /^[A-Za-z0-9._-]{1,64}$/;
const EVENT = /^[A-Z][A-Za-z]{0,39}$/;
const MATCHER = /^(\*|([A-Za-z0-9_-]+(\|[A-Za-z0-9_-]+)*)?)$/;
const SEGMENT = /^[A-Za-z0-9_@.-]+$/;
const ENV_NAME = /^[A-Z][A-Z0-9_]{0,63}$/;
const ENV_VALUE = /^[A-Za-z0-9._-]{1,32}$/;
const ENV_ENTRIES = 8;
const LABEL_LENGTH = 80;
const GENERATED_TYPES = ["slug", "text"];
const GENERATED_ROOM = 32;
const ROLE_NAME = /^(?=.{1,64}$)[a-z0-9]+(-[a-z0-9]+)*$/;
const ROLE_HELPERS = ["researcher"];
export const GRANTED_CORE_ROLE = "explorer";
const TOOL_NAME = /^[A-Za-z0-9_-]{1,64}$/;
const ROLE_TOOLS = 32;

const ENV_REFUSED_NAMES = new Set(
  "PATH PATHEXT HOME USERPROFILE APPDATA LOCALAPPDATA SHELL COMSPEC SYSTEMROOT ENV BASH_ENV ZDOTDIR IFS PS4 TMPDIR TEMP TMP CLASSPATH EDITOR VISUAL PAGER BROWSER".split(
    " ",
  ),
);
const ENV_REFUSED_PREFIXES =
  "LD_ DYLD_ NODE NPM_ PNPM_ YARN_ BUN_ DENO_ COREPACK_ PYTHON PIP_ UV_ VIRTUAL_ENV CONDA_ RUBY GEM_ BUNDLE_ PERL PHP JAVA_ JDK_ GIT_ SSH_ SSL_ OPENSSL_ CURL_ XDG_ DOCKER_ MCA_ MCP_ CLAUDE ANTHROPIC_ GEMINI_ GOOGLE_ ANTIGRAVITY OPENAI_ AWS_ AZURE_".split(
    " ",
  );
const ENV_REFUSED_PARTS = new Set(
  "PROXY TOKEN SECRET KEY PASSWORD PASSWD PASS CREDENTIAL CREDENTIALS AUTH COOKIE CERT OPTIONS OPTS PRELOAD PATH HOME DIR".split(
    " ",
  ),
);

const SHELLS = new Set(
  "sh bash zsh dash ash fish ksh csh tcsh cmd powershell pwsh env xargs sudo doas su nohup nice timeout time exec eval command start open".split(
    " ",
  ),
);
const INTERPRETERS = new Set(
  "node nodejs python ruby perl php lua osascript".split(" "),
);
const RUNNERS = new Set(
  "npx npm pnpm yarn bunx bun deno uvx uv pipx pip make just rake task".split(
    " ",
  ),
);
const INLINE_CODE_ARG = /^(-[A-Za-z]*c|--call|--shell-mode)(=|$)|^-c./;

class ManifestError extends Error {
  constructor(key, why) {
    super(`${key}: ${why}`);
    this.key = key;
  }
}

function fail(key, why) {
  throw new ManifestError(key, why);
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function member(parent, name) {
  const shown = [...name.slice(0, 40)]
    .filter((char) => !UNPRINTABLE.test(char))
    .join("");
  return parent === "" ? shown : `${parent}.${shown}`;
}

function isPrototypeName(name) {
  return name === "prototype" || name in Object.prototype;
}

function checkBounds(value, key, depth) {
  if (typeof value === "string") {
    if (value.length > MANIFEST_LIMITS.string) fail(key, "text is too long");
    if (UNPRINTABLE.test(value)) fail(key, "has a control character");
    return;
  }
  if (value === null || typeof value !== "object") return;
  if (depth > MANIFEST_LIMITS.depth) fail(key, "is nested too deeply");
  const list = Array.isArray(value);
  const entries = Object.entries(value);
  const limit = list ? MANIFEST_LIMITS.items : MANIFEST_LIMITS.keys;
  if (entries.length > limit) fail(key || "manifest", "has too many entries");
  for (const [name, child] of entries) {
    const at = list ? `${key}[${name}]` : member(key, name);
    if (!list && isPrototypeName(name)) fail(at, "is not an allowed key");
    checkBounds(child, at, depth + 1);
  }
}

function object(value, key, required, optional = []) {
  if (!isPlainObject(value)) fail(key || "manifest", "must be an object");
  const known = new Set([...required, ...optional]);
  for (const name of Object.keys(value)) {
    if (!known.has(name)) fail(member(key, name), "is an unknown key");
  }
  for (const name of required) {
    if (!Object.hasOwn(value, name)) fail(member(key, name), "is missing");
  }
  return value;
}

function list(value, key, each, { min = 0, max = MANIFEST_LIMITS.items } = {}) {
  if (!Array.isArray(value)) fail(key, "must be a list");
  if (value.length < min) fail(key, "must not be empty");
  if (value.length > max) fail(key, `has more than ${max} entries`);
  value.forEach((item, index) => each(item, `${key}[${index}]`));
  return value;
}

function unique(values, key, what) {
  const repeated = values.find(
    (value, index) => values.indexOf(value) !== index,
  );
  if (repeated !== undefined) fail(key, `lists the same ${what} twice`);
}

function string(value, key, max = MANIFEST_LIMITS.string) {
  if (typeof value !== "string" || value === "") fail(key, "must be text");
  if (value.length > max) fail(key, "text is too long");
  return value;
}

function matching(value, key, pattern, what) {
  if (!pattern.test(string(value, key))) fail(key, `must be ${what}`);
  return value;
}

function oneOf(value, key, choices) {
  if (!choices.includes(value)) {
    fail(key, `must be one of ${choices.join(", ")}`);
  }
  return value;
}

function subset(value, key, choices) {
  list(value, key, (item, at) => oneOf(item, at, choices), { min: 1 });
  unique(value, key, "value");
  return value;
}

function identifier(value, key) {
  matching(value, key, NAME, "a lowercase name of letters, digits and -");
  if (isPrototypeName(value)) fail(key, "is a reserved name");
}

function baseName(program) {
  return program
    .toLowerCase()
    .replace(/\.(exe|cmd|bat|com)$/, "")
    .replace(/(?<=[a-z])[\d.]+$/, "");
}

function program(value, key) {
  matching(value, key, PROGRAM, "a bare program name");
  if (SHELLS.has(baseName(value))) {
    fail(key, "may not be a shell or a command wrapper");
  }
}

function path(value, key, { lead = "", leaf } = {}) {
  string(value, key, 200);
  if (!value.startsWith(lead)) fail(key, `must start with ${lead}`);
  const segments = value.slice(lead.length).split("/");
  const last = segments.pop();
  const isPlain = (part) =>
    SEGMENT.test(part) && !part.endsWith(".") && part !== "..";
  if (!segments.every(isPlain) || !(leaf?.test(last) || isPlain(last))) {
    fail(key, "must be a relative path that stays inside its root");
  }
}

function script(value, key) {
  path(value, key);
  if (!/\.(mjs|cjs|js)$/.test(value)) {
    fail(key, "must be a .mjs, .cjs or .js file");
  }
}

function visible(value, key) {
  if (value.split("/").some((part) => part.startsWith("."))) {
    fail(key, "may not use hidden files or folders");
  }
}

function markdown(value, key) {
  path(value, key, { leaf: /^\*\.md$/ });
  if (!value.endsWith(".md")) fail(key, "must end in .md");
  visible(value, key);
}

function skillFolder(value, key) {
  path(value, key, { leaf: /^\*$/ });
  visible(value, key);
}

function folderPath(value, key, lead) {
  const slash = typeof value === "string" && value.endsWith("/");
  path(slash ? value.slice(0, -1) : value, key, { lead });
}

const repoPath = (value, key) => folderPath(value, key, "<repo>/");
const homePath = (value, key) => folderPath(value, key, "~/");

const PREDICATES = {
  gitRemoteHost: (value, key) => matching(value, key, HOST, "a host name"),
  connector: (value, key) =>
    matching(value, key, HARNESS_CONNECTOR, "a connector name"),
  stack: (value, key) => identifier(value, key),
  tool: (value, key) => matching(value, key, PROGRAM, "a bare program name"),
  path: homePath,
  never: (value, key) => oneOf(value, key, [true]),
  any: predicates,
  all: predicates,
};

function predicate(value, key) {
  object(value, key, [], Object.keys(PREDICATES));
  const names = Object.keys(value);
  if (names.length !== 1) fail(key, "must hold exactly one predicate");
  PREDICATES[names[0]](value[names[0]], member(key, names[0]));
}

function predicates(value, key) {
  list(value, key, predicate, { min: 1, max: 16 });
}

function condition(value, key, configs) {
  object(value, key, CONDITION_KEYS);
  const config = configs.get(value.config);
  if (config === undefined) {
    fail(`${key}.config`, "names no config requirement listed here");
  }
  string(value.is, `${key}.is`, 200);
  if (config.type === "choice") {
    oneOf(value.is, `${key}.is`, config.choices);
  }
}

const HTTPS_ADDRESS = /^https:\/\/[^/\\]/;

export function isHelpLink(text) {
  if (/\s/.test(text) || !HTTPS_ADDRESS.test(text) || !URL.canParse(text)) {
    return false;
  }
  const url = new URL(text);
  return url.username === "" && !url.password;
}

export function addressProblem({ requires, contributes }) {
  for (const [at, { url }] of (contributes.connectors ?? []).entries()) {
    if (url === undefined || HTTPS_ADDRESS.test(url)) continue;
    return `contributes.connectors[${at}].url: must start with https://`;
  }
  for (const [at, { help: entries = {} }] of requires.entries()) {
    for (const [audience, { link }] of Object.entries(entries)) {
      if (link === undefined || isHelpLink(link)) continue;
      return `requires[${at}].help.${audience}.link: must be one address that starts with https://, without spaces or a sign-in`;
    }
  }
  return null;
}

function help(value, key, audiences) {
  object(value, key, [], audiences);
  if (Object.keys(value).length === 0) fail(key, "must not be empty");
  for (const [audience, entry] of Object.entries(value)) {
    const at = `${key}.${audience}`;
    object(entry, at, [], ["link", "command"]);
    if (Object.keys(entry).length === 0) fail(at, "needs a link or a command");
    for (const [name, text] of Object.entries(entry)) {
      string(text, `${at}.${name}`, 300);
    }
  }
}

function labels(item, key) {
  if (item.type !== "choice") fail(key, "belongs to the choice type");
  keyed(item.labels, key, (text, at, name) => {
    if (!item.choices.includes(name)) fail(at, "is not one of the choices");
    string(text, at, LABEL_LENGTH);
  });
}

function generated(item, key) {
  oneOf(item.generate, key, [true]);
  if (!GENERATED_TYPES.includes(item.type)) {
    fail(key, `belongs to the ${GENERATED_TYPES.join(" and ")} types`);
  }
  if (Object.hasOwn(item, "default")) fail(key, "cannot go with a default");
  if ((item.max ?? GENERATED_ROOM) < GENERATED_ROOM) {
    fail(key, `needs a max of ${GENERATED_ROOM} or more`);
  }
}

const OS_HELP = [...SYSTEMS, "any"];

const SHARED_REQUIREMENT = ["os", "when"];
const CONDITION_KEYS = ["config", "is"];
const HOOK_KEYS = ["id", "harness", "event", "script"];
const HOOK_OPTIONAL = ["matcher"];
const CONNECTOR_KEYS = ["name", "type"];
const CONNECTOR_OPTIONAL = ["when", "deny"];
const PROVIDER_KEYS = ["script", "jobs"];
const ROLE_USE_KEYS = ["helpers", "connectors"];
const COMMAND_NAMES = ["setup", "test"];
const TOP_KEYS = ["schema", "name", "version", "minKit", "harnesses"];
const TOP_OPTIONAL = [
  "description",
  "license",
  "recommend",
  "systems",
  "requires",
  "contributes",
  "provides",
  "afterInstall",
];

const REQUIREMENTS = {
  tool: {
    required: ["name", "versionArg", "min"],
    help: OS_HELP,
    check(item, key) {
      program(item.name, `${key}.name`);
      oneOf(item.versionArg, `${key}.versionArg`, VERSION_ARGS);
      const base = baseName(item.name);
      const bare = !item.versionArg.startsWith("-");
      if (bare && (INTERPRETERS.has(base) || RUNNERS.has(base))) {
        fail(`${key}.versionArg`, "must start with - for this program");
      }
      matching(item.min, `${key}.min`, MINIMUM, "a version like 1.2 or 1.2.3");
    },
  },
  auth: {
    required: ["name", "check"],
    help: OS_HELP,
    check(item, key, { tools }) {
      string(item.name, `${key}.name`, 60);
      list(
        item.check,
        `${key}.check`,
        (arg, at) => matching(arg, at, CHECK_ARG, "a plain argument"),
        { min: 1, max: 16 },
      );
      const [first] = item.check;
      if (!tools.has(first)) {
        fail(`${key}.check[0]`, "must be the name of a tool requirement");
      }
      const base = baseName(first);
      if (INTERPRETERS.has(base) || RUNNERS.has(base)) {
        fail(`${key}.check[0]`, "may not be an interpreter or a runner");
      }
    },
  },
  mcp: {
    required: ["connector"],
    help: HARNESSES,
    check(item, key, { connectors }) {
      if (!connectors.has(item.connector)) {
        fail(`${key}.connector`, "names no connector this plugin contributes");
      }
    },
  },
  config: {
    required: ["key", "prompt", "type"],
    optional: ["choices", "max", "secure", "labels", "default", "generate"],
    check(item, key, { configs }) {
      identifier(item.key, `${key}.key`);
      if (configs.has(item.key)) fail(`${key}.key`, "is declared twice");
      string(item.prompt, `${key}.prompt`, 200);
      oneOf(item.type, `${key}.type`, CONFIG_TYPES);
      if ((item.type === "choice") !== Object.hasOwn(item, "choices")) {
        fail(`${key}.choices`, "belongs to the choice type, which needs it");
      }
      if (item.type === "choice") {
        list(
          item.choices,
          `${key}.choices`,
          (choice, at) => matching(choice, at, CHOICE, "a plain word"),
          { min: 1, max: 16 },
        );
        unique(item.choices, `${key}.choices`, "choice");
      }
      if (Object.hasOwn(item, "secure")) {
        if (item.type !== "url") {
          fail(`${key}.secure`, "belongs to the url type");
        }
        oneOf(item.secure, `${key}.secure`, [true, false]);
      }
      const max = item.max ?? 1;
      if (!Number.isInteger(max) || max < 1 || max > MANIFEST_LIMITS.string) {
        fail(`${key}.max`, `must be 1 to ${MANIFEST_LIMITS.string}`);
      }
      if (Object.hasOwn(item, "labels")) labels(item, `${key}.labels`);
      if (Object.hasOwn(item, "default")) {
        string(item.default, `${key}.default`);
        if (item.type === "choice") {
          oneOf(item.default, `${key}.default`, item.choices);
        }
      }
      if (Object.hasOwn(item, "generate")) generated(item, `${key}.generate`);
    },
  },
};

function optionalKeys({ help: audiences, optional = [] }) {
  return [
    ...SHARED_REQUIREMENT,
    ...(audiences === undefined ? [] : ["help"]),
    ...optional,
  ];
}

function requirement(item, key, context) {
  if (!isPlainObject(item)) fail(key, "must be an object");
  oneOf(item.kind, `${key}.kind`, Object.keys(REQUIREMENTS));
  const spec = REQUIREMENTS[item.kind];
  object(item, key, ["kind", ...spec.required], optionalKeys(spec));
  spec.check(item, key, context);
  if (Object.hasOwn(item, "os")) subset(item.os, `${key}.os`, SYSTEMS);
  if (Object.hasOwn(item, "when")) {
    condition(item.when, `${key}.when`, context.configs);
  }
  if (Object.hasOwn(item, "help")) help(item.help, `${key}.help`, spec.help);
  if (item.kind === "config") context.configs.set(item.key, item);
}

function keyed(value, key, each) {
  if (!isPlainObject(value)) fail(key, "must be an object");
  const entries = Object.entries(value);
  if (entries.length === 0) fail(key, "must not be empty");
  for (const [name, child] of entries) each(child, member(key, name), name);
}

function isRefusedEnv(name) {
  return (
    ENV_REFUSED_NAMES.has(name) ||
    ENV_REFUSED_PREFIXES.some((prefix) => name.startsWith(prefix)) ||
    name.split("_").some((part) => ENV_REFUSED_PARTS.has(part))
  );
}

function environment(value, key) {
  keyed(value, key, (text, at, name) => {
    if (!ENV_NAME.test(name)) {
      fail(at, "must be a name of capital letters, digits and _");
    }
    if (isRefusedEnv(name)) fail(at, "may not be set by a plugin");
    matching(text, at, ENV_VALUE, "a plain word of at most 32 characters");
  });
  if (Object.keys(value).length > ENV_ENTRIES) {
    fail(key, `has more than ${ENV_ENTRIES} entries`);
  }
}

const TRANSPORTS = {
  stdio: {
    required: ["command"],
    optional: ["args", "env"],
    check(item, key) {
      program(item.command, `${key}.command`);
      const base = baseName(item.command);
      if (INTERPRETERS.has(base)) {
        fail(`${key}.command`, "may not be an interpreter");
      }
      if (Object.hasOwn(item, "env")) environment(item.env, `${key}.env`);
      if (!Object.hasOwn(item, "args")) return;
      list(item.args, `${key}.args`, (arg, at) => {
        string(arg, at, 256);
        if (arg.includes("$")) fail(at, "may not expand environment variables");
        if (RUNNERS.has(base) && INLINE_CODE_ARG.test(arg)) {
          fail(at, "may not pass a shell line");
        }
      });
    },
  },
  http: {
    required: ["url"],
    check(item, key) {
      const at = `${key}.url`;
      const url = URL.canParse(string(item.url, at)) && new URL(item.url);
      const plain =
        url.protocol === "https:" && url.username === "" && !url.password;
      if (!plain) fail(at, "must be an https address without a sign-in");
      if (item.url.includes("$")) {
        fail(at, "may not expand environment variables");
      }
    },
  },
};

function toolNames(value, key) {
  list(
    value,
    key,
    (tool, at) => matching(tool, at, TOOL_NAME, "an exact tool name"),
    { min: 1, max: ROLE_TOOLS },
  );
  unique(value, key, "tool");
}

function connector(item, key, context) {
  if (!isPlainObject(item)) fail(key, "must be an object");
  oneOf(item.type, `${key}.type`, Object.keys(TRANSPORTS));
  const spec = TRANSPORTS[item.type];
  object(
    item,
    key,
    [...CONNECTOR_KEYS, ...spec.required],
    [...CONNECTOR_OPTIONAL, ...(spec.optional ?? [])],
  );
  matching(item.name, `${key}.name`, CONNECTOR, "a connector name");
  if (isPrototypeName(item.name)) fail(`${key}.name`, "is a reserved name");
  spec.check(item, key);
  if (Object.hasOwn(item, "deny")) toolNames(item.deny, `${key}.deny`);
  if (Object.hasOwn(item, "when")) {
    condition(item.when, `${key}.when`, context.configs);
  }
}

function hook(item, key, { harnesses }) {
  object(item, key, HOOK_KEYS, HOOK_OPTIONAL);
  identifier(item.id, `${key}.id`);
  oneOf(item.harness, `${key}.harness`, harnesses);
  matching(item.event, `${key}.event`, EVENT, "a harness event name");
  const matcher = item.matcher ?? "";
  if (typeof matcher !== "string" || !MATCHER.test(matcher)) {
    fail(`${key}.matcher`, "must be tool names joined by |, * or empty");
  }
  script(item.script, `${key}.script`);
}

function named(value, key, each, field, max) {
  list(value, key, each, { max });
  unique(
    value.map((item) => item[field]),
    key,
    field,
  );
}

function roleUse(value, key, role, { connectors, denied }) {
  if (!ROLE_NAME.test(role)) fail(key, "is not a role name");
  if (ROLE_HELPERS.includes(role)) fail(key, "is the name of a helper");
  const offered = ROLE_USE_KEYS.filter(
    (name) => role !== GRANTED_CORE_ROLE || name !== "helpers",
  );
  object(value, key, [], offered);
  if (Object.keys(value).length === 0) fail(key, "must not be empty");
  if (Object.hasOwn(value, "helpers")) {
    subset(value.helpers, `${key}.helpers`, ROLE_HELPERS);
  }
  if (!Object.hasOwn(value, "connectors")) return;
  keyed(value.connectors, `${key}.connectors`, (tools, at, name) => {
    if (!connectors.has(name)) {
      fail(at, "names no connector this plugin contributes");
    }
    toolNames(tools, at);
    const refused = tools.find((tool) => denied.get(name)?.includes(tool));
    if (refused !== undefined) {
      fail(at, `grants ${refused}, which the connector denies`);
    }
  });
}

const CONTRIBUTIONS = {
  roles: (value, key) => list(value, key, markdown),
  rules: (value, key) => list(value, key, markdown),
  pathRules: (value, key) => list(value, key, markdown),
  skills: (value, key) => list(value, key, skillFolder),
  connectors: (value, key, context) =>
    named(value, key, (item, at) => connector(item, at, context), "name", 16),
  hooks: (value, key, context) =>
    named(value, key, (item, at) => hook(item, at, context), "id", 32),
  repoWrites: (value, key) => list(value, key, repoPath),
  roleUses: (value, key, context) =>
    keyed(value, key, (item, at, role) => roleUse(item, at, role, context)),
  commands(value, key) {
    object(value, key, [], COMMAND_NAMES);
    for (const [name, file] of Object.entries(value)) {
      script(file, `${key}.${name}`);
    }
  },
};

function provider(value, key, jobs) {
  object(value, key, PROVIDER_KEYS);
  script(value.script, `${key}.script`);
  subset(value.jobs, `${key}.jobs`, jobs);
}

function requirementsOf(manifest, kind, field) {
  if (!Array.isArray(manifest.requires)) return new Set();
  return new Set(
    manifest.requires
      .filter((item) => item?.kind === kind)
      .map((item) => item[field]),
  );
}

function requirements(value, context) {
  list(value, "requires", () => {}, { max: 32 });
  const entries = value.map((item, index) => [item, `requires[${index}]`]);
  const isConfig = ([item]) => item?.kind === "config";
  const configsFirst = [
    ...entries.filter(isConfig),
    ...entries.filter((entry) => !isConfig(entry)),
  ];
  for (const [item, at] of configsFirst) requirement(item, at, context);
}

function connectorsOf(manifest) {
  const items = manifest.contributes?.connectors;
  return Array.isArray(items) ? items : [];
}

function check(manifest) {
  object(manifest, "", TOP_KEYS, TOP_OPTIONAL);
  oneOf(manifest.schema, "schema", [1]);
  identifier(manifest.name, "name");
  if (RESERVED_NAME.test(manifest.name)) fail("name", "is a reserved name");
  matching(manifest.version, "version", VERSION, "a version like 1.2.3");
  matching(manifest.minKit, "minKit", VERSION, "a version like 1.2.3");
  if (Object.hasOwn(manifest, "description")) {
    string(manifest.description, "description", 160);
  }
  if (Object.hasOwn(manifest, "license")) {
    matching(manifest.license, "license", LICENSE, "a licence identifier");
  }
  subset(manifest.harnesses, "harnesses", HARNESSES);
  if (Object.hasOwn(manifest, "systems")) {
    subset(manifest.systems, "systems", Object.values(SYSTEM_NAMES));
  }
  if (Object.hasOwn(manifest, "recommend")) {
    predicate(manifest.recommend, "recommend");
  }
  const context = {
    harnesses: manifest.harnesses,
    configs: new Map(),
    tools: requirementsOf(manifest, "tool", "name"),
    connectors: new Set(connectorsOf(manifest).map((item) => item?.name)),
    denied: new Map(
      connectorsOf(manifest).map((item) => [
        item?.name,
        Array.isArray(item?.deny) ? item.deny : [],
      ]),
    ),
  };
  if (Object.hasOwn(manifest, "requires")) {
    requirements(manifest.requires, context);
  }
  if (Object.hasOwn(manifest, "contributes")) {
    const contributes = manifest.contributes;
    object(contributes, "contributes", [], Object.keys(CONTRIBUTIONS));
    for (const [name, value] of Object.entries(contributes)) {
      CONTRIBUTIONS[name](value, `contributes.${name}`, context);
    }
  }
  if (Object.hasOwn(manifest, "provides")) {
    const provides = manifest.provides;
    object(provides, "provides", [], Object.keys(PROVIDER_JOBS));
    for (const [kind, value] of Object.entries(provides)) {
      provider(value, `provides.${kind}`, PROVIDER_JOBS[kind]);
    }
  }
  if (Object.hasOwn(manifest, "afterInstall")) afterInstall(manifest);
}

function afterInstall({ afterInstall: command, contributes }) {
  oneOf(command, "afterInstall", ["setup"]);
  if (contributes?.commands?.[command] === undefined) {
    fail("afterInstall", "needs that command in contributes.commands");
  }
}

const under = (prefix, keys) => keys.map((key) => `${prefix}.${key}`);

export function manifestKeys() {
  const requirementKeys = Object.entries(REQUIREMENTS).flatMap(([kind, spec]) =>
    under(`requires.${kind}`, [
      "kind",
      ...spec.required,
      ...optionalKeys(spec),
    ]),
  );
  const connectorKeys = Object.entries(TRANSPORTS).flatMap(([type, spec]) =>
    under(`contributes.connectors.${type}`, [
      ...CONNECTOR_KEYS,
      ...CONNECTOR_OPTIONAL,
      ...spec.required,
      ...(spec.optional ?? []),
    ]),
  );
  return [
    ...TOP_KEYS,
    ...TOP_OPTIONAL,
    ...requirementKeys,
    ...under("contributes", Object.keys(CONTRIBUTIONS)),
    ...connectorKeys,
    ...under("contributes.hooks", [...HOOK_KEYS, ...HOOK_OPTIONAL]),
    ...under("contributes.roleUses", ROLE_USE_KEYS),
    ...under("contributes.commands", COMMAND_NAMES),
    ...under("provides", Object.keys(PROVIDER_JOBS)),
    ...under("provides.kind", PROVIDER_KEYS),
    ...under("when", CONDITION_KEYS),
  ];
}

function refusal(key, reason) {
  return { ok: false, key, reason };
}

function readBounded(source) {
  if (Buffer.byteLength(source) > MANIFEST_LIMITS.bytes) {
    fail("manifest", `is larger than ${MANIFEST_LIMITS.bytes} bytes`);
  }
  let manifest;
  try {
    manifest = JSON.parse(String(source));
  } catch {
    fail("manifest", "is not valid JSON");
  }
  checkBounds(manifest, "", 1);
  return manifest;
}

function attempt(read) {
  try {
    return { ok: true, manifest: read() };
  } catch (error) {
    if (!(error instanceof ManifestError)) throw error;
    return refusal(error.key, error.message);
  }
}

export function parseManifest(source) {
  const result = attempt(() => {
    const manifest = readBounded(source);
    check(manifest);
    return manifest;
  });
  if (!result.ok) return result;
  return {
    ok: true,
    manifest: {
      requires: [],
      contributes: {},
      provides: {},
      ...result.manifest,
    },
  };
}

export function manifestHead(source) {
  const read = attempt(() => readBounded(source));
  if (!read.ok || !isPlainObject(read.manifest)) return null;
  const { schema, name, minKit } = read.manifest;
  const wellFormed =
    Number.isInteger(schema) &&
    schema > 0 &&
    typeof name === "string" &&
    NAME.test(name) &&
    !RESERVED_NAME.test(name) &&
    !isPrototypeName(name) &&
    typeof minKit === "string" &&
    VERSION.test(minKit);
  return wellFormed ? { name, minKit } : null;
}
