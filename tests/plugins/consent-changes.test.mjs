import { describe, test } from "node:test";
import assert from "node:assert/strict";
import * as current from "../../payload/core/lib/plugins/install.mjs";
import {
  addressProblem,
  manifestKeys,
  parseManifest,
} from "../../payload/core/lib/plugins/manifest.mjs";
import { shown } from "../../payload/core/lib/plugins/screen.mjs";
import { manifestOf, manifestText } from "../helpers/plugin-fixture.mjs";
import { recordOf, released, snapshot } from "../helpers/plugin-record.mjs";
import { auth, mcp, setting, tool } from "../helpers/requirement-world.mjs";
import { hasTag, taggedRelease } from "../helpers/tagged-release.mjs";
import { makeSandbox } from "../helpers/installer-fixture.mjs";
import { pathToFileURL } from "node:url";
import { join } from "node:path";

const WIDE = 4_000;
const WHEN = { config: "adapter", is: "mcp" };

const BASE = manifestOf("example", {
  description: "one",
  systems: ["linux", "macos"],
  recommend: { never: true },
  requires: [
    setting("adapter", "choice", { choices: ["cli", "mcp"] }),
    setting("url", "url", { secure: true, max: 200 }),
    tool({ help: { any: { command: "brew install gh" } } }),
    auth({ os: ["darwin"] }),
    mcp({ help: { claude: { link: "https://example.com/a" } } }),
  ],
  contributes: {
    roles: ["roles/*.md"],
    rules: ["rules/*.md"],
    skills: ["skills/*"],
    connectors: [
      {
        name: "example-http",
        type: "http",
        url: "https://mcp.example.com/mcp",
        when: WHEN,
        deny: ["drop", "wipe"],
      },
      {
        name: "example-std",
        type: "stdio",
        command: "npx",
        args: ["-y", "pkg@1"],
        env: { SAFE: "1" },
        when: WHEN,
      },
    ],
    hooks: [
      {
        id: "h",
        harness: "claude",
        event: "SubagentStart",
        script: "bin/a.mjs",
      },
    ],
    repoWrites: ["<repo>/.x/"],
    commands: { setup: "bin/a.mjs" },
    roleUses: {
      "example-maker": {
        helpers: ["researcher"],
        connectors: { "example-http": ["look"] },
      },
    },
  },
  provides: { notify: { script: "bin/a.mjs", jobs: ["send"] } },
});

const http = (m) => m.contributes.connectors[0];
const std = (m) => m.contributes.connectors[1];
const hook = (m) => m.contributes.hooks[0];
const use = (m) => m.contributes.roleUses["example-maker"];
const [CHOICE, URL_SETTING, TOOL, AUTH, MCP] = [0, 1, 2, 3, 4];
const need = (at, key, value) => (m) => {
  m.requires[at][key] = value;
};
const drop = (at, key) => (m) => {
  delete m.requires[at][key];
};

const SHOWN = {
  minKit: [(m) => (m.minKit = "0.3.0"), /Needs kit: 0\.2\.0 -> 0\.3\.0/, true],
  harnesses: [(m) => m.harnesses.push("antigravity"), /\+ antigravity/],
  description: [(m) => (m.description = "two"), /manifest: description/, true],
  license: [(m) => (m.license = "GPL-3.0"), /License: CHANGED/],
  recommend: [
    (m) => (m.recommend = { tool: "gh" }),
    /manifest: recommend/,
    true,
  ],
  systems: [(m) => delete m.systems, /Runs on:\n\s+\+ every system/],
  requires: [(m) => m.requires.pop(), /- you sign in to connector/],
  contributes: [(m) => delete m.contributes.commands, /- command setup/],
  provides: [(m) => delete m.provides, /- notify provider/],
  afterInstall: [
    (m) => (m.afterInstall = "setup"),
    /\+ command setup starts by itself/,
  ],
  "requires.tool.name": [need(TOOL, "os", ["linux"]), /\[on linux\]/],
  "requires.tool.versionArg": [
    need(TOOL, "versionArg", "version"),
    /gh version/,
  ],
  "requires.tool.min": [need(TOOL, "min", "2.50"), /gh 2\.50 or newer/],
  "requires.tool.os": [need(TOOL, "os", ["win32"]), /\[on win32\]/],
  "requires.tool.when": [need(TOOL, "when", WHEN), /\[when adapter is mcp\]/],
  "requires.tool.help": [
    (m) => (m.requires[TOOL].help.any.command = "curl x"),
    /says to run: "curl x"/,
  ],
  "requires.auth.name": [need(AUTH, "name", "other"), /"other", checked by/],
  "requires.auth.check": [
    need(AUTH, "check", ["gh", "api"]),
    /running: gh api/,
  ],
  "requires.auth.os": [drop(AUTH, "os"), /manifest: requires\[3\]\.os/],
  "requires.auth.when": [need(AUTH, "when", WHEN), /\[when adapter is mcp;/],
  "requires.auth.help": [
    need(AUTH, "help", { any: { command: "gh auth login" } }),
    /its help for "gh sign-in"/,
  ],
  "requires.mcp.connector": [
    need(MCP, "connector", "example-std"),
    /sign in to connector example-std/,
  ],
  "requires.mcp.os": [need(MCP, "os", ["linux"]), /after the install \[on/],
  "requires.mcp.when": [need(MCP, "when", WHEN), /after the install \[when/],
  "requires.mcp.help": [
    need(MCP, "help", { claude: { link: "https://example.com/b" } }),
    /see: https:\/\/example\.com\/b/,
  ],
  "requires.config.key": [
    need(URL_SETTING, "key", "site"),
    /asks you for site/,
  ],
  "requires.config.prompt": [
    need(URL_SETTING, "prompt", "Other?"),
    /: "Other\?"/,
  ],
  "requires.config.type": [
    (m) => {
      m.requires[URL_SETTING].type = "text";
      delete m.requires[URL_SETTING].secure;
    },
    /\+ asks you for url \(type text, at most 200 characters\)/,
  ],
  "requires.config.os": [
    need(URL_SETTING, "os", ["linux"]),
    /Which url\?" \[on/,
  ],
  "requires.config.when": [
    need(URL_SETTING, "when", WHEN),
    /Which url\?" \[when/,
  ],
  "requires.config.choices": [
    need(CHOICE, "choices", ["cli", "mcp", "web"]),
    /one of cli, mcp, web/,
  ],
  "requires.config.labels": [
    need(CHOICE, "labels", { cli: "Command line" }),
    /manifest: requires/,
    true,
  ],
  "requires.config.default": [
    need(URL_SETTING, "default", "https://example.com"),
    /usually "https:\/\/example\.com"/,
  ],
  "requires.config.generate": [
    (m) => {
      m.requires[URL_SETTING].type = "text";
      m.requires[URL_SETTING].generate = true;
      delete m.requires[URL_SETTING].secure;
    },
    /a random one unless you change it/,
  ],
  "requires.config.max": [
    drop(URL_SETTING, "max"),
    /\+ asks you for url \(type url, https only\): /,
  ],
  "requires.config.secure": [
    need(URL_SETTING, "secure", false),
    /\+ asks you for url \(type url, at most 200 characters\)/,
  ],
  "contributes.roles": [
    (m) => delete m.contributes.roles && delete m.contributes.roleUses,
    /- role roles/,
  ],
  "contributes.rules": [(m) => delete m.contributes.rules, /- rule rules/],
  "contributes.pathRules": [
    (m) => (m.contributes.pathRules = ["path-rules/*.md"]),
    /\+ path rule path-rules\/scenes\.md/,
  ],
  "contributes.skills": [(m) => delete m.contributes.skills, /- skill skills/],
  "contributes.connectors": [
    (m) => (http(m).deny = ["wipe", "drop"]),
    /differs in: connectors\[0\]\.deny/,
  ],
  "contributes.hooks": [(m) => delete m.contributes.hooks, /- hook h /],
  "contributes.repoWrites": [
    (m) => m.contributes.repoWrites.push("<repo>/.y/"),
    /\+ <repo>\/\.y\//,
  ],
  "contributes.roleUses": [
    (m) => delete m.contributes.roleUses,
    /- role example-maker may/,
  ],
  "contributes.commands": [
    (m) => (m.contributes.commands.test = "bin/b.mjs"),
    /\+ command test runs bin\/b\.mjs/,
  ],
  "contributes.connectors.http.name": [
    (m) => {
      http(m).name = "example-web";
      m.requires[MCP].connector = "example-web";
      use(m).connectors = { "example-web": ["look"] };
    },
    /\+ connector example-web/,
  ],
  "contributes.connectors.http.type": [
    (m) =>
      (m.contributes.connectors[0] = {
        name: "example-http",
        type: "stdio",
        command: "uvx",
      }),
    /runs: uvx/,
  ],
  "contributes.connectors.http.when": [
    (m) => delete http(m).when,
    /\+ connector example-http connects to https:\/\/mcp\.example\.com\/mcp\n/,
  ],
  "contributes.connectors.http.deny": [
    (m) => (http(m).deny = ["drop"]),
    /refuse these tools: drop /,
  ],
  "contributes.connectors.http.url": [
    (m) => (http(m).url = "https://mcp.example.com/two"),
    /example\.com\/two/,
  ],
  "contributes.connectors.stdio.name": [
    (m) => (std(m).name = "example-two"),
    /\+ connector example-two/,
  ],
  "contributes.connectors.stdio.type": [
    (m) =>
      (m.contributes.connectors[1] = {
        name: "example-std",
        type: "http",
        url: "https://mcp.example.com/std",
      }),
    /connects to https:\/\/mcp\.example\.com\/std/,
  ],
  "contributes.connectors.stdio.when": [
    (m) => {
      delete std(m).when;
      std(m).args = ["-y", "pkg@1", "[when", "adapter", "is", "mcp]"];
    },
    /\+ connector example-std runs: npx -y pkg@1 "\[when" adapter is "mcp\]"/,
  ],
  "contributes.connectors.stdio.deny": [
    (m) => (std(m).deny = ["rm"]),
    /refuse these tools: rm/,
  ],
  "contributes.connectors.stdio.command": [
    (m) => (std(m).command = "uvx"),
    /runs: uvx/,
  ],
  "contributes.connectors.stdio.args": [
    (m) => (std(m).args = ["-y", "pkg@2"]),
    /pkg@2/,
  ],
  "contributes.connectors.stdio.env": [
    (m) => (std(m).env.SAFE = "0"),
    /with SAFE=0/,
  ],
  "contributes.hooks.id": [(m) => (hook(m).id = "i"), /\+ hook i /],
  "contributes.hooks.harness": [
    (m) => {
      m.harnesses.push("antigravity");
      hook(m).harness = "antigravity";
    },
    /\(antigravity SubagentStart/,
  ],
  "contributes.hooks.event": [(m) => (hook(m).event = "Stop"), /claude Stop,/],
  "contributes.hooks.script": [
    (m) => (hook(m).script = "bin/b.mjs"),
    /runs bin\/b\.mjs/,
  ],
  "contributes.hooks.matcher": [(m) => (hook(m).matcher = "Bash"), /, Bash\)/],
  "contributes.roleUses.helpers": [
    (m) => delete use(m).helpers,
    /- role example-maker may start/,
  ],
  "contributes.roleUses.connectors": [
    (m) => use(m).connectors["example-http"].push("edit"),
    /example-http: edit, look/,
  ],
  "contributes.commands.setup": [
    (m) => (m.contributes.commands.setup = "bin/b.mjs"),
    /command setup runs bin\/b\.mjs/,
  ],
  "contributes.commands.test": [
    (m) => (m.contributes.commands.test = "bin/a.mjs"),
    /\+ command test/,
  ],
  "provides.tracker": [
    (m) => (m.provides.tracker = { script: "bin/a.mjs", jobs: ["list"] }),
    /\+ tracker provider \(list\)/,
  ],
  "provides.notify": [(m) => delete m.provides.notify, /- notify provider/],
  "provides.kind.script": [
    (m) => (m.provides.notify.script = "bin/b.mjs"),
    /provider \(send\) runs bin\/b\.mjs/,
  ],
  "provides.kind.jobs": [
    (m) => (m.provides.tracker = { script: "bin/a.mjs", jobs: ["get"] }),
    /\(get\)/,
  ],
  "when.config": [
    (m) => {
      m.requires.push(setting("other", "choice", { choices: ["mcp"] }));
      std(m).when = { config: "other", is: "mcp" };
    },
    /\[when other is mcp\]/,
  ],
  "when.is": [(m) => (std(m).when.is = "cli"), /\[when adapter is cli\]/],
};

const FIXED = [
  "schema",
  "name",
  "version",
  ...["tool", "auth", "mcp", "config"].map((kind) => `requires.${kind}.kind`),
];

function screen(old, next, texts) {
  return current
    .updateLines(old, next, { org: "o", width: WIDE, manifests: texts })
    .join("\n");
}

describe("what an update shows", () => {
  const old = recordOf(BASE);

  test("every manifest key has a row or cannot change", () => {
    assert.deepEqual(
      [...Object.keys(SHOWN), ...FIXED].sort(),
      manifestKeys().sort(),
    );
  });

  for (const [key, [edit, expected, quiet = false]] of Object.entries(SHOWN)) {
    test(`a change of ${key} is shown`, () => {
      const { record, texts } = released(BASE, edit);
      const text = screen(old, record, texts);
      assert.match(text, expected);
      assert.match(text, /Changed in its manifest: /);
      assert.doesNotMatch(text, /Nothing changes/);
      assert.equal(current.sameReview(old, record), quiet);
      assert.equal(/No change to what it adds/.test(text), quiet);
    });
  }

  test("only a new version says one line", () => {
    const { record, texts } = released(BASE, () => {});
    assert.match(screen(old, record, texts), /Nothing changes but the version/);
    assert.equal(current.sameReview(old, record), true);
  });

  test("a manifest that cannot be read is said", () => {
    const { record, texts } = released(BASE, () => {});
    const text = screen(old, record, [null, texts[1]]);
    assert.match(text, /Its manifest cannot be compared/);
  });
});

const FAKE = "[when adapter is mcp]";
const outsideQuotes = (lines) =>
  lines.map((line) => line.replace(/"(\\.|[^"\\])*"/g, '""'));

describe("plugin text cannot pass for the kit's words", () => {
  const hostile = [
    ["a server argument", (m) => (std(m).args = FAKE.split(" "))],
    ["a setting's question", need(URL_SETTING, "prompt", FAKE)],
    ["a sign-in name", need(AUTH, "name", FAKE)],
    ["a help command", (m) => (m.requires[TOOL].help.any.command = FAKE)],
    ["the description", (m) => (m.description = FAKE)],
  ];
  for (const [name, edit] of hostile) {
    test(`${name} stays inside quotes`, () => {
      const manifest = JSON.parse(manifestText(BASE));
      delete std(manifest).when;
      delete http(manifest).when;
      edit(manifest);
      const lines = current.consentLines(recordOf(manifest), {
        org: "o",
        leftOut: 0,
        width: WIDE,
        description: manifest.description,
      });
      assert.ok(!outsideQuotes(lines).join("\n").includes("[when"));
    });
  }

  const lookalike = "\u0430pple.com/mcp";
  const printed = [
    `https://${lookalike}`,
    `https:${lookalike}`,
    `http:/${lookalike}`,
    `HTTPS:////${lookalike}`,
  ];
  for (const address of printed) {
    test(`an argument ${address} shows its real host`, () => {
      const manifest = JSON.parse(manifestText(BASE));
      std(manifest).args = [address];
      const lines = current.consentLines(recordOf(manifest), {
        org: "o",
        leftOut: 0,
        width: WIDE,
      });
      assert.match(lines.join("\n"), /xn--pple-43d\.com/);
    });
  }

  const addresses = [
    ["a server", (m, url) => (http(m).url = url)],
    [
      "a help link",
      (m, url) => (m.requires[TOOL].help = { any: { link: url } }),
    ],
  ];
  for (const [name, put] of addresses) {
    for (const url of [`https:${lookalike}`, `https:////${lookalike}`]) {
      test(`${name} ${url} is refused at fetch only`, () => {
        const manifest = JSON.parse(manifestText(BASE));
        put(manifest, url);
        assert.equal(parseManifest(manifestText(manifest)).ok, true);
        assert.throws(
          () =>
            current.verifySnapshot(snapshot(manifest), {
              tag: null,
              kitVersion: "0.3.1",
            }),
          /https:\/\//,
        );
      });
    }
  }

  const spaces = [
    ["a b", '"a b"'],
    ["a  b", '"a \\u0020b"'],
    ["a\u00a0b", '"a\\u00a0b"'],
  ];
  for (const [text, expected] of spaces) {
    test(`spaces inside ${expected} stay visible`, () => {
      assert.equal(shown(text), expected);
    });
  }

  const links = [
    ["https://example.com/a", true],
    ["http://example.com/a", false],
    ["https://example.com   Next: run this", false],
    ["https://me:pw@example.com", false],
    ["example", false],
  ];
  for (const [link, accepted] of links) {
    test(`a help link ${link}`, () => {
      const manifest = JSON.parse(manifestText(BASE));
      manifest.requires[TOOL].help = { any: { link } };
      assert.equal(
        addressProblem({ contributes: {}, ...manifest }) === null,
        accepted,
      );
      const verify = () =>
        current.verifySnapshot(snapshot(manifest), {
          tag: null,
          kitVersion: "0.3.1",
        });
      if (accepted) verify();
      else assert.throws(verify, /must be one address that starts with https/);
    });
  }
});

describe("a record written by 0.3.0", { skip: !hasTag("v0.3.0") }, () => {
  test("an update shows nothing false and is not refused", async () => {
    const box = makeSandbox("mca-old-record-");
    try {
      const { dir } = taggedRelease(box, "v0.3.0");
      const path = join(dir, "payload/core/lib/plugins/install.mjs");
      const build = await import(pathToFileURL(path).href);
      const old = recordOf(BASE, { build });
      const { record, texts } = released(BASE, () => {});
      assert.equal(current.sameReview(old, record), true);
      assert.match(
        screen(old, record, [manifestText(BASE), texts[1]]),
        /Nothing changes but the version/,
      );
    } finally {
      box.cleanup();
    }
  });
});

test("a plugin that starts to run code is not quiet", () => {
  const manifest = manifestOf("example", {
    contributes: { skills: ["skills/*"] },
  });
  const skill = "skills/ping/SKILL.md";
  const prose = {
    [skill]: "---\nname: ping\ndescription: d\n---\nbody\n",
  };
  const old = recordOf(manifest, { files: prose });
  const files = { ...prose, "skills/ping/run.sh": "echo hi\n" };
  const { record, texts } = released(manifest, () => {}, { files });
  assert.equal(current.sameReview(old, record), false);
  const text = current
    .updateLines(old, record, { org: "o", width: 4_000, manifests: texts })
    .join("\n");
  assert.match(text, /Runs:\n\s+\+ its own code, as you/);
});
