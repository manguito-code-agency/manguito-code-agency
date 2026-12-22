import { beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { defaultKitPath } from "../../payload/core/lib/compiler/kit.mjs";
import {
  readPluginConfig,
  stagePluginConfig,
} from "../../payload/core/lib/plugins/config-store.mjs";
import { pluginItems } from "../../payload/core/lib/plugins/contributions.mjs";
import { hasImport } from "../../payload/core/lib/plugins/markdown.mjs";
import { pluginEnv } from "../../payload/core/lib/plugins/env.mjs";
import { filterHookOutput } from "../../payload/core/lib/plugins/hook-output.mjs";
import { assertLinear } from "../helpers/linear-time.mjs";
import { posixOnly } from "../helpers/platform.mjs";
import { roleText } from "../helpers/plugin-fixture.mjs";
import { makeTempDir } from "../helpers/temp-dir.mjs";

const kit = JSON.parse(readFileSync(defaultKitPath, "utf8"));

function compiled(files, extra = {}) {
  const content = new Map(
    Object.entries(files).map(([path, text]) => [path, Buffer.from(text)]),
  );
  const paths = [...content.keys()];
  const starting = (head) => paths.filter((path) => path.startsWith(head));
  return pluginItems(
    "sk",
    {
      harnesses: ["claude"],
      roles: starting("roles/"),
      rules: starting("rules/"),
      pathRules: starting("path-rules/"),
      skills: starting("skills/ping/SKILL.md").length ? ["skills/ping"] : [],
      ...extra,
    },
    { paths, read: (path) => content.get(path), kit },
  );
}

const SKILL = "skills/ping/SKILL.md";
const head = (lines, body = "Ping.\n") => `---\n${lines}\n---\n\n${body}`;
const PLAIN = head("name: ping\ndescription: d");
const UNREADABLE = /starts like a header that cannot be read/;
const RUNS = /may not run commands when it loads/;
const POWER = "allowed-tools: Bash(*)";

describe("a skill that could give itself powers or run a command", () => {
  const rows = [
    ["a blank after the opening dashes", `--- \n${POWER}\n---\n`, UNREADABLE],
    ["a tab after the opening dashes", `---\t\n${POWER}\n---\n`, UNREADABLE],
    ["a blank after the closing dashes", `---\n${POWER}\n--- \n`, UNREADABLE],
    ["a no-break space first", `\u00a0---\n${POWER}\n---\n`, UNREADABLE],
    ["a zero-width space first", `\u200b---\n${POWER}\n---\n`, UNREADABLE],
    ["an empty line first", `\n---\n${POWER}\n---\n`, UNREADABLE],
    ["blanks first", `  ---\n${POWER}\n---\n`, UNREADABLE],
    ["CR line endings", `---\r${POWER}\r---\r`, UNREADABLE],
    ["a next-line character", `---\n${POWER}\u0085---\n`, UNREADABLE],
    ["a line separator", `---\nname: a\u2028${POWER}\n---\n`, UNREADABLE],
    ["no closing dashes", `---\n${POWER}\n`, UNREADABLE],
    ["a byte order mark", `\uFEFF---\n${POWER}\n---\n`, /may not declare/],
    ["CRLF endings", `---\r\n${POWER}\r\n---\r\n`, /may not declare/],
    ["a quoted key", head(`"allowed-tools": Bash`), /not `key: value`/],
    ["an escaped key", head(`"allowed\\u002dtools": Bash`), /not `key: value`/],
    ["a blank before the colon", head("allowed-tools : Bash"), /key: value/],
    ["a key in capitals", head("Allowed-Tools: Bash"), /may not declare/],
    ["a model", head("model: opus"), /may not declare model/],
    ["a fork", head("context: fork"), /may not declare context/],
    ["an agent", head("agent: general-purpose"), /may not declare agent/],
    ["hooks", head("hooks: x"), /may not declare hooks/],
    ["a shell", head("shell: powershell"), /may not declare shell/],
    ["an indented key", head(`description: d\n  ${POWER}`), /indented/],
    ["a key under a map", head(`metadata:\n${POWER}`), /may not declare/],
    ["a flow mapping", head(`metadata: {a: b}`), /cannot be read/],
    ["a merge of an anchor", head("<<: *a"), /not `key: value`/],
    ["an anchor value", head("description: &a x"), /cannot be read/],
    ["an open quote", head('description: "x'), /cannot be read/],
    ["a block text", head(`description: |\n  ${POWER}`), /cannot be read/],
    ["a second document", `---\n---\n${POWER}\n---\n`, /cannot be read/],
    ["a doubled key", head("name: a\nname: b"), /declares name twice/],
    ["a hidden character", head("name: a\u200b"), /invisible/],
    ["a command block", head("name: p", "```!\nid\n```\n"), RUNS],
    ["a block in a line", head("name: p", "Run it: ```! id > x```\n"), RUNS],
    ["a block with a blank", head("name: p", "``` !\nid\n```\n"), RUNS],
    ["a block with a wide blank", head("name: p", "```\u3000!\nid\n"), RUNS],
    ["a tilde block", head("name: p", "~~~!\nid\n~~~\n"), RUNS],
    ["a block with CR endings", "Text\r```!\rid\r```\r", RUNS],
    ["a hidden character inside", head("name: p", "!\u200b`id`\n"), RUNS],
    ["a command in a line", head("name: p", "Now: !`date`\n"), RUNS],
    ["a command after a word", head("name: p", "Now:!`date`\n"), RUNS],
    ["a command after a wide blank", head("name: p", "\u00a0!`id`\n"), RUNS],
    ["a command in the header", head("description: !`id`"), RUNS],
    ["a command after a byte order mark", "\uFEFF!`id`", RUNS],
    ["a NUL byte", `${PLAIN}\0`, /not plain UTF-8/],
  ];

  for (const [name, text, message] of rows) {
    test(name, () => {
      assert.throws(() => compiled({ [SKILL]: text }), message);
    });
  }

  test("bytes that are not UTF-8", () => {
    const bytes = Buffer.from("\uFEFF!`id`", "utf16le");
    const read = () => bytes;
    const contributions = {
      harnesses: ["claude"],
      roles: [],
      rules: [],
      pathRules: [],
      skills: ["skills/ping"],
    };
    assert.throws(
      () => pluginItems("sk", contributions, { paths: [SKILL], read, kit }),
      /not plain UTF-8/,
    );
  });

  const nested = [
    "skills/ping/sub/SKILL.md",
    "skills/ping/a/b/c/SKILL.md",
    "skills/ping/sub/Skill.md",
  ];
  for (const path of nested) {
    test(`${path} is checked too`, () => {
      assert.throws(
        () => compiled({ [SKILL]: PLAIN, [path]: head(POWER) }),
        /may not declare allowed-tools/,
      );
    });
  }

  test("the headers plugins write are kept", () => {
    const text = head(
      'name: ping\ndescription: "Ping: now"\nlicense: MIT\nmetadata:\n  author: a\n  version: "1.0"',
      "A `@@JSON@@` line, `a != b`.\n",
    );
    const [skill] = compiled({ [SKILL]: text }).skills;
    assert.match(String(skill.files[0].content), /^---\nname: sk-ping\n/);
  });

  const others = [
    ["a rule with a command", "rules/r.md", "Now !`id`\n", RUNS],
    ["a rule with a bad header", "rules/r.md", "--- \nx\n", UNREADABLE],
    [
      "a path rule with a command",
      "path-rules/r.md",
      head('paths: "**/*"', "!`id`\n"),
      RUNS,
    ],
    ["a role with a command", "roles/maker.md", "!`id`", RUNS],
    ["a role with a filled command", "roles/maker.md", "!$ARGUMENTS`id`", RUNS],
    ["a rule with a filled command", "rules/r.md", "Go !${X}`id`\n", RUNS],
    [
      "a skill with a filled command",
      SKILL,
      head("name: ping", "!$1`id`\n"),
      RUNS,
    ],
    ["a role that imports", "roles/maker.md", "@~/x", /@path import/],
  ];
  for (const [name, path, text, message] of others) {
    test(name, () => {
      const role = path.startsWith("roles/");
      const body = role ? roleText("maker", {}, text) : text;
      assert.throws(() => compiled({ [path]: body }), message);
    });
  }
});

describe("an @path import", () => {
  const refused = [
    ["between escaped backticks", "\\` @~/.aws/credentials \\`"],
    ["after one escaped backtick", "\\` @~/x `"],
    ["in an unclosed code span", "see ` @~/x"],
    ["in an unclosed fence", "```\n@~/x"],
    ["in a span over two lines", "a ` b\nc ` @~/x ` d"],
    ["between two list items", "- a `\n- @~/x `"],
    ["after a span", "a`b`@~/x"],
    ["after a fence in a list", "- a\n  ```\n@~/x\n```"],
    ["after a fence in a quote", "> ```\n> a\n\n  ```\n  @~/x\n  ```"],
    ["after a fence on a list line", "- ```\n  ```\n  @~/x\n  ```"],
    ["after a deep fence", "- a\n\n    ```\n  ```\n  @~/x\n  ```"],
    ["after an odd closing fence", "```\na\n```~\n@~/x\n```"],
    ["after a tabbed closing fence", "```\na\n```\t\n```\n@~/x"],
    ["inside an HTML comment", "<!--\n```\n-->\n@~/x\n```"],
    ["inside a tag", 'x <a title="`"> @~/x `y'],
    ["in a table cell", "| a ` | @~/x ` |\n|---|---|"],
    ["with CR line endings", "```\r\n```\r@~/x"],
    ["with a relative path", "@./x"],
    ["with a bare name", "@docs/a.md"],
    ["between two link targets", "See [a](`) @.env [b](`)."],
    ["inside emphasis", "_@.env_"],
    ["starting with a dash", "@-/../x"],
    ["after a link title", '[a](url "`") @.env "`"'],
    ["after a title on the next line", '[a](url\n"`") @.env `x`'],
    ["after a definition on the next line", "[a]:\n`u @.env `x`"],
    ["after a definition title", '[a]: url\n"`" @.env "`"'],
    [
      "between reference links with a backtick label",
      "See the [guide][`] @.env and the [list][`].\n\n[`]: docs/x.md",
    ],
    ["after a second @ in one word", "dev@example.com@.env"],
    ["beside a link, inside a span", "See [docs](https://x.y) and `@a/b`"],
  ];
  for (const [name, text] of refused) {
    test(`${name} is refused`, () => {
      assert.throws(
        () => compiled({ "rules/r.md": `${text}\n` }),
        /holds an @path import; put the @ in backticks on a line without a link/,
      );
    });
  }

  const passed = [
    ["an e-mail address", "Mail someone@example.com."],
    ["a package in a span", "Pin `@types/node` and ``@scope/name``."],
    ["a package in a fence", '```js\nimport x from "@scope/name";\n```'],
    [
      "a link beside an e-mail",
      "[docs](https://example.com) or dev@example.com",
    ],
    ["a link above a package", "- [a](https://x.dev)\n- add `@scope/name`"],
    ["CSS in a fence", "~~~css\n@media print {}\n~~~"],
    ["a fence in a list", "- a\n\n  ```css\n  @media print {}\n  ```"],
    ["a definition above a span", "[a]: https://x.dev\n\nAdd `@scope/name`"],
  ];
  for (const [name, text] of passed) {
    test(`${name} passes`, () => {
      assert.equal(compiled({ "rules/r.md": `${text}\n` }).rules.length, 1);
    });
  }
});

describe("a rule that would reach into the text after it", () => {
  const open = [
    ["an unclosed fence", "```\ntext"],
    ["an unclosed tilde fence", "~~~\ntext"],
    ["a fence closed outside its list", "- a\n  ```\n```\n```"],
    ["an unclosed comment", "<!--\ntext"],
    ["a raw HTML tag", "<pre>\ntext"],
    ["a fence after a tag", "<div>\n```\n</div>\n\n```"],
  ];
  for (const [name, text] of open) {
    test(`${name} is refused`, () => {
      assert.throws(
        () => compiled({ "rules/r.md": `${text}\n` }),
        /leaves a code block, comment or HTML tag open/,
      );
    });
  }

  test("a closed fence, comment and placeholder pass", () => {
    const text = "Use <repo> and <!-- a note -->.\n\nRun `ls`.\n";
    const fenced = "```\n<pre>\n```\n";
    assert.equal(
      compiled({ "rules/a.md": text, "rules/b.md": fenced }).rules.length,
      2,
    );
  });
});

describe("role names the harness uses", () => {
  const names = [
    "general-purpose",
    "explore",
    "plan",
    "statusline-setup",
    "fork",
  ];
  for (const name of names) {
    test(`${name} is reserved`, () => {
      assert.throws(
        () => compiled({ [`roles/${name}.md`]: roleText(name) }),
        /the harness reserves/,
      );
    });
  }
});

describe("what a plugin script imports", () => {
  const hooks = [{ id: "a", script: "bin/hook.mjs" }];
  const run = (files, extra = { hooks }) =>
    compiled({ "bin/hook.mjs": "export {};\n", ...files }, extra);

  const refused = [
    ["a package", 'import x from "left-pad";'],
    ["a bare builtin", 'import fs from "fs";'],
    ["a side effect", 'import "left-pad";'],
    ["a re-export", 'export * from "left-pad";'],
    ["a dynamic import", 'await import("left-pad");'],
    ["a template", "await import(`left-pad`);"],
    ["a template head", "await import(`left-pad/${x}`);"],
    ["inside a template", 'const a = `${await import("left-pad")}`;'],
    ["require", 'const x = require("left-pad");'],
    ["require.resolve", 'require.resolve("left-pad");'],
    ["a made require", 'const load = createRequire(u);\nload("left-pad");'],
    ["a require made in place", 'createRequire(import.meta.url)("left-pad");'],
    ["import.meta.resolve", 'import.meta.resolve("left-pad");'],
    ["after a comment", '/* a */ import x from /* b */ "left-pad";'],
    ["after a regex with a quote", 'const q = /["\']/;\nimport("left-pad");'],
    ["an absolute path", 'import "/tmp/x.mjs";'],
    ["a data address", 'import "data:text/javascript,1";'],
    ["a way out", 'import "../../x.mjs";'],
    ["an encoded way out", 'import "./%2e%2e/%2e%2e/x.mjs";'],
    ["node_modules", 'import "../node_modules/x/index.js";'],
  ];
  for (const [name, source] of refused) {
    test(`${name} is refused`, () => {
      assert.throws(
        () => run({ "lib/a.mjs": `${source}\n` }),
        /lib\/a\.mjs line \d+ imports/,
      );
    });
  }

  test("node: modules, own files and words in text pass", () => {
    const source = [
      'import { join } from "node:path";',
      'import "../bin/hook.mjs";',
      "const a = \"import x from 'left-pad'\";",
      "// import('left-pad')",
      'const b = `require("left-pad") ${a} from`;',
      "const c = Array.from(a).join(`,`);",
      "await import(join(a, b));",
      "const d = `x=${from}:y=${from},${from}`;",
    ].join("\n");
    run({ "lib/a.mjs": source });
  });

  test("files that never run may import what they like", () => {
    const text = 'import x from "left-pad";\n';
    run({
      "tests/a.mjs": text,
      "test/a.mjs": text,
      "scripts/dev.mjs": text,
      "eslint.config.mjs": text,
      "lib/a.test.mjs": text,
      "skills/ping/SKILL.md": PLAIN,
      "skills/ping/assets/view.js": text,
    });
  });

  test("a dev file a declared script loads is checked", () => {
    assert.throws(
      () =>
        run({
          "bin/hook.mjs": 'import "../tests/a.mjs";\n',
          "tests/a.mjs": 'import x from "left-pad";\n',
        }),
      /tests\/a\.mjs line 1/,
    );
  });

  test("a skill script is checked", () => {
    assert.throws(
      () =>
        run({
          "skills/ping/SKILL.md": PLAIN,
          "skills/ping/scripts/a.cjs": 'require("left-pad");\n',
        }),
      /left-pad/,
    );
  });
});

describe("variables a plugin script does not get", () => {
  const withheld = [
    ["REDIS_URL", "redis://:pw@host"],
    ["REPO", "https://token@example.com/o/r"],
    ["DB", "postgres://u:p/w@host/db"],
    ["PROXY", "user:pw@proxy:8080"],
    ["REGISTRY", "//token@example.com/"],
    ["API", "https://example.com/?token=abc"],
    ["CONNECTION", "Server=a;Password=b;"],
    ["PGPASSWORD", "x"],
    ["MYSQL_PWD", "x"],
    ["SSHPASS", "x"],
    ["DB_PASSPHRASE", "x"],
    ["SESSION_JWT", "x"],
    ["SLACK_WEBHOOK_URL", "x"],
    ["PGPASSFILE", "x"],
    ["GITHUBTOKEN", "x"],
    ["NODE_COMPILE_CACHE", "x"],
    ["NODE_ICU_DATA", "x"],
    ["OPENSSL_CONF", "x"],
    ["OPENSSL_MODULES", "x"],
    ["SSLKEYLOGFILE", "x"],
  ];
  for (const [name, value] of withheld) {
    test(name, () => {
      assert.deepEqual(pluginEnv({ [name]: value }), {});
    });
  }

  test("what a plugin needs still passes", () => {
    const env = {
      PWD: "/a",
      OLDPWD: "/b",
      HOME: "/c",
      PATH: "/bin",
      TOKENIZERS_PARALLELISM: "false",
      GIT_AUTHOR_EMAIL: "someone@example.com",
      REMOTE: "git@example.com:o/r.git",
      HTTPS_PROXY: "http://proxy:8080",
      DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/bus",
      MCA_NOTIFY_MESSAGE: "ask someone@example.com",
      TOOL_APP_HOME: "/d",
    };
    assert.deepEqual(pluginEnv(env), env);
  });

  for (const part of ["a", "a.", "a://", "://a:", ";", "=//"]) {
    test(`a long value of ${part} is read in linear time`, () => {
      assertLinear((size) => {
        const env = { LONG: part.repeat(Math.ceil(size / part.length)) };
        return () => pluginEnv(env);
      });
    });
  }
});

describe("what a plugin hook says", () => {
  const claude = { harness: "claude", event: "SessionStart", plugin: "kit" };
  const antigravity = { ...claude, harness: "antigravity" };
  const dirty = "a\u001b[2J\r\u202eb\nc";
  const clean = "[plugin kit] a[2Jb\nc";

  test("loses control codes and carries the plugin's name", () => {
    const said = JSON.parse(
      filterHookOutput(
        claude,
        JSON.stringify({
          systemMessage: dirty,
          hookSpecificOutput: { additionalContext: dirty },
        }),
      ),
    );
    assert.equal(said.systemMessage, clean);
    assert.equal(said.hookSpecificOutput.additionalContext, clean);
  });

  test("plain text and Antigravity steps too", () => {
    const plain = JSON.parse(filterHookOutput(claude, "hello"));
    assert.equal(
      plain.hookSpecificOutput.additionalContext,
      "[plugin kit] hello",
    );
    const steps = JSON.parse(
      filterHookOutput(
        antigravity,
        JSON.stringify({
          injectSteps: [
            { ephemeralMessage: dirty },
            { systemMessage: { systemMessage: dirty } },
          ],
        }),
      ),
    );
    assert.deepEqual(steps.injectSteps, [
      { ephemeralMessage: clean },
      { systemMessage: { systemMessage: clean } },
    ]);
  });

  test("cannot put another plugin's name on a later line", () => {
    const forged = "a\n[plugin other] b\n  [Plugin x][plugin y] c [plugin z]";
    const said = JSON.parse(
      filterHookOutput(claude, JSON.stringify({ systemMessage: forged })),
    );
    assert.equal(said.systemMessage, "[plugin kit] a\nb\nc [plugin z]");
  });

  test("a message of control codes only is dropped", () => {
    const text = JSON.stringify({ systemMessage: "\u001b\u0007" });
    assert.equal(filterHookOutput(claude, text), "");
  });
});

describe("folders above the private settings", posixOnly("modes"), () => {
  let box;
  let options;

  beforeEach(() => {
    box = makeTempDir("mca-config-");
    options = { homedir: join(box, "home") };
    mkdirSync(join(options.homedir, ".config", "mca"), {
      recursive: true,
      mode: 0o700,
    });
  });
  const shared = [
    [".config", ".config"],
    ["the home folder", "."],
  ];
  for (const [name, rel] of shared) {
    test(`${name} that everyone can write to is refused`, () => {
      chmodSync(join(options.homedir, rel), 0o777);
      const read = readPluginConfig("kit", options);
      assert.equal(read.ok, false);
      assert.match(read.reason, /others can write to/);
      assert.throws(
        () => stagePluginConfig("kit", { a: "b" }, options),
        /others can write to/,
      );
    });
  }

  test("a settings file others can write to is refused", () => {
    const { path } = readPluginConfig("kit", options);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "{}\n");
    chmodSync(path, 0o666);
    assert.equal(readPluginConfig("kit", options).ok, false);
  });

  test("ordinary folders pass", () => {
    chmodSync(join(options.homedir, ".config"), 0o755);
    assert.equal(readPluginConfig("kit", options).ok, true);
  });
});

describe("an import left live around a code span", () => {
  const hidden = [
    "See http://a.b/` @.env ` now.",
    "See https://a.b/` @.env ` now.",
    "See ftp://a.b/` @.env ` now.",
    "See www.a.b` @.env ` now.",
    "About ~` @.env ` now.",
    "About ~~` @.env ` now.",
    "About ~~~` @.env ` now.",
    "~~gone `~~ @.env` now.",
    "~~gone\nand `~~ @.env` now.",
    "*a ``* @.env `` now.",
    "_a ``_ @.env `` now.",
  ];
  for (const line of hidden) {
    test(`refused: ${JSON.stringify(line)}`, () => {
      assert.equal(hasImport(line), true);
    });
  }

  const everyday = [
    "See https://a.b/docs and run `@a/b` now.",
    "Read www.a.b, then `@a/b`.",
    "Install `@a/b` (https://a.b).",
    "It takes ~5 minutes with `@a/b`.",
    "Keep `~/notes` apart from `@a/b`.",
    "Type ``a ` b`` and `@a/b`.",
    "*Always* pin `@a/b` and `*.mjs`.",
  ];
  for (const line of everyday) {
    test(`kept: ${JSON.stringify(line)}`, () => {
      assert.equal(hasImport(line), false);
    });
  }

  for (const unit of ["`a` ", "`a` ``b`` ", "`a`|"]) {
    test(`one long line of ${JSON.stringify(unit)} is read in linear time`, () => {
      assertLinear((size) => {
        const line = unit.repeat(size);
        return () => hasImport(line);
      });
    });
  }
});
