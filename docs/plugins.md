# Plugin contracts

A plugin is a separate git repository that adds roles, rules, skills, connectors, hooks or a provider to a workspace. This page holds the three contracts between the kit and a plugin: the manifest, discovery and the tracker staging area. `mca plugin` installs, lists, updates and removes them (section 3). It checks the plugin's requirements, stores and records the files, compiles its roles, rules, path rules, skills and connectors (see [Activation](#activation)), and wires its hooks and commands (see [Hooks and commands](#hooks-and-commands)). Providers are called through `mca.mjs provide` (see [`provides`](#provides)). `mca init`, `mca update` and `mca plugins` show a checkbox list of plugins (see [The list](#the-list)).

A plugin never edits a core command or skill, ships no `node_modules`, and declares no dependencies.

## 1. Manifest

The file is `mca-plugin.json` in the plugin root. `payload/core/lib/plugins/manifest.mjs` validates it. A manifest comes from another repository, so validation only reads it: nothing in it is run, fetched or resolved.

```json
{
  "schema": 1,
  "name": "example",
  "version": "0.1.0",
  "description": "What the plugin does, in one line",
  "license": "MIT",
  "minKit": "0.3.1",
  "harnesses": ["claude", "antigravity"],
  "recommend": {
    "any": [{ "gitRemoteHost": "github.com" }, { "tool": "gh" }]
  },
  "requires": [
    {
      "kind": "config",
      "key": "adapter",
      "type": "choice",
      "choices": ["cli", "mcp"],
      "prompt": "Which adapter?"
    },
    {
      "kind": "tool",
      "name": "gh",
      "versionArg": "--version",
      "min": "2.40.0",
      "when": { "config": "adapter", "is": "cli" },
      "help": {
        "darwin": {
          "link": "https://cli.github.com",
          "command": "brew install gh"
        },
        "any": { "link": "https://cli.github.com" }
      }
    },
    {
      "kind": "auth",
      "name": "gh sign-in",
      "check": ["gh", "auth", "status"],
      "when": { "config": "adapter", "is": "cli" },
      "help": { "any": { "command": "gh auth login" } }
    },
    {
      "kind": "mcp",
      "connector": "example-http",
      "when": { "config": "adapter", "is": "mcp" },
      "help": { "claude": { "command": "/mcp" } }
    }
  ],
  "contributes": {
    "roles": ["roles/*.md"],
    "rules": ["rules/*.md"],
    "pathRules": ["path-rules/*.md"],
    "skills": ["skills/*"],
    "connectors": [
      {
        "name": "example-stdio",
        "type": "stdio",
        "command": "npx",
        "args": ["-y", "pkg@1.2.3"],
        "env": { "EXAMPLE_SAFE_MODE": "1" },
        "when": { "config": "adapter", "is": "cli" }
      },
      {
        "name": "example-http",
        "type": "http",
        "url": "https://mcp.example.com/mcp",
        "when": { "config": "adapter", "is": "mcp" }
      }
    ],
    "hooks": [
      {
        "id": "progress",
        "harness": "claude",
        "event": "SubagentStart",
        "matcher": "",
        "script": "bin/hook.mjs"
      }
    ],
    "roleUses": {
      "example-maker": {
        "helpers": ["researcher"],
        "connectors": {
          "example-stdio": ["get_item", "list_items"],
          "example-http": ["get_item"]
        }
      }
    },
    "repoWrites": ["<repo>/.example/", "<repo>/.git/info/exclude"],
    "commands": { "setup": "bin/setup.mjs", "test": "bin/test.mjs" }
  },
  "provides": {
    "tracker": { "script": "bin/provide.mjs", "jobs": ["list", "get"] }
  }
}
```

### Keys

Unknown keys are refused at every level.

| Key            | Required | Value                                                                                                 |
| -------------- | -------- | ----------------------------------------------------------------------------------------------------- |
| `schema`       | yes      | `1`                                                                                                   |
| `name`         | yes      | Lowercase letters, digits and `-`, at most 40. Not `mca`, `mca-*` or a Windows device name.           |
| `version`      | yes      | `x.y.z`, equal to the release tag without its `v`.                                                    |
| `minKit`       | yes      | `x.y.z`, the oldest kit release that can install the plugin.                                          |
| `harnesses`    | yes      | `claude`, `antigravity`, or both.                                                                     |
| `description`  | no       | One line of at most 160 characters, shown before install.                                             |
| `license`      | no       | A licence identifier. The consent screen marks a missing or unusual one.                              |
| `recommend`    | no       | One predicate. Without it the plugin is never pre-ticked.                                             |
| `systems`      | no       | Any of `macos`, `linux`, `windows`. Absent means all of them. See [The list](#the-list).              |
| `requires`     | no       | Up to 32 requirements.                                                                                |
| `contributes`  | no       | `roles`, `rules`, `pathRules`, `skills`, `connectors`, `hooks`, `repoWrites`, `commands`, `roleUses`. |
| `provides`     | no       | `tracker`, `notify`.                                                                                  |
| `afterInstall` | no       | `setup`, from kit 0.3.8. See [After the install](#after-the-install).                                 |

### `recommend`

A predicate is an object with exactly one key. The kit evaluates it locally before consent, with no process and no network request.

| Predicate       | True when                                                         |
| --------------- | ----------------------------------------------------------------- |
| `gitRemoteHost` | A child repository has a remote on this host.                     |
| `connector`     | The harness configuration has a connector with this name.         |
| `stack`         | This stack tag is detected.                                       |
| `tool`          | The program is on an absolute `PATH` entry outside the workspace. |
| `path`          | This `~/` path exists.                                            |
| `never`         | Never. The value is `true`.                                       |
| `any`, `all`    | At least one, or every, predicate in the list (1 to 16) is true.  |

### `requires`

| `kind`   | Keys                        | Meaning                                                                                                                                                                                                                                |
| -------- | --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tool`   | `name`, `versionArg`, `min` | The kit runs `<name> <versionArg>` and compares the first `x.y[.z]` with `min`. `versionArg`: `--version`, `-version`, `version`, `-v`.                                                                                                |
| `auth`   | `name`, `check`             | `check` is an argument list whose first entry is the `name` of a `tool` requirement. Exit 0 means signed in.                                                                                                                           |
| `mcp`    | `connector`                 | `connector` is one the plugin contributes. The sign-in lives in the harness and happens after the install; the kit cannot check it.                                                                                                    |
| `config` | `key`, `prompt`, `type`     | `type`: `choice` (with `choices`), `slug`, `url`, `email`, `text`. `max` optionally limits the length; `secure: true` on a `url` asks for https. Optional `labels`, `default` and `generate`, see below. The value is stored per user. |

`secure` is allowed on `url` only and is off by default. With it an `http` address is accepted only for `localhost`, a private IPv4 address (`127.*`, `10.*`, `172.16.*` to `172.31.*`, `192.168.*`) or an IPv6 loopback or unique local address (`[::1]`, `[fc00::/7]`). A host name is not looked up, so any other name needs https. The value is checked when it is given: as a flag, as an answer or from the stored file.

A `config` requirement may also carry these, from kit 0.3.8. An earlier kit refuses them as unknown keys, so set `minKit` to `0.3.8` or newer.

| Key        | Value                                                                                                                                                                                                                                                                     |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `labels`   | `choice` only: `{ "<choice>": "<one line, at most 80 characters>" }`, shown beside each choice in the picker.                                                                                                                                                             |
| `default`  | The usual value; it must be valid for the setting. A `choice` picker lists it first and marks it. A setting of another type is not asked: it is shown with the others like it and one picker offers to use or change them.                                                |
| `generate` | `true`, on `slug` or `text` without a `default`, with no `max` below 32: a random value, `mca-` and 20 characters from `abcdefghjkmnpqrstuvwxyz23456789` (no `i`, `l`, `o`, `0` or `1`, so it is easy to type on a phone). It is shown and can be changed like a default. |

Without a person nothing is filled in: a `default` or a random value is used only after you have seen it.

Every kind also takes `os` (a list of `darwin`, `linux`, `win32`) and `when: { "config": "<key>", "is": "<value>" }`. A `config` requirement may only depend on a `config` listed before it.

When each kind is checked, and what that runs, is in [Requirements](#requirements).

`tool`, `auth` and `mcp` take `help`, which the kit prints and never runs: `link` (one address starting with `https://`, without spaces or a sign-in) and `command` text per system (`darwin`, `linux`, `win32`, `any`), or per harness (`claude`, `antigravity`) for `mcp`.

A tool with an installable command line is declared as `tool` plus `auth`, so one sign-in serves every harness. Use `mcp` only for a tool without one, or for an explicit fallback mode. Each harness then needs its own sign-in.

### `contributes`

| Key                           | Value                                                                                                                                                                          |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `roles`, `rules`, `pathRules` | `.md` paths; the file name may be `*.md`. `rules` are always loaded and count against the budget, `pathRules` load by path or on demand.                                       |
| `skills`                      | Skill folders; the last part may be `*`. A skill installs as `<plugin>-<skill>`.                                                                                               |
| `connectors`                  | Up to 16, each with a unique `name`, `type` and optional `when` and `deny`. `stdio`: `command`, `args` and `env`. `http`: a `url` starting with `https://`, without a sign-in. |
| `hooks`                       | Up to 32: `id`, `harness` (one of `harnesses`), `event`, `script`, optional `matcher` (tool names joined by `\|`, `*` or empty).                                               |
| `repoWrites`                  | Every `<repo>/` path the plugin writes inside child repositories. The consent screen shows them; without this key a plugin may not write there.                                |
| `commands`                    | `setup` and `test` scripts.                                                                                                                                                    |
| `roleUses`                    | What one of the plugin's own roles may use, keyed by role name. See below.                                                                                                     |

Roles and skills may not reuse a core name, and a role may not take the name of a built-in agent of a harness (`claude`, `claude-code-guide`, `explore`, `fork`, `general-purpose`, `output-style-setup`, `plan`, `statusline-setup`). A skill installs as `<plugin>-<skill>`; its header is limited as described under [Text a harness reads](#text-a-harness-reads). A rule may not hold a managed-block marker. A connector with `when` may only read a `choice` setting.

A plugin role is a Markdown file with frontmatter `name` (equal to the file name), `description`, `tier`, `effort`, `tools`, and optionally `access` and `alwaysOn`. Every other key is refused, `model`, `skills`, `helperOf`, `connectors` and `hooks` among them. `tools` may list `read`, `search`, `write`, `edit`, `shell` and `web`: neither `agents` nor any `mcp__*` name. Tools of a connector come from `roleUses` only.

### `deny` on a connector

`deny` lists 1 to 32 exact tool names the harness must refuse for this server. There is no wildcard. On Claude Code each becomes `mcp__<connector>__<tool>` in `permissions.deny` of `.claude/settings.json`: the kit owns that entry, puts it back if it is taken out while the plugin is installed, removes it with the plugin and never touches your own entries. On Antigravity the list is written as `disabledTools` of that server in `.agents/mcp_config.json`, which its documentation calls a denylist of tool names withheld from the agent. That entry is the kit's as a whole: it is put back and removed with the plugin, a change you make inside it is overwritten, and your own servers are never touched. The consent screen lists the tools, and `roleUses` cannot grant one of them. Use it for a server that ships tools the plugin does not want, such as tools that edit code.

### `env` on a `stdio` connector

`env` sets literal environment values for the server, 1 to 8 of them. Nothing is expanded and nothing comes from the user's configuration. A manifest is public, so a secret never belongs in it. A name matches `^[A-Z][A-Z0-9_]{0,63}$` and a value `^[A-Za-z0-9._-]{1,32}$`, so an address, a path or a list cannot be written. These names are refused:

| Refused                             | Names                                                                                                                                                                                                                                                                                                                                                                 |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| exactly                             | `PATH`, `PATHEXT`, `HOME`, `USERPROFILE`, `APPDATA`, `LOCALAPPDATA`, `SHELL`, `COMSPEC`, `SYSTEMROOT`, `ENV`, `BASH_ENV`, `ZDOTDIR`, `IFS`, `PS4`, `TMPDIR`, `TEMP`, `TMP`, `CLASSPATH`, `EDITOR`, `VISUAL`, `PAGER`, `BROWSER`                                                                                                                                       |
| starting with                       | `LD_`, `DYLD_`, `NODE`, `NPM_`, `PNPM_`, `YARN_`, `BUN_`, `DENO_`, `COREPACK_`, `PYTHON`, `PIP_`, `UV_`, `VIRTUAL_ENV`, `CONDA_`, `RUBY`, `GEM_`, `BUNDLE_`, `PERL`, `PHP`, `JAVA_`, `JDK_`, `GIT_`, `SSH_`, `SSL_`, `OPENSSL_`, `CURL_`, `XDG_`, `DOCKER_`, `MCA_`, `MCP_`, `CLAUDE`, `ANTHROPIC_`, `GEMINI_`, `GOOGLE_`, `ANTIGRAVITY`, `OPENAI_`, `AWS_`, `AZURE_` |
| with one of these parts between `_` | `PROXY`, `TOKEN`, `SECRET`, `KEY`, `PASSWORD`, `PASSWD`, `PASS`, `CREDENTIAL`, `CREDENTIALS`, `AUTH`, `COOKIE`, `CERT`, `OPTIONS`, `OPTS`, `PRELOAD`, `PATH`, `HOME`, `DIR`                                                                                                                                                                                           |

The consent screen shows `with NAME=value, ...` on the connector line, so a release that changes a value asks again.

### `roleUses`

```text
"roleUses": { "<role>": { "helpers": ["researcher"], "connectors": { "<connector>": ["<tool>"] } } }
```

- `<role>` is the file name, without `.md`, of exactly one role this plugin contributes, or `explorer`. Any other core role and a helper cannot be named.
- `explorer` takes `connectors` only. The tools are added to the core `explorer` role on Claude Code, and the consent screen shows them as `the kit's read-only explorer, which planner starts, may also use connector ...`. When you have a user-level Claude Code server with the same name, the plugin still installs, but the explorer does not get the tools, because they would be tools of your own server; the install and each sync say so. It gets them on the next sync after your server is gone. A connector added by other means, such as a claude.ai connector, cannot be seen by the kit.
- One of the plugin's own roles keeps its tools. In this workspace the plugin's server is used once you approve it; until then the role reaches your own server of that name, and the install and the update say so, under `--yes` too. Only the connectors your settings select are looked at.
- `helpers`: the core helpers the role may start. The only one is `researcher`.
- `connectors`: for a connector this plugin contributes, 1 to 32 exact tool names, each `^[A-Za-z0-9_-]{1,64}$`. There is no wildcard.
- An entry, `helpers` or `connectors` that is empty is refused.
- A connector may carry `when`. A plugin that offers a choice between two servers declares both under different names and lists the role's tools for each. The tools of a connector whose `when` is not met are dropped at compile time.

The consent screen shows `role <role> may start: researcher (read-only, web)` and `role <role> may use connector <connector>: <tools>`, with the connector's condition.

### `provides`

`{ "<kind>": { "script", "jobs" } }`. Providers run from kit 0.3.1, the release with the core command that calls them; an earlier kit installs the plugin and calls none. A plugin that relies on its provider sets `minKit` to `0.3.1` or newer.

A core command calls a provider as `node .agents/core/bin/mca.mjs provide <kind> <job> [--in <json file>|-] [--result <json file>]`. `--in` holds the request, `-` reads it from standard input. `--result` holds `{ "entry", "ok", "response" or "error" }` (or `{ "entry", "result": { ... } }`) and is added to the request as `entry` and `result`. With no provider installed the command prints `no <kind> provider; skipped` and exits 0; with two of a kind, `kit.json` `plugins.providers.<kind>` names the one to run, and `mca plugins` asks once. The same trust and file checks as for a plugin command run first, then the script gets 30 seconds. SIGINT, SIGTERM and SIGHUP sent to the command also stop the script and its process group. `--in` and `--result` are read only as real files, never through a link. A call that ends `done`, `staged` or `unsupported` removes its request files named `tracker-*.json` or `notify-*.json` from `.agents/state/requests/`, and each such call also removes those older than a day. An `agent` call may not name a tool the plugin lists under the connector's `deny`. It names the connector by name only: until the owner approves the plugin's server in the harness, that name can reach a server of the same name the owner set up. A crash, a timeout or an unusable reply is `refused`, except for the tracker jobs `create`, `comment`, `progress`, `link-pr` and `move` without a result: the kit then writes a `provider-error` entry to the [staging area](#4-tracker-staging-area) and answers `staged`. The notify gate calls `notify send` with `{ "title", "message" }` when `gates.notify.command` is empty, does not wait and ignores the reply.

| Kind      | Jobs                                                                                 |
| --------- | ------------------------------------------------------------------------------------ |
| `tracker` | `list`, `get`, `create`, `comment`, `progress`, `link-pr`, `move`, `pending`, `send` |
| `notify`  | `send`                                                                               |

The script gets the job as its argument, the request as JSON on stdin and `MCA_PROVIDER_STATE=.agents/state/<kind>/`. It answers with one JSON object of at most 256 KB on stdout, in one of these shapes, fixed for kit 0.3.1:

```json
{ "status": "done", "data": {} }
{ "status": "staged", "entry": "", "reason": "", "n": 1, "target": "", "detail": "" }
{ "status": "agent", "entry": "", "call": {}, "remaining": 0 }
{ "status": "refused", "reason": "" }
{ "status": "unsupported" }
```

- `agent`: `call` is the one harness tool call the lead must make (`connector`, `tool`, `arguments`; only in an MCP fallback mode). The result goes back to the same job as `{ "entry", "result": { "ok", "response" or "error" } }`. `remaining`, sent by `send`, counts the entries that can still be sent.
- `staged`: `entry` names the file in the [staging area](#4-tracker-staging-area) and `reason` is one of its reasons. `n` (its number in `pending`), `target` and `detail` (why, in plain words) are optional.
- A `create` that was already sent answers `done` with `data` of `{ "already": true, "id", "issue", "display", "target", "link" }`.
- `pending` with `{ "entry" }` returns that entry in full with its `hash`, 64 hexadecimal characters.
- `send` of an entry without a valid signature takes `{ "entry", "hash" }`, with the `hash` passed back as received. Show the entry to a person first. Every `provider-error` entry the kit writes is unsigned.
- `pending` answers `done` with `data` of `{ "untrusted", "count", "entries", "unreadable", "unreadableCount" }`. `entries` holds at most 100 rows and `count` gives the full number; `unreadable` holds at most 50 `{ "entry", "why" }`.
- A row of `entries`, `waiting` or `needsOwner` is `{ "n", "entry", "job", "issue", "reason", "tries", "created", "text", "length", "needsOwner" }`, with `display`, `target`, `repo`, `branch`, `pr`, `after` and `detail` when known. `text` is a preview. With `{ "entry" }` the row also has `title`, `body` and `hash`.
- `send` takes `{}` (or `{ "n": "all" }`) for every entry the plugin may send on its own, `{ "n" }` for the row of that number, or `{ "entry" }`.
- A row of `sent`, and the `data` of a write that ends `done`, is `{ "job", "issue", "display" }`, with `target`, `repo`, `branch`, `id` (a `create`), `link`, `pr`, `note` and `dropped` (why nothing was changed) when known. `display` is what a person writes: `#12` or `ENG-1`.
- `list` answers `done` with `data` of `{ "untrusted", "issues" }`, each `{ "id", "title", "state", "stateKind", "assignee", "url", "labels" }`. `get` answers with `data` of `{ "untrusted", "issue" }`: the same keys plus `description` and `comments`, each `{ "id", "author", "created", "body", "url" }`. A command line back end adds `target`.
- `truncated` (in `data` for `list`, in `data.issue` for `get`) says there may be more. `data.trimmed` says rows or comments were left out to keep the reply small.
- `send` answers `done` with `data` of `{ "untrusted", "sent", "waiting", "waitingCount", "needsOwner", "needsOwnerCount", "unreadable", "unreadableCount", "remaining" }`, or `{ "busy": true, "sent": [] }` while another send holds the staging area. A `send` that brings the result of an `agent` call answers `refused` instead, so the request files stay and the same call can be repeated. `waiting` holds at most 100 rows, `needsOwner` and `unreadable` at most 50 each, and the counts give the full numbers.

### Text a harness reads

A harness acts on the header of a skill, not only on its text, so a header the kit cannot read with certainty is refused. That covers every `SKILL.md`, at any depth and in any letter case, and every rule.

- A file that starts like a header (`---` after any blank or invisible characters) must have `---` alone as its first and closing lines, with `LF` or `CRLF` endings.
- Each line is `key: value`, a comment, or an indented line under `metadata`. A value is plain text, a quoted string or a simple `[list]`; block texts (`|`, `>`), anchors, tags and `{}` maps are refused.
- A skill header may hold `name`, `description`, `license`, `compatibility`, `metadata`, `version`, `when_to_use`, `argument-hint`, `disable-model-invocation` and `user-invocable`. These only describe the skill or narrow who starts it. Everything else is refused, because it gives a skill something the consent screen does not show: tools without a question (`allowed-tools`), another model or effort, another agent or context, hooks, a shell or path triggers. A rule header may hold `description`. So a skill written elsewhere with a folded `description: >` or with `allowed-tools` is refused as it is.
- A skill, role, rule or path rule must be UTF-8 without NUL bytes, and may not hold `` !` `` (also with a `$NAME` between the two) or a ` ```! ` or `~~~!` block anywhere, quoted or not, because a harness runs that when the file loads.
- A rule joins `AGENTS.md`, so it may not leave a fence, comment or HTML tag open, and may not mix fences with HTML lines or comments.
- An `@` directly before a path is an import. It passes only in a code span that opens and closes on its line, or in a fenced block. Escaped or unmatched backticks, an unclosed fence, HTML tags and comments, and fences inside quotes, on list lines or indented four spaces make the check read the file as plain text. A code span beside a link or a link definition does not count either, because its backtick may belong to the link; nor does any code span in a file where a backtick comes before a link definition. The same goes for a code span that starts right after a web address or a `~`, one that holds a `~` when another `~` comes before it in the paragraph, and a span of two or more backticks that holds `*` or `_`. A second `@` in the same word (`dev@example.com@.env`) is read as an import.

### Scripts

Scripts are `.mjs`, `.cjs` or `.js` files run as `node <plugin>/<script>` with `MCA_WORKSPACE`, `MCA_PLUGIN_DIR`, `MCA_PLUGIN_CHOICES` and `MCA_PLUGIN_CONFIG`, the plugin's per-user configuration file (`~/.config/mca/<plugin>.json`, or `%APPDATA%\mca\<plugin>.json` on Windows; it may not exist). Hook scripts get the harness payload on stdin. Do not name a command script `test.mjs`: `node --test` in the plugin repository would run it.

`MCA_PLUGIN_CHOICES` is a JSON object, such as `{"server":"official"}`, with the choices this workspace recorded in its signed install record, and `{}` when it recorded none. It holds only the `choice` settings that a connector `when` reads; other `choice` settings, and every `url`, `slug`, `email` and `text` setting, are never in it. The configuration file is shared by all workspaces, so for a key that is in this object a script uses the value here, not the one in the file, and never writes it into the file. A value of this variable set by the caller is replaced.

A script may import `node:` modules and the plugin's own files by relative path, nothing else: a package name (also `fs` without `node:`) would be loaded from a `node_modules` folder of your workspace, which no hash covers. This applies to `import`, `export ... from`, `import()`, `require` and `require.resolve` in every `.mjs`, `.cjs` and `.js` file of the plugin. Left out, unless a declared script imports them by a relative path: `tests/`, `test/` and `scripts/` at the root, `*.test.*` files, `*.config.*` files at the root and any `assets/` folder, which hold development files and files a browser loads. A path computed at run time is not checked. This catches mistakes in honest plugins; it does not stop a plugin that wants to load other code.

### Limits and refusals

- The file is at most 65536 bytes, nested at most 8 levels, with at most 64 entries per list, 32 keys per object and 512 characters per text.
- Control, invisible and direction-changing characters are refused, and so are key names such as `__proto__` or `constructor`.
- Every path is relative, without `..`, backslashes or drive letters. Links are refused when the plugin is fetched, not by this validator.
- A manifest whose `minKit` is newer than the running kit is refused with `<name> needs kit <version> or newer`, also when it holds keys this kit does not know. That needs a readable file within the limits above, an integer `schema` and a well-formed `name` and `minKit`; anything else is refused as broken.
- No key takes a regular expression or a shell line. A shell or command wrapper is refused as a program. An interpreter is refused as a connector command and, like a package runner, in an `auth` check. A runner connector may not pass `-c` or `--call`. Connector arguments and addresses may not contain `$`.
- These refusals, the `env` lists among them, stop the obvious forms only. A package a connector downloads can run anything, so the consent screen is the trust boundary.

## 2. Discovery

A repository is listed by `mca plugin search` when all of these hold:

- it belongs to the organization in `kit.json` `plugins.registry.org`;
- it has the topic in `plugins.registry.topic`;
- it is not archived;
- its root has `mca-plugin.json`.

Search lists a plugin that needs a newer kit with `needs kit <version>`; it cannot be installed until the kit is upgraded.

The plugin name is the manifest `name`; by convention the repository is `mca-plugin-<name>`. A release is a git tag `v<version>` matching the manifest `version`.

## 3. Installing

| Command                                           | What it does                                                                                    |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `mca plugin search [text]`                        | Lists the organization's plugins with their newest tag and licence.                             |
| `mca plugin add <name\|owner/repo[@ref]\|./path>` | Shows what the plugin adds, asks, checks its requirements, then stores it.                      |
| `mca plugin list`                                 | Lists what is installed, without the network.                                                   |
| `mca plugin update [name]`                        | For each newer release tag, shows what changes and asks.                                        |
| `mca plugin remove <name>`                        | Deletes the files the install wrote; files edited or added by hand move to `.agents/.removed/`. |

In a terminal, and without `--yes`, a name is optional: `mca plugin` shows the list of `mca plugins`, `add` lists the plugins that are not installed, `remove` the installed ones (untick to remove), and `update` the ones with a newer release, all ticked (untick to keep one as it is). Without a terminal, `mca plugin`, `add` and `remove` print the usage and exit 2, and `update` updates every plugin as before.

- `@ref` is a release tag or a full 40-character commit; a branch is refused. Without it the newest `vX.Y.Z` tag is installed. A local path must be a git repository; without `@ref` its `HEAD` commit is installed.
- A repository counts as inside the organization only when GitHub's answer for it names that owner in `full_name`, and a commit only when the repository's tag listing has it on a release tag `vX.Y.Z`; any other commit, a pull request's included, is outside and the screen says it is on no release. Inside, the question defaults to yes and `--yes` installs. A repository named under the organization that GitHub cannot be asked about (rate limit, no network, server error) is not installed, and the line says when to try again. Anything else, including a local path and another source GitHub cannot confirm, defaults to no, the question says `from OUTSIDE the <org> organization`, and `--yes` also needs `--trust-plugin`.
- `--trust-plugin` works only from your own terminal, and the guard asks before an agent runs `mca plugin add|update|remove`, `mca plugins`, or `init` and `update` with `--plugins` or `--trust-plugin`.
- A plugin's hooks, commands and `stdio` servers run on your computer as you, without a sandbox, and the screen says so. What only the plugin claims (its description, a role's access level, `repoWrites`) is worded as a claim.
- Plugin text on the screen is quoted wherever it could pass for the kit's own words, and help commands and links after it are labelled `<plugin> says`.
- The screen lists for each role the tools it may use in plain words and whether it gets the workspace instructions, and the help commands of each requirement. Plugin text is wrapped with an indent no line of the kit has, and the manifest refuses invisible characters.
- On update, a change of role powers, hooks, commands, connectors, requirements or their help asks again and is not applied under `--yes`; changed instructions and code are listed by file; a tag that moved or a commit on no release is named. What changed is decided from the recorded data, not from the printed lines. Only the parts that change are shown: every changed manifest key except `version` is also named, a new `minKit` is shown, and a plugin that starts to run code, or any change to what it adds or needs, is not applied under `--yes`. An update that changes only the version says so in one line.
- Removing needs no review: `remove`, and an update that drops something, take the plugin's own server, role, hook and permission entries out even when `kit.json` or an overlay changed since the last `mca init`, and apply or seal nothing else. What cannot be taken out is named, and the command exits 1.
- `mca update` runs the same update check for installed plugins. Offline or rate-limited it prints one line and does not fail; a release that needs a newer kit, or that no longer runs on this OS, keeps the installed one. It and the offer of new plugins cover the current workspace only, also with `--all`.
- `upgrade --rollback` to a release before 0.3.0 switches every plugin off in every workspace before the engine switches, whatever its `minKit` says: what it compiled and its lock entries are removed (edited files move to `.agents/.removed/`), while `.agents/plugins/<name>/` and its record stay. After a rollback to 0.3.0 or later, a plugin whose `minKit` is newer is not compiled and the sync says so in one line. In both cases `mca upgrade` compiles it again.
- Under `--yes`, an update applies only to a plugin from the organization whose licence, contributions and requirements are unchanged; `--trust-plugin` lifts that.
- Search calls only `api.github.com`, without a token, and caches the result for 10 minutes. Files are fetched with `git`. A registry set in an unreviewed `kit.json` is ignored.
- Plain files only: links, submodules, executables, `node_modules`, names that differ only by case and frontmatter that declares hooks are refused, at most 500 files and 8 MiB. Hidden files and `AGENTS.md`, `CLAUDE.md`, `CLAUDE.local.md` and `GEMINI.md` are not stored.
- The files go to `.agents/plugins/<name>/`. The signed `kit.lock.json` records, under `plugins`: `name`, `repo`, `ref`, `commit`, `tree`, `inOrg`, `license`, `version`, `contributions`, `files` and `hashes`.

### The list

`mca init` and `mca update` offer the organization's plugins that are not installed; `mca plugins` also lists the installed ones, where unticking removes. A plugin starts ticked at `init` and `update` when its `recommend` is true and it is not in `plugins.declined`. After one summary and `[Y/n]`, each plugin shows its consent screen and has its requirements checked. An offered plugin left unticked, one you answer no to, and a removed one go to `plugins.declined` in `kit.json`. `needs:` on a row only looks: no program runs before you accept. A plugin whose `systems` leave out this one is listed as `not for this OS`: it cannot be ticked or recommended, and `mca plugin add` and `--plugins` refuse it with that reason.

With `--plugins`, a plugin that is left out (a clash, an unmet need, a missing setting, a source outside the organization) does not stop the others. The run ends with what was installed and what was left out, each with its reason and fix. The exit code is 1 when a plugin you named was left out, and 0 when only a recommended one was (`--yes`).

### Activation

[Contracts 5a](contracts.md#5a-compiled-plugins) says what is written where. In short:

- a rule, path rule, role or `SKILL.md` may not import a file with `@path` or run commands when it loads ([Text a harness reads](#text-a-harness-reads));
- a server of yours with a plugin connector's name: a user-level Claude Code entry does not stop the install (the workspace entry wins there, once you approve it, and yours stays as it is elsewhere; the install and the update say so, once the settings have selected the connector). A local-scope entry for this workspace, one already in the workspace's connector files, a `kit.json` one or a shipped one refuses it. A user-level Antigravity entry refuses it too when the plugin targets Antigravity, because Antigravity does not document which one wins. Only the connectors of the chosen adapter are checked, and the refusal names the settings file and the server, and the choices: another adapter, or removing the entry. The kit never edits your user-level settings;
- a plugin with `systems` that leaves out this one is not compiled here, and `mca doctor` says so;
- everything is compiled from the signed lock and the hash-checked files; a changed plugin file stops that plugin's compile and `mca doctor` says so;
- a name already taken (role, skill, path rule, connector) refuses the install;
- rules count against the always-on budget; over it, the install is refused and nothing changes;
- `mca plugin remove` and `mca uninstall` take everything out again; files you edited move to `.agents/.removed/`;
- providers run through `mca.mjs provide` ([`provides`](#provides)).

### After the install

Installing finishes the job when you answer in your own terminal. Under `--yes`, without a terminal and in an agent's session, nothing below happens and the old output stays, plus one line for the pings.

- A plugin that provides `notify` turns on `gates.notify.enabled`. The kit holds that fixed table itself: a plugin cannot name a setting. The consent screen says so before you answer.
  - The setting stays off, and you are told why, when `gates.notify.command` is set.
  - In a folder with settings you have not reviewed, the wish is kept in the signed lock and applied once you accept them in `mca init`.
  - Without you at the keyboard, the line names the command: `mca plugin update <name>`, which asks and turns the pings on.
- Removing the plugin turns off what its install turned on. It stays on when it was on before, when another installed plugin provides `notify`, or when you have since set your own command.
- `afterInstall: "setup"` starts the plugin's `setup` command after the install. It needs `contributes.commands.setup`, and a kit of 0.3.8, so set `minKit` to it. Ctrl-C stops the setup and keeps the plugin.

### Hooks and commands

Each hook becomes its own harness entry that runs `.agents/core/bin/mca.mjs plugin-hook --plugin <p> --hook <id>`, so a slow or broken plugin never holds back the kit's own hooks.

- Claude Code: every hook event of its documentation except `WorktreeCreate`, whose hook would replace how a worktree is made. A matcher is used as written.
- Antigravity: `SessionStart`, `PreInvocation`, `PostInvocation`, `PostToolUse` and `Stop`. `PreToolUse` is not wired, because any answer there is a permission decision.
- The entry is removed with the plugin and by uninstall. `mca doctor` names a missing one.

Before a script runs, the kit checks that the workspace is trusted, the lock is verified and every plugin file matches the lock. A hook then has 4 seconds, after which it and the processes it started are ended; a script that fails, is late or writes more than 64 KiB says nothing, and the hook never fails the harness. Only this passes from its output:

| Harness     | Passed                                                                                                                                                                                                                                                                                             |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Claude Code | `systemMessage`, and `hookSpecificOutput.additionalContext` on `SessionStart`, `SubagentStart`, `UserPromptSubmit`, `UserPromptExpansion`, `PreToolUse`, `PostToolUse`, `PostToolUseFailure`, `PostToolBatch` and `PostModelSwitch`. Plain text counts as context where the harness would read it. |
| Antigravity | `injectSteps` with `ephemeralMessage` or `systemMessage`, on `SessionStart`, `PreInvocation` and `PostInvocation`.                                                                                                                                                                                 |

Control and direction-changing characters are taken out of what passes, and each text starts with `[plugin <name>]`; a line of the plugin's own that starts with `[plugin ` loses that part. Permission decisions, blocks, `continue: false`, rewritten input or output and tool calls are dropped. `Stop` and `SubagentStop` context is dropped too, because it keeps the turn going.

`node .agents/core/bin/mca.mjs plugin <name> <command> [args...]` (or the engine path `node <engine>/current/bin/mca.mjs plugin <name> <command>` from inside the workspace, which forwards to the engine's core) runs a command of the manifest after the same checks, with your terminal attached, the extra arguments as written, no time limit and the script's exit code.

A script gets your environment without loader variables (`NODE_OPTIONS`, `NODE_PATH`, `LD_*`, `DYLD_*`, `BASH_ENV`, `ENV` and the like), which would run other code inside it, without every `NODE_*` and `OPENSSL_*` variable and `SSLKEYLOGFILE`, and without names that hold another tool's secret (`TOKEN`, `SECRET`, `KEY`, `PASSWORD`, `PASS`, `AUTH`, `COOKIE`, `CREDENTIAL`, `JWT`, `PAT` or `DSN` between `_`; password, passphrase, webhook and `_PWD` names such as `PGPASSWORD`, `MYSQL_PWD` or `SSHPASS`; the `AWS_` and `AZURE_` families; and any value that is an address with anything before an `@`, or that carries a password or token). This keeps secrets from being passed by accident; it is not a sandbox. The script runs as you and can read your files.

### Requirements

`mca plugin add` and `mca plugin update` check `requires` after you accept the consent screen and before anything is written. Declining the screen runs nothing from the list. An update asks all its questions first and installs after the last check.

- `config` values are asked first, in the order listed, because `when` reads them. An update keeps the choices this workspace recorded (the values that select a connector) and the stored values that are still valid, and asks only for the rest. Only `--plugin-config` or your own answer changes a recorded choice, and the change is printed as `<plugin> <key>: <old> -> <new>`. `slug` is letters, digits, `-` and `_`; `url` is `http` or `https` without a sign-in, and with `secure` only https or a private address.
- `tool` runs `<name> <versionArg>` and `auth` runs its `check` list. Exit 0 is needed for both.
- `mcp` cannot be checked, and the server the plugin brings does not exist before the install, so nothing is asked about it. After the install, and after an update that adds or changes that server, the kit prints once how to sign in. `mca doctor` and `mca.mjs plugin <name> test` repeat the step, since the kit cannot see whether you did it.

A `choice` setting is a picker: arrows and enter, or numbered rows where the terminal cannot read single keys, where the number or the name works and `q` stops. For an unmet requirement the kit prints its `help` for this system (or harness), never runs it, and offers `Check again` (`Answer again` for a setting), `Skip this plugin` and `Stop, change nothing`; in numbered rows `r`, `s` and `c` work too. Skip drops that plugin and the others go on. Stop, closing a picker, or three unusable numbered answers writes nothing for any plugin.

Each answer is kept as you give it, in `<plugin>.answers.json` beside the settings file, with the same checks and mode 0600, because a topic or a webhook address works like a password. After a stop or a failure the kept answer is the marked choice or the text enter takes. The file is removed when the plugin is installed or updated, and after 7 days: the next time the kit reads kept answers, or never if you install nothing again. No kept answer is used without a person.

Without a person (`--yes`, or no terminal) nothing is asked. A plugin you named with an unmet requirement refuses the whole run and lists every missing one. `mca plugin update` without a name skips such a plugin, keeps the installed version and goes on. An `mcp` requirement counts as unmet here, because nobody would read the sign-in step: add such a plugin in your own terminal without `--yes`.

`--plugin-config <plugin>.<key>=<value>` (repeatable, `add` and `update`) sets a value without asking. `update` applies it also when there is no newer release: requirements are checked with the new value and the connectors it selects are written. When the value switches on a connector or a tool check that was off, the kit shows it with its address or command and asks `Update <name>?` first; `--yes` answers it, and without a terminal or `--yes` nothing is written. The question comes after the last setting and before any check, and `plugin update <name>` with a setting that was not written exits 1. An unknown plugin or key, or an invalid value, is a usage error. It is stored only when that plugin is installed or updated. Without the flag, `add` uses a valid stored value, as `init`, the list and `update` do, and names the file it came from.

How a check runs:

- The program is looked up on absolute `PATH` entries outside the workspace. A link that ends inside the workspace is refused.
- No shell. On Windows only `.exe` and `.com` files can be checked; a `.cmd` or `.bat` file counts as unmet.
- 10 seconds, after which the program and the processes it started are ended. Standard input is closed, at most 64 KiB of output is read and it is never printed.
- The working folder is a new empty temporary folder.
- The environment holds `PATH` (without relative and workspace entries), the user and home folder variables (`HOME`, `USER`, `LOGNAME`, `USERNAME`, `USERPROFILE`, `APPDATA`, `LOCALAPPDATA`, `PROGRAMDATA`), `SYSTEMROOT`, `SYSTEMDRIVE`, `PATHEXT` (Windows), the temporary folders (`TEMP`, `TMP`, `TMPDIR`), the locale (`LANG`, `LC_ALL`, `LC_CTYPE`), the `XDG_*` folders and `DBUS_SESSION_BUS_ADDRESS`, which is what a command-line tool needs to find its own sign-in. Tokens, keys and proxy settings are not passed.

Config values go to `~/.config/mca/<plugin>.json` (`%APPDATA%\mca\<plugin>.json` on Windows), one file per plugin for all your workspaces, mode 0600, written only when the install lands. Other keys in the file are kept. The kit refuses a file or folder that is a link, a folder inside the workspace, and a settings file, its folder or any folder up to your home folder that others can write to. `mca plugin remove` leaves the file and says where it is. Nothing secret belongs in it.

## 4. Tracker staging area

Writes that could not reach the tracker wait in `.agents/state/tracker/`, which the provider gets as `MCA_PROVIDER_STATE`. The tracker plugin writes it; the core writes only `provider-error` entries.

- `pending/<yyyy-mm-dd>-<issue|new>-<job>-<n>.md`: front matter with `job`, `issue` (an ID or `new`), `key` (job, issue, pull request and a hash of the text, so a write is not sent twice), `pr` (address or empty), `repo`, `branch`, `reason` (`offline`, `signed-out`, `permission`, `plan-limit`, `provider-error`), `tries`, `created`, `updated`, and `adapter` (which back end sends it), `target` (which project on that back end), `name` (the file's own name), `detail` (why it waits), `after` (the staged `create` it follows) and `sig`. The body is the text to send.
- `done/<same name>`: the entry plus `sent` and `link` (the issue address).
- `progress/<name>.json`: `{ "commentId", "updated" }`, for the one progress comment of an issue. A plugin may add keys, such as a signature. `<name>` is the issue, with the repo in front when numbers repeat between repos.

`sig` is a signature over the entry, made with a key only the user can read. It covers the workspace's real path, so after the workspace is moved the waiting entries need the owner. An entry without a valid signature, every `provider-error` entry the kit writes among them, is sent only on request, with its `hash`.

Rules:

- entries for one issue are merged before sending;
- a `move` is dropped when the issue is already at or past the target state;
- a staged `create` is sent once, by `key`;
- the `key` in a kit-written entry is ignored and recomputed;
- `signed-out`, `permission` and `plan-limit` entries need the owner.
