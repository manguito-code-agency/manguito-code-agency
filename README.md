<picture>
  <source media="(max-width: 767px)" srcset="docs/banner-phone.webp">
  <img src="docs/banner.webp" width="100%" alt="manguito-code-agency. How I work with agents: a plan you approve, the build, then a review.">
</picture>

<div align="center">

**An agent team for Claude Code and Antigravity: roles, a plan-first workflow, a shell guard and shared memory for a folder of repos.**

[![Release](https://img.shields.io/github/v/release/manguito-code-agency/manguito-code-agency)](https://github.com/manguito-code-agency/manguito-code-agency/releases)
[![Licence](https://img.shields.io/github/license/manguito-code-agency/manguito-code-agency)](LICENSE)
[![Node](https://img.shields.io/badge/node-%E2%89%A5%2022-339933)](https://nodejs.org)
[![CI](https://img.shields.io/github/actions/workflow/status/manguito-code-agency/manguito-code-agency/ci.yml?branch=main)](https://github.com/manguito-code-agency/manguito-code-agency/actions/workflows/ci.yml)

</div>

It is for people who run Claude Code or Antigravity over a folder that holds several repos. One shared engine serves every workspace, and each workspace gets one `.agents/` folder. Open a session from that folder and the agent gets a crew, a workflow, guards and memory. v1 targets Claude Code and Antigravity. See [docs/harnesses.md](docs/harnesses.md).

## Contents

- [Features](#features)
- [How it works](#how-it-works)
- [Requirements](#requirements)
- [Quick start](#quick-start)
- [Update and uninstall](#update-and-uninstall)
- [Plugins](#plugins)
- [Trackers](#trackers)
- [Platforms](#platforms)
- [Reference](#reference)
  - [Commands](#commands)
  - [Slash commands](#slash-commands)
  - [Your own commands](#your-own-commands)
  - [Commit messages](#commit-messages)
  - [Configuration](#configuration)
  - [Permissions](#permissions)
  - [Doctor checks](#doctor-checks)
  - [Roles, skills and hooks](#roles-skills-and-hooks)
  - [The engine](#the-engine)
  - [Workspace layout](#workspace-layout)
  - [Models on Antigravity](#models-on-antigravity)
  - [CLI output](#cli-output)
  - [Update behaviour](#update-behaviour)
- [Develop and test](#develop-and-test)
- [Credits](#credits)
- [Licence](#licence)

## Features

- **21 roles.** A core ten plus add-ons the planner assigns when a step needs them; cheap ones handle search and docs.
- **34 skills**, all prefixed `mca-`, plus third-party skills picked by your stack. Twelve are yours to start, by asking in your own words or typing the command (see [Slash commands](#slash-commands)). Third-party installs are always asked first.
- **A plan-first workflow** with review and test loops. The lead asks for plan approval in the harness's question tool (one tab per open question, then Approve, Revise or Not yet).
- **A shell guard** and hooks that enforce the hard rules: plan gate, comment gate, guard, idle-chat guard, checklist gate, commit-message gate, diagram check and the owner-ask record.
- **Default permissions**, asked once: a short list of read and check commands the agent runs without asking.
- **Shared markdown memory**, no services.
- **Token-lean:** one stable always-on file, short skill descriptions, silent hooks.
- **Nothing written inside your repos.**
- **Plugins**, optional add-ons from their own repositories, shown to you before anything is installed (see [Plugins](#plugins)).

## How it works

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/diagrams/how-it-works-dark.svg">
  <img src="docs/diagrams/how-it-works-light.svg" alt="The engine is linked into each workspace .agents/ folder, which the sync command compiles into harness files and hooks." width="664">
</picture>

<details>
<summary>Text version</summary>

```
engine (once per machine)
  ~/Documents/Projects/.manguito-code-agency
        |  links (or copies)
        v
workspace .agents/        core, skills, overlay, memory, state
        |  compiled by `mca.mjs sync`
        v
harness files             AGENTS.md, CLAUDE.md, .claude/, Antigravity agents
        |
        v
hooks                     plan gate, comment gate, guard, idle-chat guard, checklist gate, commit-message gate, diagram check, owner-ask record
```

</details>

Every workspace links to the one engine, so one `upgrade` updates them all. Rules compile into one stable `AGENTS.md` block under a 12,000 byte budget. Files the kit does not own are skipped and reported, never replaced. A second `init` with the same inputs changes nothing.

## Requirements

- Node 22 or newer (`mca` checks it).
- Claude Code 2.1.139 or newer for the hooks the kit writes (`doctor` checks it). From 2.1.295 the kit marks the guard hook `onFailure: "block"`, so a guard that times out or crashes blocks the call instead of letting it through.
- `git`, for third-party skills. Without it the engine and workspaces still install and the skill checks are skipped.
- A workspace folder that is not a git repo and holds your repos as children.

## Quick start

Run this in the folder that holds your repos, not inside a repo. For example, `shop/` with `shop-api/` and `shop-web/` inside.

```sh
npx -y github:manguito-code-agency/manguito-code-agency#v0.3.8 init
```

You see one summary: the files it writes, the permission rules, the pull request branch of each repo, up to 4 agents at once, the plugins and the status line. Then it asks **Set this up?**

- **Yes to all**: do everything in the summary.
- **Choose part by part**: one numbered box per part; the yes-or-no ones can show their details first.
- **Show every file and rule first**: print the details, then ask again.
- **Stop, change nothing**: write nothing.

<img src=".github/screenshots/setup.png" alt="The setup screen in a terminal: Manguibot with three green manguitos next to the version, kit folder, apps, roles and skills, then the What setup will do box and the question Set this up? with four choices." width="803">

Move with the arrow keys, tick with space, and press enter. At the end it offers to add `mca` to your PATH, so `mca <command>` works from any folder. What one yes does not cover is in [docs/contracts.md](docs/contracts.md#8d-questions-one-yes-never-answers).

<img src=".github/screenshots/ready.png" alt="The rest of the same setup after Yes to all: the Setting up list with every part ticked, the added mca command, and the Ready box with what to do next." width="803">

Then check the install:

```sh
mca doctor
```

`doctor` lists every check and ends with `Doctor: no failures.` If you said no to the PATH offer, use the `node` line in [Commands](#commands).

<img src=".github/screenshots/doctor.png" alt="The doctor command in a terminal: the first five and last three checks, all passed, a marked cut where 31 more passed checks were left out, ending with the line Doctor: no failures." width="803">

Open Claude Code or Antigravity from that folder, not from a repo inside it. On Antigravity, `init` prints which model to run the lead on. Claude Code asks once whether you trust the folder; the permission rules work after you accept.

Other ways to install. Paste this into an agent: it checks the folder, shows the plan, and asks before it applies anything.

```
Read https://raw.githubusercontent.com/manguito-code-agency/manguito-code-agency/v0.3.8/INSTALL.md and follow it to set up this workspace.
If it ends with a command for me to run, show me that line and do not run it.
```

Or use `install.sh`: it checks Node 22+, refuses to run inside a git work tree, then runs the npx command above. Flags pass through: `... | sh -s -- --dry-run`.

```sh
curl -fsSL https://raw.githubusercontent.com/manguito-code-agency/manguito-code-agency/v0.3.8/install.sh | sh
```

See [INSTALL.md](INSTALL.md) for the full guide.

## Update and uninstall

Update:

```sh
npx -y github:manguito-code-agency/manguito-code-agency#v0.3.8 update
```

`mca update` is one command: it moves the engine to this release, re-syncs the workspaces that point at it, then checks the third-party skills of the current workspace and offers any new default skill and any new skill that fits a stack found in your repos (for example the design skills for a web or app repo). Each install asks first and shows the source and license. Flags: `--all` (the skills of every registered workspace, not only this one; plugins are still checked and offered in the current workspace only), `--yes` (accept every question, allow the [helper scripts](#third-party-skills) that have no answer when run in your own terminal, and install recommended [plugins](#plugins) of the official organization; leave it out when you want to be asked). Outside a terminal every question is answered no and the command says so; rerun with `--yes` to accept. In a terminal that can read single keys, skill updates and new skill offers are one checkbox list (see [Skill list](#skill-list)). In any other terminal, a skill update or a new skill offer is asked as `[y/N/a]`: answer `a` (or `all`) to accept the rest of that kind for the run, `--all` workspaces included; the remaining ones print `<question> yes (all)`. An `a` on a skill update covers only skill updates, and an `a` on a new skill offer covers only new skill offers. An offer for a pin that comes from a sealed `kit.json` never takes `a`. Every other question (pins, permissions, the plan, an engine switch, a key rotation, uninstall) stays `[y/N]` and is asked one by one. `--yes` shows no list, and `--yes` and the non-interactive answer are unchanged. Permissions are asked here too, once, while unanswered (see [Permissions](#permissions)). With the curl path: `curl -fsSL .../install.sh | sh -s -- update --yes`, because stdin is the pipe and the command cannot ask; without `--yes` it installs no skill. The rest is under [Update behaviour](#update-behaviour).

#### Skill list

<img src=".github/screenshots/update-skills.png" alt="The end of the skill list during an update in a terminal: 22 of 22 ticked, showing the last update with its version change and five new skills with their source, each with its license." width="803">

Here a mobile repo was added to the workspace after the install, so the update also offers five skills for it.

`mca update`, `mca skills update` and `mca skills add` (no name; new skills only) show one checkbox list: up and down move, space ticks, `a` ticks all, `n` none, enter applies, `q` or Esc leaves everything as it is. Updates whose license did not change and every new default or stack skill start ticked. Enter applies the list. An unticked update is left out of this run and offered again next time. An unticked new skill is not offered again once you press enter, and is counted as `not wanted`: it is recorded in `kit.json` as `mca skills remove` does, and `mca skills add <name>` gets it back. Cancel and a failed download record nothing. A skill pinned by `kit.json` and an update that changes the license (its `license:` line, the catalog's license or a license file in the skill folder) are on the list too, unticked and marked; `a` ticks them. The list needs a terminal that reads single keys; `--yes` and non-interactive runs show none.

In your own terminal, `init` shows one summary and asks `Set this up?` (see [Quick start](#quick-start)). What one yes does not cover is listed in [docs/contracts.md](docs/contracts.md#8d-questions-one-yes-never-answers).

`init` and `update` also ask once whether to add the kit's status line (Claude Code only, default no, never under `--yes`). `--statusline on|off` answers it without a terminal. A status line you already have, in user, project, local or managed settings, is never replaced: the kit prints the command to put in front of yours. `uninstall` removes only the exact entry it wrote, then the saved figures.

Uninstall:

```sh
npx -y github:manguito-code-agency/manguito-code-agency#v0.3.8 uninstall
```

It removes links, generated agents, the kit's blocks and keys, the allow rules it added, and `permissions.defaults` in `kit.json` when the kit wrote it (a value you set by hand stays), and restores what it replaced. Edited files, `kit.json`, `overlay/`, `state/` and `memory/` stay. `--purge` removes `state/` and `memory/` too. `--remove-engine` removes the shared engine. The diagram-design style choice (the `.diagram-design` marker in the workspace and the profiles under `~/.diagram-design/`) stays: it is the skill's own file, not the kit's.

## Plugins

A plugin is a separate repository that adds roles, rules, skills, connectors or hooks to a workspace. The official ones live in the `manguito-code-agency` organization on GitHub, and `mca plugins` shows the full list. For example:

| Plugin                                                                          | What it does                                                                                   |
| ------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| [tracker](https://github.com/manguito-code-agency/mca-plugin-tracker)           | Reads and updates issues in Linear or GitHub Issues                                            |
| [code-intel](https://github.com/manguito-code-agency/mca-plugin-code-intel)     | Code search and symbol tools for every repo in a workspace                                     |
| [phone-notify](https://github.com/manguito-code-agency/mca-plugin-phone-notify) | Pings your phone when an agent needs you, through ntfy, a webhook or a connected Android phone |
| [frame-trace](https://github.com/manguito-code-agency/mca-plugin-frame-trace)   | Records an Android screen and checks animations frame by frame                                 |
| [blender](https://github.com/manguito-code-agency/mca-plugin-blender)           | 3D models for web apps, games and 3D printing with Blender                                     |

- `mca plugins`: one checkbox list of installed and available plugins. Tick to add, untick to remove.
- `mca plugin` with nothing after it opens a picker to add and remove plugins; a plugin that has a setup runs it after you add it. `mca plugin add`, `mca plugin remove` and `mca plugin update` without a name open a tick list in a terminal.
- `mca init` and `mca update` offer the ones that are not installed, pre-ticking those recommended for your workspace. `--plugins <a,b>` installs exactly those (one that cannot be installed is left out with its reason and fix, the others are installed, and the exit code is 1), `--no-plugins` skips the search.
- **`--yes` installs recommended plugins of the official organization only.** A plugin from anywhere else is never pre-ticked and needs `--trust-plugin`.
- Before a plugin is installed you see where it comes from, its license, what it adds and what it needs. A plugin with an unmet requirement is left out. Its scripts and servers run on your computer as you, without a sandbox.
- `mca update` also checks the installed plugins. Under `--yes` an update applies only when the license, what it adds and what it needs are unchanged.
- `mca uninstall` removes what plugins added. Your settings files (`~/.config/mca/<plugin>.json`, on Windows `%APPDATA%\mca\<plugin>.json`) stay.

The contracts are in [docs/plugins.md](docs/plugins.md).

## Trackers

A tracker plugin connects the workspace to Linear or GitHub Issues. Add one with `mca plugins`. Without one, `/mca-issues`, `/mca-issue` and `/mca-start` say that none is set up, and the other commands say nothing about a tracker.

- **Ticket first.** `/mca-ship` takes the issue ID from the branch name (`<type>/<id>-<slug>`) or asks you. After the pull request is open it links it, comments and moves the issue to in review, never to done.
- `/mca-draft` only links the pull request. `/mca-checkpoint` writes one progress comment, edited in place, when the branch name carries an ID.
- `/mca-park`, `/mca-review` and `/mca-recap` write to the tracker only when you switch that on (`tracker.*`, see [Configuration](#configuration)).
- **Staging.** A write that cannot be sent (offline, signed out, no permission, plan limit, provider error) waits in `.agents/state/tracker/pending/`, and a new session says how many wait.
- **Sending.** `/mca-issues pending` lists them and `/mca-issues send` sends them; `/mca-good-morning` sends them too. An entry marked as needing you is sent only after you have seen it and agreed.

## Platforms

- CI runs the tests on macOS only. Linux and Windows are supported by the code but are not tested in CI.
- Windows uses copies instead of links in the workspace, and the engine's `current` pointer is a junction, so no Developer Mode or elevated shell is needed. Windows is not part of CI. Antigravity on Windows is unverified.
- Third-party skills reach Claude Code through `.claude/skills/`: a link, or a copy on Windows, with `--copy` or with `links.mode: "copy"`.
- `install.sh` is POSIX `sh` and needs a POSIX shell. On Windows use the npx line, or paste the INSTALL.md line into an agent.

## Reference

### Commands

`mca` is the installer CLI. Once it is on your PATH (say yes at the end of `init`, or run `path on`), type `mca <command>` anywhere. Until then run it with the npx line from [Quick start](#quick-start) (add the command after the tag), or with `node <engine>/current/bin/mca.mjs <command>`, the line `init` prints. The table lists the commands by name.

| Command                                                                                                                                             | Does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| --------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mca init`                                                                                                                                          | Install or refresh the workspace. Flags: `--dry-run`, `--yes`, `--copy`, `--harness`, `--engine`, `--workspace`, `--allow-few-repos`, `--no-third-party`, `--force`, `--trust-kit-json`, `--permissions on\|off`, `--no-permissions`, `--allow-scripts <skill,...>`, `--statusline on\|off`. Offers plugins after the plan: `--plugins <a,b>` installs exactly those, `--no-plugins` skips the search, `--yes` installs the recommended ones of the organization; also `--trust-plugin` and `--plugin-config`                                                                                                                                                                                                 |
| `mca upgrade [--rollback [--yes]] [--force]`                                                                                                        | Move the engine to this release and re-sync workspaces; `--rollback` names the target version and asks first. A copied `.agents/core` you edited that lacks the CLI the new hooks call stops that workspace (exit 1, nothing changed); undo the edit or rerun with `--force`, which moves it to `.agents/.removed/<stamp>/` and installs the new core. Rolling back to a release before 0.2.3 removes the kit's allow rules from `.claude/settings.json`. Prints the "What's new" lines of every release between the workspace's old version and the new one, once per workspace                                                                                                                              |
| `mca update [--all] [--yes] [--force] [--allow-scripts <skill,...>] [--plugins <a,b>\|--no-plugins] [--trust-plugin] [--plugin-config <p>.<k>=<v>]` | Upgrade the engine, re-sync workspaces, update the skills of this workspace (`--all`: every workspace) and offer new default and stack skills. In a terminal, skill updates and new skills are one checkbox list, then one `[Y/n]` (without single-key input: `[y/N/a]` questions); asks about permissions while unanswered, and once about the status line (`--statusline on\|off` answers it); installs or removes impeccable's program to match the consent answer. `--scripts-only` with `--allow-scripts` only turns on the named helper scripts, with no upgrade, offers or other questions. Offline, it updates the engine and skips the skill checks. Prints the same "What's new" lines as `upgrade` |
| `mca uninstall`                                                                                                                                     | Remove the kit from the workspace. Flags: `--yes`, `--force`, `--purge`, `--remove-engine`, `--engine`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `mca status`                                                                                                                                        | Workspace, engine, version, harnesses, links                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `mca doctor`                                                                                                                                        | Health checks, one line each; `default-skills` and `stack-skills` warn when a skill is not installed, and say so when its folder exists but the kit did not install it (run `mca update`, move it aside, or `mca skills remove <name>`). The ids are in [Doctor checks](#doctor-checks)                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `mca path [on\|off]`                                                                                                                                | Add `mca` to your PATH, take it off again, or show which engine it runs. `init --path on\|off` answers the same without a question                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `mca connectors [list\|on\|off <name>]`                                                                                                             | Toggle MCP connectors                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `mca skills list\|add\|update\|remove`                                                                                                              | Manage third-party skills. In a terminal, `update` with no name shows updates and new skills on one checkbox list, and `add` with no name offers the new default and stack skills. `remove <name>` also works on a catalog skill that is not installed: it turns the offer off for the workspace. Where there is no list, `update` takes `a` like `mca update`. Flags: `--yes`, `--force` (overwrite local edits)                                                                                                                                                                                                                                                                                             |
| `mca plugin add\|remove\|list\|update\|search`                                                                                                      | Installs, removes, lists, updates and searches plugins; compiles roles, rules, skills and connectors; asks before installing (`--yes`, `--trust-plugin`). A plugin's hooks, commands and local servers run on your computer as you, without a sandbox. See [plugins](docs/plugins.md).                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `mca plugins`                                                                                                                                       | In a terminal: one list of installed and available plugins; tick to add, untick to remove, one `[Y/n]`, then each plugin's consent and requirements                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `mca permissions [show [--antigravity] \| on \| off]`                                                                                               | `show` (the default) lists the allow rules the kit added, the ones you removed and how many of your own there are; `--antigravity` also prints the rules for Antigravity's settings. `on` and `off` write `permissions.defaults` in `kit.json` and re-sync. See [Permissions](#permissions)                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `mca settings [<name> [<value>]] [--repo <name>] [--skill <name>]`                                                                                  | Change settings without editing `kit.json`. Bare, it lists them with today's values. Names: `pr-base` (per repo, picked from the remote's branches), `reviewers`, `labels`, `notify`, `permissions`, `statusline`, `helpers`, `repos`, `max-agents` (agents at once in a swarm, 2 to 16). Only in your own terminal: an agent session is refused. It changes nothing while the folder has settings `mca init` has not reviewed                                                                                                                                                                                                                                                                                |

Terminal output is described in [CLI output](#cli-output).

`node .agents/core/bin/mca.mjs` is the in-workspace tool. Any other `mca` command is forwarded to the engine's current copy of it, never to the workspace path. The push guard reads the command line only: it does not follow git aliases or a persistent `git config remote.<name>.push`.

| Command                                                                                                       | Does                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mca.mjs sync`                                                                                                | Compile roles and rules into `AGENTS.md`, `CLAUDE.md` and the generated agents                                                                                                                                                                                                                                                                             |
| `mca.mjs doctor`                                                                                              | Workspace health checks, same lines as `mca doctor` minus the engine-only ones                                                                                                                                                                                                                                                                             |
| `mca.mjs hook --harness <id> --event <name>`                                                                  | Run the hook gates for one harness event (wired into the generated settings)                                                                                                                                                                                                                                                                               |
| `mca.mjs gate comments --diff <repo> [base]`                                                                  | List the comments and casts a branch adds in `<repo>`                                                                                                                                                                                                                                                                                                      |
| `mca.mjs report check <file\|folder>`                                                                         | Prove a rendered report page needs no network (`<path>:<line> <rule>` per problem)                                                                                                                                                                                                                                                                         |
| `mca.mjs report open <file>`                                                                                  | Open a report page in the default browser and print its `file://` link                                                                                                                                                                                                                                                                                     |
| `mca.mjs report embed <image>`                                                                                | Print an image from the workspace as a `data:` URI for a report page                                                                                                                                                                                                                                                                                       |
| `mca.mjs report inline <file>`                                                                                | Replace every `embed:<path>` image source in a report page with its `data:` URI                                                                                                                                                                                                                                                                            |
| `mca.mjs report pdf <page.html> [--paper a4\|a3\|letter]`                                                     | Print a checked report page to a PDF next to it with an installed Chrome, Chromium or Edge, offline. Also `--landscape`, `--margin <mm>`, `--browser <absolute path>`                                                                                                                                                                                      |
| `mca.mjs capture <url\|file> --sizes <w,…> --screen <name> --state <name> --phase before\|after`              | Viewport screenshots of a loopback app, a checked report page or a workspace HTML file into `.agents/state/references/`, also hovered or focused (`--hover`, `--focus`); needs `--topic <t> --round <n>` or `--out <dir>` ([arguments](docs/contracts.md#8a-reports))                                                                                      |
| `mca.mjs memory add\|update\|supersede\|list\|rebuild`                                                        | Read and write the shared notes in `.agents/memory/`                                                                                                                                                                                                                                                                                                       |
| `mca.mjs consent <impeccable\|design-taste-frontend> [allow\|refuse\|clear] [--workspace <dir>]`              | With no action, print the owner's answer for that skill: `allowed`, `refused` or `missing`. `allow`, `refuse` and `clear` write it, only from your own terminal, never in a session that carries an agent marker (stdin and stdout must be a TTY) after you type `yes`                                                                                     |
| `mca.mjs impeccable <verb>`                                                                                   | Run impeccable's program through the kit wrapper; verbs `context`, `detect`, `signals`, `surface-brief`. Exit 0 or the launcher's own code, 1 refused or failed, 2 usage, 3 blocked (the output tried to save or send data)                                                                                                                                |
| `mca.mjs see-ya list\|take <number\|slug> [--workspace <dir>]`                                                | `list` prints the resume pile, newest first. `take` moves one brief to `see-ya/taken/` and prints its new path; it takes a number or an exact listed slug only and exits 1 when none matches                                                                                                                                                               |
| `mca.mjs park list [--workspace <dir>]`                                                                       | Print the parked ideas of every topic's `next-paths.md`, newest first: `<date> <topic> #<n>: <idea> [<release>]`. At most 20 lines, then `and <n> more`                                                                                                                                                                                                    |
| `mca.mjs asked <checkpoint\|push\|ship\|draft\|send> [--repo <name>] [--json] [--workspace <dir>]`            | Show your own recent words about that action, newest first. Prints `ok`, `refuse` or `warn`; exit 1 on `refuse`, 2 on a bad intent. `--done` marks the yes as used. `warn` means `gates.ownerAsk` is off                                                                                                                                                   |
| `mca.mjs reviewed start\|record\|check <repo> [--snapshot <id>] [--open <n>] [--committed] [--base <branch>]` | Keep which content of a repo was reviewed, outside the repo. `check` exits 1 when a file is not reviewed or a must-fix is open.                                                                                                                                                                                                                            |
| `mca.mjs cost [--json]`                                                                                       | Print what this chat used, by the lead and by each subagent, as tokens and an API-equivalent cost, then this chat's share of your local usage (with figures saved by `statusline`, an estimate of its part of your account limits). Needs a Claude Code session id; without one it exits 1 and says so                                                     |
| `mca.mjs statusline [--pass]`                                                                                 | Claude Code status line (`mca init --statusline on` sets it up): saves your account's session and weekly used % for `/mca-cost` and prints them. Already have a status line? Keep it behind a pipe: `node <engine>/current/payload/core/bin/mca.mjs statusline --pass \| <your command>`                                                                   |
| `mca.mjs git check <repo> --for checkpoint\|draft\|ship\|push [--base <branch>] [--on <branch>]`              | Read-only checks before a git step: `branch`, `base`, `in-progress`, `remote`, `files`, `secrets`, `size`, `comments`, `messages`, `base-behind`. Prints `ok`, `warn` or `refuse` per check; exit 1 on any `refuse`. It never commits, pushes or calls `gh`                                                                                                |
| `mca.mjs git check <repo> --for commit --message-file <file>`                                                 | Check one commit message against the repo's rules (see [Commit messages](#commit-messages)); exit 1 on a `refuse commit` line                                                                                                                                                                                                                              |
| `mca.mjs git redact <file>`                                                                                   | Print a file from inside the workspace (at most 64 KiB, 200 lines of 200 characters) with every line that looks like a secret withheld. Used before a failing check goes into a PR body                                                                                                                                                                    |
| `mca.mjs plugin <name> <command>`                                                                             | Runs a command of an installed plugin, such as `setup` or `test`, with your terminal attached                                                                                                                                                                                                                                                              |
| `mca.mjs plugin-hook --plugin <p> --hook <id>`                                                                | The command of every plugin hook entry; you do not run it yourself                                                                                                                                                                                                                                                                                         |
| `mca.mjs provide <tracker\|notify> <job> [--in <file>\|-] [--result <file>]`                                  | Run one job of an installed plugin provider ([contract](docs/plugins.md#provides)); with none installed it prints `no <kind> provider; skipped`                                                                                                                                                                                                            |
| `mca.mjs guard diff [--base <tag\|version>]`, `guard fuzz [--seed <n>] [--count <n>]`                         | Prove the guard is not weaker than an older release: `diff` replays the shipped corpus and seeded commands through both guards and prints `diff: <n> cases, <k> weaker`; `fuzz` runs seeded commands in every POSIX shell on the machine and prints `fuzz: <n> cases in <shells>, <k> findings`. Details go to a log; exit 1 on a weaker case or a finding |
| `mca.mjs test-slot -- <command...>`                                                                           | Run one test command at a time per workspace across sessions                                                                                                                                                                                                                                                                                               |
| `mca.mjs lane open\|land\|drop\|list`                                                                         | Scratch clones for parallel builders: `open <repo> <lane>` (copies `.env*` files and installs dependencies; `--no-install` skips that), `land` into the main checkout uncommitted (`--touches <glob>...` limits the paths), `drop`, `list`                                                                                                                 |
| `mca.mjs swarm start\|check <topic>`                                                                          | The file lists of a swarm: `start` refuses parts that share a file, `check` lists what changed per part and fails on a file on no list or a moved branch or commit                                                                                                                                                                                         |

### Slash commands

On Claude Code every skill is a slash command: type `/mca-<name>` and its arguments in the message box. On Antigravity type the same text in the message box, or name the skill. The kit reads the text of your message on both harnesses.

**Owner commands.** These twelve are yours to start. Ask in your own words and the assistant runs the right one; the slash command is an option.

| Command             | What it does                                                                                                                                                                   | Arguments                                               | Claude Code                                              | Antigravity                                                       |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------- | -------------------------------------------------------- | ----------------------------------------------------------------- |
| `/mca-handoff`      | Writes a resume brief so a second chat can continue while this one keeps running. Stops nothing and adds nothing to the resume pile. The brief goes to `state/see-ya/handoff/` | `[slug]`                                                | Type `/mca-handoff [slug]`                               | Type it, or name the skill                                        |
| `/mca-cost`         | Shows what this chat used, by the lead and by each subagent, as tokens and an API-equivalent cost, plus this chat's share of your local usage                                  | none                                                    | Type `/mca-cost`                                         | Not available: Antigravity keeps no usage record the kit can read |
| `/mca-park`         | Adds one row to a topic's `next-paths.md` so an idea is not lost. Starts no work and changes no plan. With `tracker.parkIssues` on, also creates an issue                      | `[<topic>:] <idea>`                                     | Type `/mca-park [<topic>:] <idea>`                       | Type it, or name the skill                                        |
| `/mca-stop`         | Stops every running subagent and background job of this chat and marks their checklist rows `stopped`. The chat stays open and nothing goes to the resume pile                 | none                                                    | Type `/mca-stop`                                         | Type it, or name the skill                                        |
| `/mca-see-ya`       | End-of-day save: stops running work, updates the topic's progress files and puts a resume brief on the pile. Plain words: "see ya", "pause for today", "write a resume brief"  | `[name]`                                                | Type `/mca-see-ya [name]` or say the words               | Type it, say the words, or name the skill                         |
| `/mca-good-morning` | Lists the resume pile and the parked ideas, takes the brief you pick off the pile and resumes from it. Also sends waiting tracker updates. Plain words: "good morning"         | `[number\|slug]`                                        | Type `/mca-good-morning [number\|slug]` or say the words | Type it, say the words, or name the skill                         |
| `/mca-status`       | Shows a topic's status board from its checklist: done, left, your calls and the next step. Reads files only                                                                    | `[topic]`                                               | Type `/mca-status [topic]`                               | Type it, or name the skill                                        |
| `/mca-my-turn`      | Lists what waits on you across topics: open questions, tests you owe, findings that need a call and parked ideas                                                               | none                                                    | Type `/mca-my-turn`                                      | Type it, or name the skill                                        |
| `/mca-recap`        | Recaps what finished or shipped today or in the last seven days, from checklists, commits and tags                                                                             | `[day\|week]`                                           | Type `/mca-recap [day\|week]`                            | Type it, or name the skill                                        |
| `/mca-issues`       | Lists tracker issues, shows the updates waiting to be sent and sends them. Needs a tracker plugin                                                                              | `[mine\|cycle\|project <name>\|pending\|send [n\|all]]` | Type `/mca-issues`                                       | Type it, or name the skill                                        |
| `/mca-issue`        | Shows one tracker issue with its comments, or creates one. Needs a tracker plugin                                                                                              | `<id>` or `new "<title>"`                               | Type `/mca-issue <id>`                                   | Type it, or name the skill                                        |
| `/mca-start`        | Starts work on a tracker issue: moves it to in progress, offers a branch and plans it. Needs a tracker plugin                                                                  | `<id> [repo]`                                           | Type `/mca-start <id>`                                   | Type it, or name the skill                                        |

**Workflow commands.** Who starts them is in the third column.

| Command               | Who              | What it does                                                                                                                                                                                                                  | Arguments                     | Plain words                                              | Claude Code                                            | Antigravity                               |
| --------------------- | ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- | -------------------------------------------------------- | ------------------------------------------------------ | ----------------------------------------- |
| `/mca-checkpoint`     | you              | Saves the step in progress as one local commit. Nothing is pushed and no pull request opens. With a tracker, comments progress on the issue                                                                                   | `[repo]`                      | "checkpoint", "make a checkpoint", "commit this locally" | Type `/mca-checkpoint [repo]`                          | Type it, say the words, or name the skill |
| `/mca-draft`          | you              | Commits, pushes and opens a draft pull request before your test, even when checks fail; failing checks are listed in the PR and no reviewer is requested                                                                      | `[repo...]`                   | "make a draft", "open a draft", "draft pr"               | Type `/mca-draft [repo...]`                            | Type it, say the words, or name the skill |
| `/mca-ship`           | you              | After your test: gate, commit, push and open the pull request. A red gate refuses. A repo in `rules.git.directBranchRepos` is pushed to its branch with no PR. With a tracker, links, comments and moves the issue            | `[repo...]`                   | "ship it", "push it", "commit and push"                  | Type `/mca-ship [repo...]`                             | Type it, say the words, or name the skill |
| `/mca-plan`           | you or the agent | Plans a requirement before any product code, then waits for your approval                                                                                                                                                     | the requirement               | none                                                     | Type `/mca-plan <requirement>`                         | Type it, or name the skill                |
| `/mca-review`         | you or the agent | Reviews a finished change in at most two rounds                                                                                                                                                                               | none                          | none                                                     | Type `/mca-review`                                     | Type it, or name the skill                |
| `/mca-review-motion`  | you or the agent | Reviews animation in a change                                                                                                                                                                                                 | none                          | none                                                     | Type `/mca-review-motion`                              | Type it, or name the skill                |
| `/mca-security`       | you or the agent | Runs a security pass on the current change and records the findings. Fixes nothing                                                                                                                                            | none                          | none                                                     | Type `/mca-security`                                   | Type it, or name the skill                |
| `/mca-build`          | you or the agent | Takes one step of an approved plan through build, review and the repo's gate, then stops for your test                                                                                                                        | `<plan> <step>`               | none                                                     | Type `/mca-build <plan> <step>`                        | Type it, or name the skill                |
| `/mca-swarm-it`       | you              | Runs several agents at once on parts that share no files, in your normal checkout, with one review and one full check at the end. At most `rules.workflow.maxAgents` (4) at once; `mca settings max-agents <2-16>` changes it | `[task\|plan] [with <n>]`     | "swarm it", "swarm it with 6"                            | Type `/mca-swarm-it [task] [with <n>]`                 | Say the words, type it or name the skill  |
| `/mca-fix`            | you or the agent | Fixes open review findings in one pass and re-checks them; with no IDs, every open must-fix and should-fix                                                                                                                    | `[<ID>...]`                   | none                                                     | Type `/mca-fix [<ID>...]`                              | Type it, or name the skill                |
| `/mca-test`           | you or the agent | Runs the target repo's own validation, one run at a time                                                                                                                                                                      | none                          | none                                                     | Type `/mca-test`                                       | Type it, or name the skill                |
| `/mca-explore`        | you or the agent | Cheap read-only lookups: where something lives, which files a change touches                                                                                                                                                  | the question                  | none                                                     | Type `/mca-explore <question>`                         | Type it, or name the skill                |
| `/mca-memory`         | you or the agent | Reads and writes the shared workspace notes                                                                                                                                                                                   | none                          | none                                                     | Type `/mca-memory`                                     | Type it, or name the skill                |
| `/mca-human-plan`     | you or the agent | Writes the plain-language mirror of a plan under `state/human-plan/<topic>/`                                                                                                                                                  | `[topic]`                     | none                                                     | Type `/mca-human-plan [topic]`                         | Type it, or name the skill                |
| `/mca-markup`         | you or the agent | Turns marked-up screenshots into a numbered change table                                                                                                                                                                      | the batch                     | "markup", "fix these"                                    | Type `/mca-markup`                                     | Type it, or name the skill                |
| `/mca-accessibility`  | you or the agent | Audits a screen or component against WCAG 2.2 AA                                                                                                                                                                              | the target                    | none                                                     | Type `/mca-accessibility <target>`                     | Type it, or name the skill                |
| `/mca-visual-qa`      | you or the agent | Checks a UI change on the running app                                                                                                                                                                                         | none                          | none                                                     | Type `/mca-visual-qa`                                  | Type it, or name the skill                |
| `/mca-improve-design` | you or the agent | Improves the look of a screen, component or theme in numbered rounds                                                                                                                                                          | `<target>, <what to improve>` | none                                                     | Type `/mca-improve-design <target>, <what to improve>` | Type it, or name the skill                |
| `/mca-tweak`          | you or the agent | Makes a small look-only change itself, with one quick check                                                                                                                                                                   | the change                    | "a bit smaller", "more space"                            | Type `/mca-tweak <change>`                             | Say the words, type it or name the skill  |
| `/mca-report`         | you or the agent | Turns a plan, brief or findings list into one offline HTML page                                                                                                                                                               | the source                    | none                                                     | Type `/mca-report`                                     | Type it, or name the skill                |
| `/mca-setup`          | you or the agent | Installs or repairs the kit in a workspace                                                                                                                                                                                    | none                          | none                                                     | Type `/mca-setup`                                      | Type it, or name the skill                |
| `/mca-doctor`         | you or the agent | Checks the kit install and fixes what is safe with your OK                                                                                                                                                                    | none                          | none                                                     | Type `/mca-doctor`                                     | Type it, or name the skill                |

- You do not have to type any command. Every kit skill can be started by your plain words; no kit skill carries `disable-model-invocation`. Reading and the workspace's own notes (status, recap, my-turn, cost, park, stop, handoff, start, listing and reading issues) need no check.
- A commit, a push, a pull request and anything sent to a tracker need your own words. The `ownerAsk` hook keeps your own short sentences that name such an action, hold back or are a bare yes, and on Claude Code your pick in the assistant's question tool with the question shown. Before acting, the skill runs `mca.mjs asked <name>`, reads those words and asks one yes or no question when in doubt. A subagent's result, a tool output, a scheduled prompt or a pasted block never counts.
- `asked` itself refuses only on plain facts: nothing was written, the yes was used, it is older than 24 hours, or your newest words clearly say no or wait. A bare "yes" counts only while it is your latest message. Add your own words for `checkpoint`, `draft` and `ship` with `rules.git.askPhrases` (see [Configuration](#configuration)).
- The record lives in the hooks folder under your temp folder (`asked/`), per session and workspace. It is a check against the agent's own mistakes, not a wall: an agent that can write to that folder or run the hook itself can forge it. See [SECURITY.md](SECURITY.md).
- `/mca-cost` prices the tokens with `model-prices.json`, dated by its `asOf` field (the output says `prices as of <date>`); a model not in the table shows `?` and tokens only. Add or override a model with `costs.prices`. Claude Code gives the usage limit percentages only to a status line. With `mca.mjs statusline` set up, `This chat:` estimates this chat's part of each limit: its share of the usage found in your local transcripts × your account's used %. A window past its reset is ignored; without fresh figures the line shows only the local share (the current 5-hour window and the last 7 days), and the real limit needs `/usage`. Other devices and claude.ai also count toward your limits.
- Say "commit it on main" or "push to main" and the agent works there, in any repo. When you do not say where and the repo is on main, it asks once: there, or a new branch. Nothing to type in a console.
- A repo listed in `rules.git.directBranchRepos` ships straight to its current branch with `/mca-ship`, with no pull request. `/mca-draft` there makes a local commit only.

### Your own commands

A skill of your own becomes a command the same way the kit's do. Put it in a folder with a `SKILL.md`:

| Harness     | Workspace                        | Every workspace                           |
| ----------- | -------------------------------- | ----------------------------------------- |
| Claude Code | `.claude/skills/<name>/SKILL.md` | `~/.claude/skills/<name>/SKILL.md`        |
| Antigravity | `.agents/skills/<name>/SKILL.md` | `~/.gemini/config/skills/<name>/SKILL.md` |

To serve both harnesses from one copy, put it in `.agents/skills/<name>/` and link `.claude/skills/<name>` to `../../.agents/skills/<name>`, as the kit does for its own. Do not start a name with `mca-` (the kit's prefix). A skill from another repository: `mca skills add <owner>/<repo>[/<path>]` (pinned to a commit, recorded, removed with `mca skills remove <name>`).

The kit never touches a skill folder it did not install:

- `listSkillNames` and `linkSpecs` (`src/installer/links.mjs`) build links only for the shipped folders that start with `mca-`.
- The retire loop in `src/installer/apply.mjs` removes only entries the lock records under `.agents/skills/mca-*` or `.claude/skills/mca-*` that the release no longer ships. A folder the lock does not record is never in its list.
- `installFetched` (`src/installer/skills.mjs`) skips an unrecorded folder with the same name as a third-party skill unless its files equal the pinned ones exactly; `removeInstalled` acts only on the files the lock records for that skill.
- `mca uninstall` (`src/installer/uninstall.mjs`) removes only the third-party skills the lock records.
- The guard's read-only list names `.agents/skills/mca-*/**` only (`gates.guard.readOnlyPaths`), so an agent can edit your own skills.

Claude Code reads a skill's frontmatter key `disable-model-invocation: true` to keep the agent from starting a skill. No kit skill sets it.

### Commit messages

Commit messages follow the repo. The rules come from, in this order:

1. The repo's own commitlint config, strictly: the `commitlint` key in `package.json`, `.commitlintrc`, `.commitlintrc.json|yaml|yml|js|cjs|mjs|ts|cts`, or `commitlint.config.js|cjs|mjs|ts|cts|mts`.
2. Without one, the kit's template `.agents/core/templates/commitlint.json` (conventional commit types, header and body lines of at most 100 characters) plus your `rules.git.commitRules` overlay in `kit.json`. The template applies while `rules.git.conventionalCommits` is on.
3. Always, while `rules.git.noAiAttribution` is on: no `Co-Authored-By` trailer or "Generated with" line that names an AI tool.

`/mca-checkpoint`, `/mca-draft`, `/mca-ship` and every plain `git commit` an agent runs follow them. The `commitMessage` gate checks every `git commit` in a shell call (Claude Code Bash and PowerShell, Antigravity `run_command`) after the guard has judged it:

- **Blocks** a message that breaks a rule set to error, or that credits an AI tool. The reason names the rule and a fixed example.
- **Warns** on a rule set to warning.
- **Asks** when it cannot read the message: it comes from standard input, from a value built at run time, from an editor, or from an older commit (`-C`, `-c`); `-m` and `-F` are both given; a PowerShell here-string; the command is too long or is not checked within about 4 seconds; the template is unreadable. It also asks when the repo's config is code (a `.js` or `.ts` file, or a config it cannot follow) and no executable `commit-msg` hook is installed, because the gate never runs repo code. With a `commit-msg` hook installed the repo enforces its own rules.

Check a message before you commit it:

```sh
node .agents/core/bin/mca.mjs git check <repo> --for commit --message-file <file>
```

For a static config or the template it reads the rules itself. For a code config it runs the repo's own `node_modules/@commitlint/cli/cli.js` (20 seconds, no shell); when commitlint is not installed it warns. Exit 1 on a `refuse commit` line.

Turn the gate off with `gates.commitMessage.enabled: false` or `MCA_SKIP_COMMIT_MESSAGE=1`. A folder `kit.json` that turns it off, or sets `rules.git.commitRules`, is reviewed as a change that weakens a check.

### Configuration

`.agents/kit.json` is written once and never overwritten. Unknown keys are kept. In your own terminal, `mca settings` changes `pr-base`, `reviewers`, `labels`, `notify`, `permissions`, `statusline`, `helpers`, `repos` and `max-agents`. Edit the other keys by hand, then run `node .agents/core/bin/mca.mjs sync`.

| Key                           | What it controls                                                                                                                                                                                                                                                 |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `harnesses`                   | which harnesses get generated files                                                                                                                                                                                                                              |
| `tiers`, `efforts`            | model and effort per role tier, per harness (Antigravity has no effort)                                                                                                                                                                                          |
| `tools`                       | concrete tool names per abstract tool                                                                                                                                                                                                                            |
| `budget`                      | size limit of the `AGENTS.md` block                                                                                                                                                                                                                              |
| `rules`                       | workflow lanes, agents at once in a swarm (`rules.workflow.maxAgents`), human-plan mirror, React standards, git rules, memory                                                                                                                                    |
| `rules.git.pr`                | `reviewers`, `labels` (logins and labels for a ship), `base`, `baseByRepo` (repo folder to branch), `template` (a PR template path inside the repo)                                                                                                              |
| `rules.git.directBranchRepos` | repo folder names that may commit and push straight to their current branch, protected or base included (never forced). Empty by default; in any other repo saying "commit it on main" is enough, and without those words the agent asks: there, or a new branch |
| `rules.git.askPhrases`        | extra plain words per command: `checkpoint`, `draft`, `ship` (up to 20 each, up to 6 words)                                                                                                                                                                      |
| `rules.git.commitRules`       | commitlint-style rules laid over the kit's template, for example `"header-max-length": [2, "always", 72]`                                                                                                                                                        |
| `costs.prices`                | per model id, USD per million tokens (all five of `input`, `output`, `cacheRead`, `cacheWrite5m`, `cacheWrite1h`, each 0 to 10000); overrides the shipped price table for `/mca-cost`                                                                            |
| `replyShape`                  | the plain-language reply rule                                                                                                                                                                                                                                    |
| `gates`                       | plan, comments, guard, helpers, memory, notify, idle-chat, placement, checklist, ownerAsk, commitMessage, diagrams                                                                                                                                               |
| `plugins.providers`           | which plugin serves `tracker` or `notify` when two provide one; `mca plugins` asks once                                                                                                                                                                          |
| `tracker.parkIssues`          | `true`: a parked idea also becomes an issue                                                                                                                                                                                                                      |
| `tracker.deferredIssues`      | `true`: a review finding you defer becomes an issue                                                                                                                                                                                                              |
| `tracker.recapUpdates`        | `true`: the weekly recap is also posted as a comment on an issue you name                                                                                                                                                                                        |
| `connectors`                  | MCP servers the workspace enables (browser one is off)                                                                                                                                                                                                           |
| `links`                       | `symlink` or `copy`                                                                                                                                                                                                                                              |
| `skills.thirdParty`           | auto-install on or off, extra catalog entries                                                                                                                                                                                                                    |
| `permissions`                 | `defaults`: `on` or `off`; absent means not answered yet                                                                                                                                                                                                         |

`gates.helpers` (skip: `MCA_SKIP_HELPERS=1`) lets a Claude subagent start only the read-only helpers its role file lists; the main thread is not affected, and on Antigravity the limit is instructions only. `gates.ownerAsk` (skip: `MCA_SKIP_OWNER_ASK=1`) records what you ask for, so a commit, push, pull request or tracker send can check it, and refuses a question to you that arrives with its answers filled in. Switched off, `mca.mjs asked` answers `warn` and each skill acts only when you asked for it in the chat. `gates.commitMessage` is described in [Commit messages](#commit-messages). A non-empty `rules.git.directBranchRepos`, any `rules.git.askPhrases` and `rules.git.commitRules` in a folder `kit.json` are reviewed as changes that weaken a gate. `gates.notify.enabled` set to `true`, `plugins.providers` and `tracker.*` are reviewed as settings that run a command.

`permissions.defaults` set to `on` lets the agent run a short list of read and check commands without asking, so the plan tags it `weakens a check`. See [Permissions](#permissions).

Checklist rows use nine status words: `todo`, `running`, `done` (proof), `waiting` (on what), `failed` (cause, fix), `skipped` (why, who said), `replaced` (by what), `stopped` (what it left) and `cancelled`. A stopped step stays open until it is resumed or cancelled. A waiting step is not done: the `Done:` line counts it on its own (`Done: 2 of 8, 1 waiting for you`). The checklist gate reminds only the chat that works on a checklist, and stays silent while that chat still has a background agent running.

Every key, its type and its default are in [docs/contracts.md](docs/contracts.md).

To change a role or a rule for one workspace, put a file in `.agents/overlay/roles/<name>.md` (replaces the core role) or `.agents/overlay/rules/*.md` (added after the core rules).

### Permissions

Claude Code asks before it runs most shell commands. The kit can add a short list of read and check commands, and the tools that search and open web pages, to `permissions.allow` in `.claude/settings.json`, so the agent uses them without asking. An open web address can carry text out: see the `WebFetch` line in [SECURITY.md](SECURITY.md). The kit asks once: at `init`, or at the next `mca update` while the answer is missing. The answer is stored as `permissions.defaults` in `kit.json`: `on`, `off`, or absent when not answered yet. The question is `[y/N]`.

- `mca init --permissions on|off` (or `--no-permissions`) answers it. `--permissions on` needs a terminal: outside one it exits 2 with `run it in your own terminal` and writes nothing. In a terminal, `--yes` with no stored answer is `on`. Outside a terminal, with or without `--yes`, it stays unanswered, the kit adds nothing and a note says `run mca permissions on in your own terminal`; `--permissions off` works anywhere. A `permissions.defaults: on` that came with the folder follows the same rule: with no terminal `init` removes it from `kit.json` (the answer stays unset) and prints the note; `--trust-kit-json` still trusts the rest of the folder.
- `mca permissions on|off` changes it later (`on` needs a terminal: outside one it exits 2 with `run mca permissions on in your own terminal`); `mca permissions show` lists what the kit added.
- The plan lists the rules by group, and per repo which scripts were left out and why.

| Group          | Added when                                                               | Rules                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| -------------- | ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `kit`          | always                                                                   | `node .agents/core/bin/mca.mjs doctor`, `... report check *`, `... git check *`, `... asked *`, `... reviewed *`, `... swarm *`, `... consent impeccable`                                                                                                                                                                                                                                                                                             |
| `web-search`   | always                                                                   | the `WebSearch` and `WebFetch` tools                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `github-read`  | a repo has a github.com remote                                           | `gh pr view\|list\|diff\|checks *`, `gh run view\|list *`, `gh issue view\|list *`, `gh repo view *`                                                                                                                                                                                                                                                                                                                                                  |
| `phone-view`   | the `frame-trace` plugin is installed                                    | `adb devices`, `adb devices -l` and the plugin's viewing tools (`record`, `framediff`, `sheet`, `vcrops`, `strip`, `thumbtrace`, `boxes`, `prog`). No `adb shell`, no taps, typing, installs or settings. The rules leave when the plugin is removed                                                                                                                                                                                                  |
| `gate-scripts` | a repo has a `packageManager` field or a pnpm, npm, yarn or bun lockfile | the scripts `lint`, `format:check`, `typecheck`, `type-check`, `check-types`, `test`, `test:unit`, `validate` and `knip` that the repo defines: `<pm> run <s>` and `<pm> run <s> *` for pnpm, yarn and bun; exactly `npm run <s>` and `npm test` for npm (no wildcard: npm takes `--prefix` and `--script-shell`). Only pnpm refuses a same-name bin when the script is missing; `yarn run` and `bun run` may fall back to a bin or file of that name |
| `ecosystems`   | a repo has `pyproject.toml`, `go.mod` or `Cargo.toml`                    | exact commands only: `pytest`, `python -m pytest`, `ruff check`, `ruff format --check`, `mypy .`; `go test ./...`, `go vet ./...`; `cargo test`, `cargo check`, `cargo clippy`, `cargo fmt --check`                                                                                                                                                                                                                                                   |

A script is left out when its body, or a script it calls (up to 5 deep), holds a word such as `push`, `publish`, `deploy`, `migrate`, `curl`, `docker`, `git`, `gh`, `ssh` or `sudo`, calls a runner such as `turbo`, `nx` or `concurrently`, or runs scripts in other packages. The full lists are in `payload/core/permissions.json`. Rules are per package manager: when one repo screens a script, the rule is dropped for every repo on that manager. On Windows each rule is also written as a `PowerShell(...)` rule. The kit never allows a bare `Bash`, an interpreter, `npx`, `git *` or `gh *`.

Undo it with `mca permissions off` or `mca uninstall`: both remove the rules the kit added and leave yours. A rule you delete by hand is never added again; `mca permissions show` lists it. One exception: a rollback to a release before 0.3.0 cannot keep that record for `WebFetch`; it says so, and a later upgrade allows it again. Claude Code applies project allow rules only after you accept its folder trust prompt for the workspace. Antigravity keeps its allow rules in its own settings, so the kit never writes them: `init`, `update` and `mca permissions show --antigravity` print the lines to add (`command(<prefix>)`, and `command(regex:...)` on Windows and for exact commands).

`mca doctor` reports `permissions` (on with the rule count and groups, off, not answered, a script that is now screened, a rule not in `settings.json` yet, or a Claude Code older than 2.1.295 while rules are on) and `guard-timeout`.

### Doctor checks

`mca doctor` lists every check and exits 1 when one fails. In a terminal it is a box with a mark per check; elsewhere it is one line per check (`OK`, `WARN` or `FAIL`). `node .agents/core/bin/mca.mjs doctor` runs the workspace checks only. Every id:

| Id                                                                                                                | Checks                                                                                                                                                                                                                                                                                                                                                                                                     |
| ----------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `engine`, `lock-signature`, `engine-drift`, `engine-vouched`, `engine-location`, `engine-permissions`, `registry` | the engine: version, signed lock, files against `MANIFEST.json`, code this release vouches for, its folder and who may write it, the workspace is registered with it (engine checks, `mca doctor` only)                                                                                                                                                                                                    |
| `inputs-sealed`                                                                                                   | the folder's own inputs were reviewed at the last `init`; otherwise hooks run guard-only until you run `mca init`                                                                                                                                                                                                                                                                                          |
| `workspace-version`, `core`, `links`, `generated`                                                                 | the workspace is on the engine's version, `.agents/core` is the engine's core, links and copies are in place, generated files match the lock                                                                                                                                                                                                                                                               |
| `agents-md`, `claude-import`, `budget`, `gemini-size`                                                             | `AGENTS.md` has its managed block and stays inside the byte budget; `CLAUDE.md` imports `@AGENTS.md`; `WARN` when `AGENTS.md` plus `GEMINI.md` pass 24 KB (Antigravity's limit)                                                                                                                                                                                                                            |
| `git`, `harnesses`, `harnesses-unsupported`                                                                       | the workspace is outside any git work tree; the enabled harnesses are found; `WARN` for a harness the kit does not support yet                                                                                                                                                                                                                                                                             |
| `hook-trust`                                                                                                      | `WARN` when hooks would run guard-only here because `MCA_ENGINE_HOME` is not in the harness's environment                                                                                                                                                                                                                                                                                                  |
| `third-party`                                                                                                     | `WARN` when a skill the lock records has lost its files (`mca skills add <name> --force`), when its Claude side is missing, or when its `.claude/skills` copy differs from the record; each warning names the command                                                                                                                                                                                      |
| `path-rules`                                                                                                      | path rules are compiled and current; a broken source fails                                                                                                                                                                                                                                                                                                                                                 |
| `plugins`                                                                                                         | with a plugin installed: `WARN` for a plugin that was not compiled, a skipped role or connector, or a dropped helper                                                                                                                                                                                                                                                                                       |
| `plugin-requires`                                                                                                 | with a plugin installed that has requirements: `WARN` for a missing setting, tool or sign-in, with its help line; sign-in checks run for 5 s and may go online                                                                                                                                                                                                                                             |
| `providers`                                                                                                       | with a plugin provider installed: which one serves `tracker` and `notify`; `WARN` when two serve one kind and none is picked, or the picked one is not installed                                                                                                                                                                                                                                           |
| `renamed`                                                                                                         | `WARN` for names left over from 0.2.x: an `agency-*` skill, a hook line that calls `agency.mjs`, an `agency-*` hook group, an `agency:` marker in `AGENTS.md` or `CLAUDE.md`, an overlay file that names an `/agency-*` command; `mca update` clears what the kit wrote; a permission rule or hook of your own is named by its position in the settings file, without its text, so you can edit it by hand |
| `hooks-claude`, `hooks-antigravity`                                                                               | the kit's hook entries are in `.claude/settings.json` and `.agents/hooks.json`                                                                                                                                                                                                                                                                                                                             |
| `auto-memory`, `memory`                                                                                           | Claude auto memory is off; the memory folder is healthy (index older than its entries, stale `.lock`)                                                                                                                                                                                                                                                                                                      |
| `connectors`, `connectors-outside`                                                                                | enabled connectors are wired and disabled ones are not listed; user-level connectors are reported only                                                                                                                                                                                                                                                                                                     |
| `claude-version`, `guard-timeout`                                                                                 | Claude Code is 2.1.139 or newer; the guard hook blocks on failure (`OK` when it does, or Claude Code is older than 2.1.295 and a timeout lets the call continue; `WARN` when Claude Code supports it and the entry lacks `onFailure: "block"`: run `mca update`)                                                                                                                                           |
| `lanes`                                                                                                           | Open lane count; `WARN` for a lane older than 7 days, unfinished, or whose base left the main history                                                                                                                                                                                                                                                                                                      |
| `report-pdf`                                                                                                      | Always `OK`: names the browser found for PDF export, or says none was found; the browser is not started                                                                                                                                                                                                                                                                                                    |
| `kit-skills`, `helper-map`                                                                                        | Shown only on a problem, as `WARN`: an `mca-*` skill folder the kit did not put there (no role loads it), or a helper list in `.agents/hooks.json` wider than the roles (run `mca sync`)                                                                                                                                                                                                                   |
| `antigravity-models`, `antigravity-role-names`, `antigravity-tools`                                               | with Antigravity enabled: a `tiers.antigravity` value outside `inherit`, `flash_lite`, `flash`, `pro` is a `FAIL` (`WARN` while it is still the 0.1.x default: `mca upgrade`); an overlay role with a reserved name is a `FAIL`; a `tools.antigravity` name the kit does not know is a `WARN`                                                                                                              |
| `default-skills`, `stack-skills`                                                                                  | `WARN` when a skill is not installed, and says so when its folder exists but the kit did not install it: run `mca update`, move it aside, or `mca skills remove <name>` (works even when the skill was never installed)                                                                                                                                                                                    |
| `skill-folders`                                                                                                   | `FAIL` when `.agents/skills`, or `.claude/skills` where Claude uses it, is a link: replace it with a real folder, then run `mca init`                                                                                                                                                                                                                                                                      |
| `permissions`                                                                                                     | `OK` off, or on with the rule count and groups; `WARN` for an absent answer, a script that is now screened, a rule not in `settings.json` yet, or a Claude Code older than 2.1.295 while rules are on                                                                                                                                                                                                      |
| `statusline`                                                                                                      | Claude Code only. `OK` on, declined or not set up, or changed since the kit wrote it; `WARN` when a status line in the workspace settings points at a kit core that is gone                                                                                                                                                                                                                                |
| `impeccable-program`, `design-taste-frontend-program`                                                             | consent and the installed program agree, and no hook is registered without consent, in `.agents/skills` and in `.claude/skills`; the warning says what to do                                                                                                                                                                                                                                               |

The rules for each check are in [docs/contracts.md](docs/contracts.md) section 15.

### Roles, skills and hooks

- **21 roles.** 10 are the core crew: `planner`, `explorer`, `researcher`, `doc-writer`, `report-writer`, `feature-engineer`, `devops-engineer`, `qa-engineer`, `code-reviewer`, `security-auditor`. 11 are add-ons: `web-checker`, `device-checker`, `api-engineer`, `db-engineer`, `ui-design-specialist`, `data-engineer`, `motion-reviewer`, `accessibility-auditor`, `copywriter`, `seo-specialist`, `data-ops-engineer`.
- **Helpers.** Some roles may start a read-only helper of their own: `planner` starts `explorer` and `researcher`, and `ui-design-specialist` starts `copywriter`. A helper starts no further agents. An overlay role can set `helperOf` to `ui-design-specialist`, `feature-engineer`, `doc-writer` or `report-writer`. On Claude Code a hook enforces the list: a subagent may start only the helpers of its role, and none when it has no list (`MCA_SKIP_HELPERS=1` or `gates.helpers.enabled: false` turns it off; see [SECURITY.md](SECURITY.md)). On Antigravity it is instructions only.
- **34 skills**, all prefixed `mca-`: `plan`, `review`, `review-motion`, `test`, `explore`, `checkpoint`, `draft`, `ship`, `memory`, `human-plan`, `markup`, `accessibility`, `visual-qa`, `improve-design`, `tweak`, `swarm-it`, `report`, `setup`, `doctor`, `see-ya`, `good-morning`, `handoff`, `cost`, `park`, `stop`, `security`, `build`, `fix`, `status`, `my-turn`, `recap`, `issues`, `issue`, `start`. The table in [Slash commands](#slash-commands) says what each does and who starts it. `see-ya` saves a chat at the end of the day: it stops running work, updates the topic's progress files and writes a short resume brief to the pile in `.agents/state/see-ya/`. `good-morning` lists the pile, takes the brief you pick off it and resumes from it in a fresh chat. `handoff` writes a brief for a second chat while this one keeps running, and `park` saves an idea to a topic's `next-paths.md`. `checkpoint` commits locally, `draft` opens a draft pull request, and `ship` pushes and opens the pull request after your test. `tweak` lets the chat make a small look-only change itself. `swarm-it` runs several agents at once on parts that share no files. `improve-design` runs a look-and-feel pass in numbered rounds: references, design skills by stack, before and after captures, a critique score, review, gate and your check. `report` also draws a `rounds` page that shows each round's captures side by side, and exports a page to PDF. The `report-writer` role runs it, on the cheap tier.
- **Rules**: workflow, coding standards, git, reply shape, memory.
- **Hooks** that enforce the hard rules: plan gate, comment gate, guard, commit-message gate, idle-chat guard, checklist gate, diagram check and the owner-ask record. The commit-message gate checks every `git commit` against the repo's commitlint rules or the kit's (see [Commit messages](#commit-messages)). The owner-ask record keeps the agent from committing, pushing or sending on its own idea (see [Slash commands](#slash-commands)). The idle-chat guard holds one prompt when a long chat has been idle past the cache window, so you choose between sending it, compacting, or a new chat. The checklist gate reminds at your next prompt when files changed but an open human-plan `CHECKLIST.md` was not updated; changed files alone never hold a turn, and files written by a shell command are not seen (`lane land` is). It holds the end of a turn once, while the checklist is unsaved this turn, when a subagent finished, you answered a question in the question tool, or you used a status word (`skip`, `skipped`, `ship`, `accept`, `approved`, `drop`, `cancel`, `pause`, `stop`, `done`, `replace`). It only warns when a `Done: n of m` line disagrees with the rows, or when rows are still open under a section that says released or shipped. The gate reads the session transcript's tool results and your last message for this, with a size cap and a time limit.

### The engine

The engine holds the roles, rules, skills and compiler. It lives once per machine, and every workspace links to it, so one `upgrade` updates them all.

| Order | Source                                       |
| ----- | -------------------------------------------- |
| 1     | `--engine <dir>`                             |
| 2     | env `MCA_ENGINE_HOME`                        |
| 3     | `~/Documents/Projects/.manguito-code-agency` |

`kit.json` alone never selects an engine other than the default: a custom engine must come from `--engine` or `MCA_ENGINE_HOME`, otherwise the command stops with `ENGINE_UNTRUSTED`. If the default's parent folder does not exist, the installer stops and asks for `--engine` or `MCA_ENGINE_HOME`. It never creates home folders. The engine keeps the last 3 versions for rollback.

### Workspace layout

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/diagrams/workspace-layout-dark.svg">
  <img src="docs/diagrams/workspace-layout-light.svg" alt="A workspace folder holds AGENTS.md, CLAUDE.md, .claude/ and one .agents/ folder with settings, links to the engine, overlay, generated agents, memory and state." width="808">
</picture>

<details>
<summary>Text version</summary>

```
my-workspace/                 (not a git repo)
  AGENTS.md  CLAUDE.md        (kit block inside, your text kept)
  .claude/agents/  .claude/skills/  .claude/settings.json
  .agents/
    kit.json                  your settings, written once
    kit.lock.json             what the kit wrote
    core/                     link to the engine
    skills/mca-*/          links to the engine
    overlay/rules/  overlay/roles/   your additions
    agents/                   generated Antigravity agents
    memory/                   shared notes
    state/
      plans/  plans/reference/
      human-plan/<topic>/
      reports/  docs/
      references/<topic>/
      scripts/
      swarm/                  file lists of a running swarm
      see-ya/                 resume pile, created by the first save
        handoff/              handoff briefs, never on the pile
      ship/<repo>/            commit message, PR title and body, written by the git skills
```

</details>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/diagrams/state-layout-dark.svg">
  <img src="docs/diagrams/state-layout-light.svg" alt="The state folder holds plans, human-plan topics, reports, docs, references, scripts, the swarm file lists, the see-ya resume pile with its handoff briefs, and the ship files per repo." width="628">
</picture>

<details>
<summary>Text version</summary>

```
state/
  plans/  plans/reference/
  human-plan/<topic>/
  reports/  docs/
  references/<topic>/
  scripts/
  swarm/                  file lists of a running swarm
  see-ya/                 resume pile, created by the first save
    handoff/              handoff briefs, never on the pile
  ship/<repo>/            commit message, PR title and body, written by the git skills
```

</details>

`state/` is read and written by every agent and both harnesses. `state/see-ya/<YYYY-MM-DD-HHMM>-<slug>.md` holds one saved chat each; a brief taken off the pile moves to `state/see-ya/taken/`. The folder is never seeded, and `upgrade` never touches it. `state/see-ya/handoff/<YYYY-MM-DD-HHMM>-<slug>.md` holds the briefs `/mca-handoff` writes; they are never on the pile and `/mca-good-morning` cannot take them. `state/ship/<repo>/` holds the files the checkpoint, draft and ship skills write per repo (`COMMIT_MSG`, `PR_TITLE`, `PR_BODY.md`, `CHECKS.txt`): messages and bodies reach git and `gh` only through files. One kebab-case topic name is used across plans, human-plan and references. Agents open only the files they are pointed to. `upgrade` and `uninstall` never touch `state/` or `memory/`.

Your repos are never written. Files the kit does not own are skipped and reported, never replaced. A second `init` with the same inputs changes nothing.

### Models on Antigravity

Antigravity accepts only the model aliases `inherit`, `flash_lite`, `flash` and `pro`. The kit writes `inherit` for the deep and standard roles, so they run on the model of your lead session (run the lead on Gemini 4 Neon), and `flash` for the six fast-tier roles (`explorer`, `researcher`, `doc-writer`, `report-writer`, `device-checker`, `web-checker`), which are the cheap ones. It writes no effort: Antigravity subagents follow the lead's effort. `planner` and `security-auditor` are also listed in the agent picker, so you can open one as its own session on another model: `agy --agent planner --model <id from agy models>` (Carbon, Claude Opus). An overlay role named `self`, `browser`, `research`, `deepagent` or `review-agent` is refused. `mca upgrade` moves a workspace that still has the 0.1.x tiers to this default and keeps any value you edited. `mca doctor` checks the models, the role names and the tool names. Details: [docs/contracts.md](docs/contracts.md) section 4.

### CLI output

In a terminal, `init` shows one box that sums up what it will do, asks once, then shows what was set up. `upgrade`, `update` and `skills` print numbered steps (`[2/2] Syncing <workspace>...`) with a spinner, and `init` and `status` open with a banner.

For a screen reader, set `MCA_PLAIN=1`. Each screen becomes numbered plain rows, with no redraw, no drawing and no spinner. Put it before the command:

```sh
MCA_PLAIN=1 npx -y github:manguito-code-agency/manguito-code-agency#v0.3.8 init
MCA_PLAIN=1 node <engine>/current/bin/mca.mjs status
```

Through `install.sh`, put it after the pipe: `curl -fsSL https://raw.githubusercontent.com/manguito-code-agency/manguito-code-agency/v0.3.8/install.sh | MCA_PLAIN=1 sh`. A variable written before `curl` does not reach the installer.

Colour is off when `NO_COLOR` is set to a non-empty value.

Outside a terminal (pipes, logs, CI) each step is one plain `[i/n] Label...` line, with no banner and no spinner. Old Windows consoles get an ASCII spinner and banner. See [docs/contracts.md](docs/contracts.md) section 16.

### Update behaviour

- With no network or no `git`, the engine and workspaces still update and the skill checks are skipped with a note.
- The step counter knows the engine step and every registered workspace up front; skill steps are added once the skills to check are known, so an `update` total can grow after the sync steps.
- If a folder with the name of a skill the kit would install already exists and the kit did not install it, `update` re-records it when it equals the pinned files exactly (it removes it, writes it again from the pinned files and records it); otherwise it skips it, names it, and tells you to move it aside or run `mca skills remove <name>` to keep yours.
- When the workspace `update` runs in did not sync, it says why: not registered with this engine, not a kit workspace, or the sync's own reason; the fix is `mca init` there.
- `mca upgrade` is the offline form: it never fetches skills, and it prints `New default skill <name>; run mca update there` (or `New skill for your stack <name>; ...`) when a workspace lacks one.
- `upgrade` and `update` print a "What's new" note per workspace for each release between its recorded version and the new one (the rows are in `src/installer/whats-new.mjs`); a workspace already on the release, a rollback and a fresh `init` print none.
- `mca upgrade --rollback` goes back one version; `update` has no rollback. Run it with the newer release's command, never with the older tag's. Below 0.3.0 it also takes out what plugins added; upgrading again brings it back.

## Develop and test

```sh
pnpm install
pnpm validate
```

`pnpm validate` runs eslint, the prettier check and the `node --test` suites. `pnpm genericity:history` must be clean before any push. CI runs lint and the tests on macOS only; the guard harness (`node scripts/guard-differential.mjs` and `node scripts/guard-fuzz.mjs`, see AGENTS.md) runs locally.

`pnpm release <X.Y.Z>` prepares a release in the working tree: it checks the repository, moves the version pins and writes draft notes. It never commits, tags or pushes; it prints those commands for you. Details: [AGENTS.md](AGENTS.md).

Installing a local checkout into your everyday engine replaces its lock key and clears its workspace list on every edit, because each edited build is a version no release vouches for. Point local checkouts at a separate engine instead:

```sh
export MCA_ENGINE_HOME=/path/to/dev-engine
node bin/mca.mjs init
```

See [AGENTS.md](AGENTS.md). Coming from a hand-made `.claude/` setup: [docs/UPGRADING-FROM-CLAUDE-AGENTS-SETUP.md](docs/UPGRADING-FROM-CLAUDE-AGENTS-SETUP.md).

## Credits

Third-party skills are never bundled. The kit keeps a catalog of exact commits. `diagram-design` is a default skill: it installs in every workspace; the others only where their stack is found. `mca update` offers the ones added in a later release. The dry run lists each one with its source and license first. Skip them with `--no-third-party`, or turn them off in `kit.json`.

| Skills                                                                                                                                                                                                 | Source                                                                                            | License    |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------- | ---------- |
| `review-animations`, `animation-performance`, `animate`, `animate-expo`, `gestures`, `emil-design-eng`, `improve-animations`, `ui-research`, `apple-design`, `choreograph`, `interrupt-ui`, `break-ui` | [emilkowalski/skills](https://github.com/emilkowalski/skills)                                     | MIT        |
| `impeccable`                                                                                                                                                                                           | [pbakaus/impeccable](https://github.com/pbakaus/impeccable)                                       | Apache-2.0 |
| `design-taste-frontend` (web only)                                                                                                                                                                     | [Leonxlnx/taste-skill](https://github.com/Leonxlnx/taste-skill)                                   | MIT        |
| `diagram-design` (bundles MIT icon sets and CC0 icon sets)                                                                                                                                             | [cathrynlavery/diagram-design](https://github.com/cathrynlavery/diagram-design)                   | MIT        |
| `vercel-react-native-skills`                                                                                                                                                                           | [vercel-labs/agent-skills](https://github.com/vercel-labs/agent-skills)                           | MIT        |
| `react-native-best-practices`                                                                                                                                                                          | [callstackincubator/agent-skills](https://github.com/callstackincubator/agent-skills)             | MIT        |
| `accessibility`, `seo`                                                                                                                                                                                 | [addyosmani/web-quality-skills](https://github.com/addyosmani/web-quality-skills)                 | MIT        |
| `kb-mobile-accessibility`                                                                                                                                                                              | [Community-Access/accessibility-agents](https://github.com/Community-Access/accessibility-agents) | MIT        |
| `ux-copy`                                                                                                                                                                                              | [anthropics/knowledge-work-plugins](https://github.com/anthropics/knowledge-work-plugins)         | Apache-2.0 |
| `copywriting`, `copy-editing`, `seo-audit`, `schema`                                                                                                                                                   | [coreyhaines31/marketingskills](https://github.com/coreyhaines31/marketingskills)                 | MIT        |

To opt out of a default or stack skill, run `mca skills remove <name>` (for example `diagram-design`); the kit then stops offering it in that workspace. `design-taste-frontend` (version 2.5.1, it replaces `design-taste-frontend-v1`: `mca update` installs it and removes the old one) pushes opinionated defaults for web design; remove it the same way if you do not want them. It is a large skill (about 35 MiB in about 1,600 files at the shipped version, about 112 MiB in about 3,500 files after `mca update`, mostly assets) per web workspace. The core skill `mca-report` uses `diagram-design` to draw report pages, and writes them without graphics when it is missing.

`impeccable` ships a program under `scripts/` that downloads a binary, can upload reports when the machine was ever signed in to it, and sends telemetry. `design-taste-frontend` ships `scripts/` that launch Chrome and fetch from a CDN, and its `SKILL.md` registers a Stop hook that runs a check each time the agent stops. The kit installs those scripts (and keeps that hook) only after you allow them. `mca init` and `mca update`, run in your own terminal, ask one question for every skill that has no answer: `Turn on the helper scripts of design-taste-frontend and impeccable? [y/N]`. With `--yes` in your own terminal they allow them and print one line per skill with the command that undoes it. A `no` is remembered (`refused`) and `--yes` never changes it. Without a terminal (an agent, a pipe) nothing is allowed: the run ends with one command you can paste, and skipping it is fine. For one skill at a time there is `node .agents/core/bin/mca.mjs consent <skill> allow` (a typed `yes`), then `mca update`; `--allow-scripts <skill,...>` on `init` or `update` in your own terminal answers yes for the named ones, and `update --scripts-only --allow-scripts <skill,...>` does only that (it is the command a run without a terminal ends with). A terminal an agent started (it carries `CLAUDE_CODE_CHILD_SESSION`, `CLAUDE_CODE_SESSION_ID`, `ANTIGRAVITY_AGENT` or `ANTIGRAVITY_CONVERSATION_ID`) does not count as yours: open a new one. Until then the installed `SKILL.md` of `design-taste-frontend` has no `hooks:` block and an agent reads only the skills' text files. `refuse` or `clear` plus `mca update` removes the scripts and the hook again. Agents run impeccable only through `mca.mjs impeccable <verb>`. `mca doctor` reports `impeccable-program` and `design-taste-frontend-program`.

Thanks to their authors. Each skill keeps its own license.

For deeper SEO tooling, [claude-seo](https://github.com/AgriciDaniel/claude-seo) is an optional Claude Code plugin you install yourself. The kit does not ship, pin or check it.

## Licence

MIT, ManguitoDeveloper. See [SECURITY.md](SECURITY.md) for how to report a vulnerability and the known limitations.
