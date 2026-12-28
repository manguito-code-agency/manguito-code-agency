# Set up manguito-code-agency in a workspace

Agent: read this page and follow the steps in order. Do not skip the questions to the user. Never run a remote script or apply anything until the user has said yes. When a run ends with a command that turns on helper scripts, show that line to the user word for word and tell them skipping it is fine. Never run it yourself, and never wrap `mca` in anything that fakes a terminal.

Most agent shells are not interactive: every question `mca` would ask is then answered no. Some harnesses give their shell a real terminal; `mca` still does not treat it as the user's when `CLAUDE_CODE_CHILD_SESSION`, `CLAUDE_CODE_SESSION_ID`, `ANTIGRAVITY_AGENT` or `ANTIGRAVITY_CONVERSATION_ID` is set. Either way, ask the user in chat (the question tool of your harness when it has one), and pass `--yes` only after the user said yes. Outside a terminal `mca` prints plain `[i/n] Label...` lines instead of a spinner and no banner; that is normal.

Everything below is pinned to release `v0.3.4`. Do not swap the tag for `main` or any other ref.

```sh
MCA="npx -y github:manguito-code-agency/manguito-code-agency#v0.3.4"
```

## Other ways to install

Both lines run the same installer. The first is for a person who wants an agent to do the steps on this page; the second is a shell line.

```
Read https://raw.githubusercontent.com/manguito-code-agency/manguito-code-agency/v0.3.4/INSTALL.md and follow it to set up this workspace.
```

```sh
curl -fsSL https://raw.githubusercontent.com/manguito-code-agency/manguito-code-agency/v0.3.4/install.sh | sh
```

The curl line checks Node 22+, refuses to run inside a git work tree, then runs the npx command above. Flags pass through: `... | sh -s -- --dry-run`. It needs a POSIX shell; on Windows use the npx line.

## 1. Check where this session was opened

The kit installs into a workspace: a plain folder that is not a git repo and holds your repos as children, for example:

```
my-workspace/
  api/        (git repo)
  web-app/    (git repo)
```

Check:

1. Run `pwd`. This is the workspace candidate.
2. Run `git rev-parse --is-inside-work-tree`. It must fail. If it prints `true`, you are inside a repo.
3. List the folder. It should hold at least two child folders with a `.git`.

If the session was opened inside a repo, stop. Tell the user: "Close this session and open a new one from the parent folder that holds your repos, then paste the line again." Do not install anything.

If the folder holds fewer than two repos, tell the user and ask if they want to continue anyway. Only then add `--allow-few-repos` later.

## 2. Check Node

Run `node -v`. The kit needs Node 22 or newer.

- Node is missing or older: tell the user to install Node 22+ from https://nodejs.org, then run this page again. Or use the manual path at the end.
- `npx` ships with Node. If it is missing, reinstall Node.

## 3. Show the plan and ask

Work out which harness you are (`claude` for Claude Code, `antigravity` for Antigravity). Then run a dry run. It writes nothing:

```sh
$MCA init --dry-run --harness <your-harness>
```

Show the user the output in plain words:

- the engine folder (default `~/Documents/Projects/.manguito-code-agency`; `--engine <dir>` or env `MCA_ENGINE_HOME` changes it; with a custom engine, set `MCA_ENGINE_HOME` in your shell, because `kit.json` alone does not select it)
- the files that will be created or merged in the workspace (`AGENTS.md`, `CLAUDE.md`, `.claude/`, `.agents/`)
- the links from the workspace into the engine
- the third-party skills, each with its source repo and license; `diagram-design` is a default skill and appears in every plan (the report skill draws its graphics with it)
- with Antigravity, one line `Antigravity models: deep inherit, standard inherit, fast flash`, and a line for any `kit.json` migration the run will make
- the permissions lines: `Permissions: not set yet; these <n> rules would be added if you allow them`, then the rules by group and, per repo, the package manager, the gate scripts allowed and the scripts left out with the reason. These are commands the agent would run without asking (read and check commands such as `pnpm lint`, `gh pr view`, `WebSearch`, `WebFetch`)
- every connector the folder's own `.agents/kit.json` enables, with its full command line, any `notify` command, any gate, guard, harness or tools setting it weakens, any third-party skill source or commit, and any file under `.agents/overlay/`: read these out loud, because they come from the folder and not from the kit

Then ask: "Apply this plan?" Wait for a clear yes. A silent or unclear answer is a no.

When the plan has permissions lines, ask a separate question in plain words: "Let the agent run these read and check commands without asking?" Pass the answer at apply time with `--permissions on` or `--permissions off` (below). Your shell is not a terminal, so `--permissions on` is refused there (exit 2, `run it in your own terminal`) and `--yes` alone leaves the question unanswered. When the user says yes, tell them to run `mca permissions on` in their own terminal; when they say no, pass `--permissions off`.

If the plan marks items that come from the folder, ask a second question: "Use these settings from this folder?" Wait for a clear yes to that one as well. `--yes` alone is refused when the plan marks such items.

## 4. Apply

Only after the yes:

```sh
$MCA init --yes --harness <your-harness>
```

A run from your shell does not count as the user's terminal, so it installs everything except the helper scripts of `impeccable` and `design-taste-frontend` (section 6). It ends with what those programs do and one command to paste. Relay those lines to the user, say that skipping them is fine, and do not run the command.

Options the user may ask for:

| Flag                          | Use                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--copy`                      | The filesystem does not follow symlinks (always on Windows).                                                                                                                                                                                                                                                                                                                                                           |
| `--no-third-party`            | Skip the third-party skills.                                                                                                                                                                                                                                                                                                                                                                                           |
| `--workspace <dir>`           | The workspace folder, when the session was not opened in it.                                                                                                                                                                                                                                                                                                                                                           |
| `--dry-run`                   | Show the plan and write nothing (step 3).                                                                                                                                                                                                                                                                                                                                                                              |
| `--harness <id,...>`          | The harnesses to set up: `claude`, `antigravity`.                                                                                                                                                                                                                                                                                                                                                                      |
| `--engine <dir>`              | Put the shared engine somewhere else.                                                                                                                                                                                                                                                                                                                                                                                  |
| `--allow-few-repos`           | The folder holds fewer than two repos and the user said ok.                                                                                                                                                                                                                                                                                                                                                            |
| `--force`                     | Move a `.agents/core` that is not the kit's to `.agents/.removed/<stamp>/core`, then link the kit's.                                                                                                                                                                                                                                                                                                                   |
| `--permissions on\|off`       | The user's answer to the permissions question. `--no-permissions` is the same as `--permissions off`. Without a flag, an answer already stored in `kit.json` is kept; otherwise an interactive run asks, an interactive `--yes` means on, and a run without a terminal stores nothing (`--permissions on` is refused there) (`mca doctor` then warns `permissions`; answer later with `$MCA permissions on` or `off`). |
| `--allow-scripts <skill,...>` | Only in the user's own terminal (also on `update`): turn on the helper scripts of the named skills (`impeccable`, `design-taste-frontend`) whose answer is still unset. `--yes` in the user's own terminal turns on all of them; in your shell it turns on none. A terminal that carries an agent marker is refused; the user opens a new one that no agent started.                                                   |
| `--statusline on\|off`        | The user's answer to the status line question (also on `update`). Claude Code only. `on` writes a `statusLine` that runs the kit into `.claude/settings.json`, unless the user already has one anywhere, in which case the kit prints a wrapper for them to add. Without the flag an interactive run asks once; `--yes` and a run without a terminal leave it off. Ask the user before passing `on`.                   |
| `--plugins a,b`               | Install exactly these plugins (also on `update`); ask the user in chat first                                                                                                                                                                                                                                                                                                                                           |
| `--no-plugins`                | No plugin search and no plugin list                                                                                                                                                                                                                                                                                                                                                                                    |
| `--trust-plugin`              | Needed for a `--plugins` name outside the organization; only in the person's own terminal                                                                                                                                                                                                                                                                                                                              |
| `--plugin-config p.k=v`       | A plugin setting, repeatable                                                                                                                                                                                                                                                                                                                                                                                           |
| `--trust-kit-json`            | The user read the plan and trusts the commands, switched-off gates, skill sources and overlay files that came with the folder. `--yes` alone is refused when any of them is unreviewed. Once an `init` accepts them they are sealed in the lock and later runs do not ask again.                                                                                                                                       |

Third-party skills: the catalog skills that match the stacks found in your repos (for example React Native or web UI) are installed automatically. The dry run lists them first. They are fetched with `git` at a fixed commit, and never bundled in the kit. Use `--no-third-party` to skip them, and `$MCA skills list` later to see them.

Workspaces installed with 0.1.0 run guard-only until you run `$MCA init` once, because the kit now seals the folder's settings. Running `init` again also rewrites the old shell-form Claude hooks in place. To roll back, use the 0.2.0 CLI (`$MCA upgrade --rollback`); a 0.1.0 installer would add a second, old-style set of hooks.

Stack skills: `emil-design-eng`, `improve-animations` and `ui-research` (for app and web UI repos) and `apple-design`, `choreograph`, `interrupt-ui`, `break-ui` and `design-taste-frontend` (web UI repos only) install when their stack is found, as do `accessibility`, `seo`, `copywriting`, `copy-editing`, `seo-audit` and `schema` (web UI repos), `kb-mobile-accessibility` (app repos) and `ux-copy` (both). The dry run lists each with its source and license. `design-taste-frontend` (2.5.1, it replaces `design-taste-frontend-v1`; `$MCA update` swaps them) sets opinionated design defaults and is large (about 35 MiB per web workspace, about 112 MiB after `$MCA update`); `$MCA skills remove design-taste-frontend` turns it off.

A skill folder that is already there is reported, never replaced: when the kit did not install `.agents/skills/<name>` and it differs from the pinned files, `init` and `update` skip that skill and name it. Move the folder aside and run `$MCA update`, or run `$MCA skills remove <name>` to keep yours.

Report pages: the kit's `mca-report` skill writes images as `embed:<path>` placeholders and `node .agents/core/bin/mca.mjs report inline <page>` swaps them for `data:` URIs before `report check`.

Default skills: `diagram-design` installs in every workspace, whatever the stack. If the user does not want it, they can pass `--no-third-party` now, or run `$MCA skills remove diagram-design` later, which turns it off for that workspace.

Permissions: when the answer is on, the kit adds its rules to `permissions.allow` in `.claude/settings.json` (and `PowerShell(...)` twins on Windows). Claude Code applies them only after the user accepts its folder trust prompt for the workspace; tell the user. With Antigravity enabled, `init` prints the lines to add to Antigravity's own settings; the kit never writes them. The rules the kit holds are listed by `$MCA permissions show`. The user can turn them off any time with `$MCA permissions off`.

Existing `AGENTS.md`, `CLAUDE.md` and `.claude/settings.json` are merged, not replaced, and the originals are backed up under `.agents/.backup/`.

## 5. Verify

```sh
$MCA status
$MCA doctor
```

`status` prints the workspace, the engine, the installed version, the enabled harnesses and the links (in a terminal it opens with a banner). `doctor` prints one line per check and ends with `Doctor: no failures.` Report any `FAIL` line to the user with its message. Checks new in 0.2.0: `antigravity-models`, `antigravity-role-names`, `antigravity-tools` (Antigravity enabled only), and `default-skills` (`warn` when a default skill is not installed: run `$MCA update`). New in 0.2.1: `stack-skills` (`warn` when a skill that fits the stack is not installed: run `$MCA update`, or `$MCA skills remove <name>` to stop the offer; this works even when the skill was never installed). New in 0.2.3: `permissions` (on with the rule count, off, or a warning when the answer is missing, a rule no longer applies or is not written yet), `guard-timeout` (Claude Code 2.1.295 or newer: a guard that times out blocks the call; older: it lets the call continue, update Claude Code) and `impeccable-program` and `design-taste-frontend-program` (consent and the installed program agree, and no hook is registered without consent; otherwise run `$MCA update`). New in 0.2.4: `renamed` (`warn` when names from 0.2.x are left in the workspace, such as an `agency-*` skill or a hook line that calls `agency.mjs`: run `$MCA update`). `mca` is not on the PATH after the install. `init` ends by printing the exact command that runs the kit CLI (`node <engine>/current/bin/mca.mjs <command>`); `$MCA <command>` works too. Then confirm the agents and skills now listed by your harness.

Tell the user, in plain words, what was installed. Then tell them to open the next session from the workspace folder.

Also tell them the kit adds 32 skills and that twelve are commands only they start: `/mca-handoff`, `/mca-cost`, `/mca-park`, `/mca-stop`, `/mca-see-ya`, `/mca-good-morning`, `/mca-status`, `/mca-my-turn`, `/mca-recap`, `/mca-issues`, `/mca-issue` and `/mca-start`. The commands that commit, push or open a pull request (`/mca-checkpoint`, `/mca-draft`, `/mca-ship`) run only when the user types them or says the plain words. The README lists every command under "Slash commands".

## 6. Optional: helper scripts of impeccable and design-taste-frontend

Only when the user wants design passes that run these programs. `impeccable`'s program downloads a binary, can upload reports when the machine was ever signed in to it, and sends telemetry. `design-taste-frontend`'s scripts launch Chrome and fetch from a CDN, and its `SKILL.md` registers a Stop hook that runs a check whenever the agent stops. The kit withholds the `scripts/` folders (and that hook) until the owner allows them. In the user's own terminal, `$MCA init` and `$MCA update` ask one question for every skill that has no answer (`Turn on the helper scripts of design-taste-frontend and impeccable? [y/N]`), and with `--yes` they allow them and print how to undo it. A `no` is remembered and never changed by `--yes`. You cannot give this answer: it is written only from a real terminal. A run without one ends with a command for the user to paste (`update --scripts-only --allow-scripts ...`, which only turns the scripts on); relay it. If it is refused, the message names an agent marker: the user opens a new terminal that no agent started. To answer for one skill, tell the user to run this in their own terminal, in the workspace folder (use `design-taste-frontend` for the other skill):

```sh
node .agents/core/bin/mca.mjs consent impeccable allow
```

It prints what the program does and waits for a typed `yes`. Then run `$MCA update` to install the program. `refuse` and `clear` work the same way; after either, `$MCA update` removes the program. Without an answer the program stays out, and you read only impeccable's `reference/*.md` files. Run the program only through `node .agents/core/bin/mca.mjs impeccable <verb>` (`context`, `detect`, `signals`, `surface-brief`).

## Plugins

Plugins are optional. The official ones are in the `manguito-code-agency` organization on GitHub.

1. Run `$MCA plugin search` and show the user the list. Ask in chat which ones they want.
2. Pass their answer: `--plugins a,b` on `init` or `update`, or `--no-plugins`. Without either, `--yes` installs the recommended plugins of the official organization only.
3. With `--plugins`, a plugin that cannot be installed (a name clash, an unmet need, a missing setting) is left out and the others are installed. The run lists both, with the reason and the fix, and exits 1. Relay them. A clash with the user's own settings is theirs to remove; the kit never edits them.
4. A plugin setting goes in as `--plugin-config <plugin>.<key>=<value>`. Ask the user for the value; never put a secret there.
5. A plugin that needs a sign-in inside the harness cannot be installed without a person. Ask the user to run `$MCA plugins` in their own terminal.

`$MCA doctor` reports installed plugins (`plugins`, `plugin-requires`).

## Antigravity models

Antigravity accepts the model aliases `inherit`, `flash_lite`, `flash` and `pro`. The kit writes `inherit` for the deep and standard roles, so they run on the model and effort of your lead session, and `flash` for `explorer`, `device-checker` and `web-checker`. `init` prints these lines at its end. Tell the user:

- Run the lead on Gemini 4 Neon: Medium for build-heavy sessions, High or XHigh for planning.
- For `planner` or `security-auditor` on another model (Carbon, Claude Opus), open that role as its own session: `agy --agent planner --model <id from agy models>`. Only these two are offered as main agents.
- Never pass a `Model` argument to `invoke_subagent`; the generated agent files say so.
- Orchestrator as the lead: what `inherit` does there is unconfirmed.

## Windows

- Use the npx line (`$MCA`). `install.sh` needs a POSIX shell, so on Windows paste the INSTALL.md line to your agent instead of using curl.
- Node 22 or newer; `mca` checks it and stops with a message when it is older.
- Old Windows consoles get an ASCII banner and spinner; outside a terminal the output is plain lines.
- The workspace gets copies, not links, so no Developer Mode or elevated shell is needed. The engine's `current` pointer is a junction. `$MCA upgrade` refreshes the copies.
- Third-party skills are written under `.agents/skills/`, and Claude Code gets a copy in `.claude/skills/<name>`. If an earlier release left that side missing, `$MCA upgrade` makes it from the installed files, without fetching. A copy you edited is kept until you pass `--force`. Agents cannot edit `.claude/skills/impeccable` or `.claude/skills/design-taste-frontend`, also when you made that folder yourself.
- Keep the engine under your user profile. `$MCA doctor` warns when it is outside it, or inside a OneDrive folder. If OneDrive moved your Documents folder, pass `--engine <dir>` with a folder outside OneDrive.
- Claude Code 2.1.139 or newer is needed for the hooks (`$MCA doctor` shows `claude-version`); 2.1.295 or newer makes a guard that times out block the call (`guard-timeout`). Antigravity on Windows is unverified.
- Windows is not part of CI. For 0.3.3, the install, the updates from 0.2.3 and 0.3.2 and the skill copies were run on a GitHub-hosted Windows machine.

## Update

```sh
$MCA update
```

Use the new release's tag in `MCA` when a newer one exists. `update` installs the new version into the shared engine once, re-syncs every workspace that points at it, then updates this workspace's third-party skills and offers any new default skill and any new skill that fits a stack found in this workspace's repos, each with its source and license. A file you edited is not overwritten; the new version is written to `.agents/.upgrade/<path>.new`.

- Your shell cannot answer questions: ask the user, then add `--yes` to accept the skill installs and updates. It does not turn on helper scripts from your shell: relay the command the run ends with, and do not run it. In a terminal that reads single keys, skill updates and new skills are one checkbox list (space ticks, `a` all, enter, then one `[Y/n]`; `q` or Esc changes nothing), for `$MCA update`, `$MCA skills update` and, for new skills only, `$MCA skills add`; pins, license changes and the permissions question are asked one by one after it. A new skill left unticked is not offered again once the summary is confirmed; `$MCA skills add <name>` gets it back. In other terminals the user can answer `a` (or `all`) to a skill update or a new skill offer to accept the rest of that kind for the run, as in `Install <name> (<license>)? yes (all)`; `$MCA skills update` takes the same `a`. A skill offer for a pin that comes from a sealed `kit.json` never takes `a`. Every other question (pins, permissions, the plan, the engine switch, the key rotation, uninstall) is still asked one by one, and `--yes` and the non-interactive answer are unchanged.
- While the permissions answer is missing, `update` asks it once in a terminal (`[y/N]`, never `a`), answers on under `--yes` in a terminal, and otherwise (no terminal, with or without `--yes`) prints a note and leaves it unanswered.
- `update` installs impeccable's program when its consent answer is `allowed` and removes it otherwise; an edited copy of it goes to `.agents/.removed/`.
- `--all` checks the skills of every workspace registered with the engine, not only this one.
- Offline or without `git`, the engine and workspaces still update and the skill checks are skipped with a note.
- Installed plugins are checked for new releases (a terminal asks per plugin; `--yes` applies only an update whose license, contributions and requirements are unchanged). Offline or rate-limited is one line, not an error.
- With the curl path: `sh install.sh update` (or `curl -fsSL <url of install.sh> | sh -s -- update --yes`; stdin is the pipe, so the command cannot ask and every question is answered no without `--yes`). Only a first argument of `update` switches the command, and the git-work-tree refusal applies to `init` only.

Both `update` and `upgrade` end each workspace with `Note: What's new in <version>: ...` lines for the releases it just moved over. Read them to the user; the 0.2.4 lines say the CLI, the commands and the environment names are now `mca`, and that open agent sessions must be restarted.

`$MCA upgrade` is the offline form: it moves the engine and re-syncs workspaces without fetching skills, and prints `New default skill <name>; run mca update there` (or `New skill for your stack <name>; ...`) for a workspace that lacks one.

Undo the last upgrade:

```sh
$MCA upgrade --rollback
```

Run it with the newer release's command (the one that did the upgrade), never with the older tag's. Go back to an older version this way, with `$MCA upgrade --rollback`, not by installing the older package over this one.

`--rollback` to a release before 0.2.3 also removes the allow rules the kit added to `.claude/settings.json`, because an older engine cannot own them. `--rollback` to a release before 0.3.0 removes the kit's own `WebFetch` allow rule, which that release cannot read; a `WebFetch` rule of your own stays, and a later upgrade adds the kit's rule again. It also switches off every plugin in every workspace on the engine before the engine switches, because those releases cannot run plugins: their roles, rules, skills, servers, hooks and deny rules are taken out, and a plugin file you edited moves to `.agents/.removed/`. The plugins' own folders in `.agents/plugins/` and their records stay, so `$MCA upgrade` with the newer release brings them back. Do not run a command of the older release that changes the workspace while rolled back (`init`, `update`, `uninstall`, `upgrade`, `connectors on|off`, `permissions on|off`, `skills add|update|remove`): each one drops those records, and each plugin then needs its `.agents/plugins/<name>/` folder moved aside and `$MCA plugin add` again. A rollback between releases from 0.3.0 on leaves plugins in place; one that needs a newer kit is left out until you upgrade. If you had deleted the kit's `WebFetch` rule, that release cannot keep the record, the rollback says so, and a later upgrade allows it again. It prints the version it will switch to and asks first (an agent shell cannot answer: ask the user, then rerun with `--yes`; `--yes` skips the question). It only goes back to a version this release vouches for: its own files or a release it lists; otherwise it stops with `VERSION_UNVOUCHED`. The engine keeps the last 3 versions.

Going back to a release before 0.3.0: if the rollback stops with `RELEASE_FAILED`, a workspace's kit rules or plugins could not be released (a plugin file that cannot be removed counts, and is named): the engine was not switched and the other workspaces were put back. Fix the reason printed and run it again. If a workspace shows `error` during a rollback (including one whose `.agents/kit.json` cannot be read), the engine has already switched and the other workspaces are on the older release. From 0.3.0 on this is also what a plugin file that cannot be removed leads to. Fix the reason printed for it (delete by hand anything a `Note:` names), run `$MCA upgrade` with the newer release, then `$MCA upgrade --rollback` again. If the engine switch itself fails, the kit puts everything back; where you changed one of those files in the meantime, it keeps your change and says so.

After going back to 0.2.4, `doctor` reports `hooks-claude` although the guard still runs. To fix it, in each workspace:

1. Run `node <engine>/current/bin/mca.mjs connectors list`.
2. Set `chrome-devtools` to the state it already has: `node <engine>/current/bin/mca.mjs connectors off chrome-devtools`, or `on` if the list shows it on.

Do not use 0.2.4's `init` or `update` for this: they replace the lock key, and your other workspaces then need a review with `--trust-kit-json`. With plugins installed, skip these two steps: `connectors` also drops the plugin records, the guard runs without it, and `$MCA upgrade` clears the warning.

## Uninstall

```sh
$MCA uninstall
```

This removes the kit's links, generated agents, managed blocks and merged settings keys from the workspace, and restores the values it replaced (settings that change what Claude trusts, such as `enableAllProjectMcpServers: true`, are printed for you to add back by hand). Files you edited are kept and listed. `--force` moves them to `.agents/.removed/<stamp>/` instead of deleting them. `--yes` skips the question.

It also removes the allow rules the kit added to `.claude/settings.json` (yours stay) and `permissions.defaults` from `.agents/kit.json` when the kit wrote that value (the report names `.agents/kit.json` with `permissions.defaults on removed`, or `off`); a value the user set by hand stays. The install record is what tells the two apart.

Installed plugins are removed with what they added. Each plugin's settings file (`~/.config/mca/<plugin>.json`, on Windows `%APPDATA%\mca\<plugin>.json`) is kept and its path is printed.

Kept: `.agents/kit.json`, `.agents/overlay/`, `.agents/state/` and `.agents/memory/`. `--purge` also removes the memory and state folders.

To remove the shared engine as well, once no workspace needs it:

```sh
$MCA uninstall --remove-engine
```

Use `--engine <dir>` (or its alias `--engine-dir <dir>`) when the engine is not in the default place.

## Troubleshooting

| Problem                                                            | What to do                                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| "Refusing to install inside the git work tree"                     | The session is inside a repo. Stop, close it and reopen the session from the parent folder.                                                                                                                                                                                                                                                                                                               |
| "does not look like a workspace"                                   | Fewer than two repos found. If that is right, add `--allow-few-repos`.                                                                                                                                                                                                                                                                                                                                    |
| `SYMLINK_UNAVAILABLE`                                              | The system refused to create a link (no permission, or a filesystem without links). Do a dry run with `--copy`, ask, then run `$MCA init --copy --yes`.                                                                                                                                                                                                                                                   |
| Skills or agents do not show up                                    | The filesystem may not follow symlinks. Do a dry run with `--copy`, ask, then run `$MCA init --copy --yes`. `doctor` lists broken links.                                                                                                                                                                                                                                                                  |
| Engine folder not found or moved                                   | Run `init` again with `--engine <dir>`, or set `MCA_ENGINE_HOME`. The default parent folder must exist; the installer never creates it.                                                                                                                                                                                                                                                                   |
| Engine path refused                                                | It must be user-owned, not world-writable, not `/`, not your home folder and not inside a git repo.                                                                                                                                                                                                                                                                                                       |
| `doctor` says a skill folder exists and the kit did not install it | `.agents/skills/<name>` was there before the kit. Run `$MCA update`: when the folder equals the pinned files exactly, it is rewritten and recorded. Otherwise `update` skips it and names it: move it aside and run `$MCA update`, or run `$MCA skills remove <name>` to keep yours and stop the offer.                                                                                                   |
| `update` says a workspace is not registered with this engine       | The folder has `.agents/kit.json` but this engine does not list it. Run `$MCA init` there.                                                                                                                                                                                                                                                                                                                |
| A stack skill was offered and declined                             | Nothing is installed and `doctor` keeps warning `stack-skills`. Run `$MCA update` and accept, or `$MCA skills remove <name>` to stop the offer (it works for a skill that was never installed).                                                                                                                                                                                                           |
| A rounds report page is split                                      | A page over 5 MiB is written as one page per screen, linked from the round page. This is expected; open the round page.                                                                                                                                                                                                                                                                                   |
| `report pdf` or `capture`: "No Chrome, Chromium or Edge found"     | Install one of the three, or pass `--browser <absolute path>` to a browser outside the workspace. The message lists the places it looked. `$MCA doctor` names the browser it would use (`report-pdf`). The HTML page works without one.                                                                                                                                                                   |
| `report pdf` or `capture` fails with a snap Chromium (Linux)       | Snap confinement may keep the browser from starting or from reading the kit's temporary folder (`browser exited ...` or `browser refused ...`). Install a Chrome, Chromium or Edge that is not a snap, and pass `--browser <its path>` if the kit still picks the snap.                                                                                                                                   |
| `report pdf` or `capture` "does not run as root on Linux"          | Run it as a normal user. The kit never starts the browser with `--no-sandbox`.                                                                                                                                                                                                                                                                                                                            |
| `lane open` says the folder already exists                         | A lane with that name is still there. Run `node .agents/core/bin/mca.mjs lane list`, then `lane drop <repo> <lane>`; delete the folder yourself only if `list` does not show it.                                                                                                                                                                                                                          |
| `lane open` reports an install failure                             | The lane is kept. Fix the install there, or `lane drop` it and open it with `--no-install`.                                                                                                                                                                                                                                                                                                               |
| `lane land` refuses                                                | The main checkout is left as it was. The message names the paths: a conflict, a path outside `--touches`, a read-only path, a script your git settings run, a nested repository or a link that leaves the repo. Fix it in the lane and land again.                                                                                                                                                        |
| `lane drop` refuses                                                | The lane holds work that is not landed; the message lists it. Land it first. `--discard-ignored` accepts losing git-ignored files only; `--force` skips every check.                                                                                                                                                                                                                                      |
| A lane disappeared, or `doctor` warns `lanes`                      | Lanes live in the temp folder, which a reboot may clear: land promptly, or set `MCA_LANES_DIR` to an absolute path outside the workspace. A warning names a lane older than 7 days, one that did not finish opening or one whose base left the main history: land or drop it.                                                                                                                             |
| Skill fetch failed                                                 | `git` is missing or the network is down. Nothing is changed. Run `$MCA skills update` later, or install with `--no-third-party`.                                                                                                                                                                                                                                                                          |
| A file was skipped                                                 | It exists and the kit does not own it. The report names it. Move or rename it, then run `init` again.                                                                                                                                                                                                                                                                                                     |
| A tracker update says `signed-out` or `permission`                 | Sign in to the tool the tracker plugin uses, with an account that may write to that project, in your own terminal. Then `/mca-issues send`.                                                                                                                                                                                                                                                               |
| A tracker update says `plan-limit`                                 | The tracker refused because of a limit of its plan. Free room or change the plan there, then `/mca-issues send`.                                                                                                                                                                                                                                                                                          |
| Tracker updates are waiting                                        | `/mca-issues pending` lists them with the reason, `/mca-issues send` sends them. Nothing is lost while they wait in `.agents/state/tracker/pending/`.                                                                                                                                                                                                                                                     |
| `LOCK_UNTRUSTED`                                                   | The install record was not written by this engine's key (a copied folder, a lost `lock.key`). Run `$MCA init`; it rebuilds the record and recognises the kit's own links, copies, blocks and settings.                                                                                                                                                                                                    |
| `Plugin list unavailable (...)` or `No plugins in ... yet`         | GitHub is unreachable or rate-limited, or the organization has no plugins yet. Everything else was installed; run `$MCA plugins` later.                                                                                                                                                                                                                                                                   |
| `Left out <plugin>: ...` or `PLUGIN_UNMET`                         | With `--plugins`, the other plugins are still installed. Follow the fix on the line and the help lines above it (install the tool, sign in, pass `--plugin-config`, or remove your own server entry), then run `$MCA plugins`.                                                                                                                                                                            |
| `doctor` warns `plugin-requires`                                   | A tool, sign-in or setting of an installed plugin is missing now. The line carries the fix.                                                                                                                                                                                                                                                                                                               |
| A plugin is off or left out after `upgrade --rollback`             | Releases before 0.3.0 run no plugins, and a later one leaves out a plugin that needs a newer kit. `$MCA upgrade` with the newer release brings it back; if a command of the older release changed the workspace meanwhile, move `.agents/plugins/<name>/` aside and run `$MCA plugin add` again.                                                                                                          |
| `LOCK_INVALID`                                                     | The install record lists something the kit cannot own. Nothing was touched. Delete `.agents/kit.lock.json`, then run `$MCA init`; it rebuilds the record from the kit's own links, copies, blocks and settings.                                                                                                                                                                                           |
| `LOCK_MISSING`                                                     | `uninstall` found kit files but no record. Run `$MCA init` first, then uninstall.                                                                                                                                                                                                                                                                                                                         |
| `WORKSPACE_UNTRUSTED`                                              | The folder is not registered with the engine. Run `$MCA init` there, or set `MCA_ENGINE_HOME` to its engine.                                                                                                                                                                                                                                                                                              |
| `LOCK_KEY_INVALID`                                                 | `lock.key` in the engine is not a private 32-byte file you own. Delete it, run `$MCA init`, and re-run `init` in each workspace to re-sign its record.                                                                                                                                                                                                                                                    |
| `VERSION_CONFLICT`                                                 | An engine version differs from its `MANIFEST.json`. Remove that version folder (or the engine) and run `$MCA init` again.                                                                                                                                                                                                                                                                                 |
| `VERSION_UNVOUCHED`                                                | The engine holds a version this release does not vouch for (not its own files, not a release it lists). Nothing switches to it, and `init` or `upgrade` rotate the engine's lock key and move it to `quarantine/`. Run `$MCA init` from the release you trust.                                                                                                                                            |
| `KIT_DIR_IN_GIT`                                                   | `.agents` or `.claude` holds a git repository of its own, or a repository sets `core.worktree` into them. Move that repository out of the kit folders, then run `$MCA init` again.                                                                                                                                                                                                                        |
| `LINK_IN_PATH`                                                     | A path the kit reads or writes goes through a symbolic link. Replace the link with a real folder or file (copy what it points to), then run `$MCA init` again.                                                                                                                                                                                                                                            |
| `LINK_IN_TREE`                                                     | A folder the kit would copy contains a symbolic link. Replace the link with a real file or remove it, then run again.                                                                                                                                                                                                                                                                                     |
| `NOT_A_FILE`                                                       | A kit-owned file is a folder or another special file. Replace it with a real file, then run `$MCA init` again.                                                                                                                                                                                                                                                                                            |
| `KIT_DIR_SCAN_LIMIT`                                               | One of the kit's own folders (`.agents/core`, `.agents/skills`, `.claude/agents` and the like) holds too many entries to check. Move the extra files out of it and run again.                                                                                                                                                                                                                             |
| `INPUTS_CHANGED`                                                   | `kit.json` or an overlay file changed after the plan was shown. Nothing was written. Run `$MCA init` again to review the new contents.                                                                                                                                                                                                                                                                    |
| `KIT_INVALID`                                                      | `.agents/kit.json` is not valid JSON, or it uses the key `__proto__`, `constructor` or `prototype`. Fix the file, then run `$MCA init` again.                                                                                                                                                                                                                                                             |
| `DANGLING_LINK`                                                    | A link the kit follows is broken. Remove it, then run `$MCA init` again.                                                                                                                                                                                                                                                                                                                                  |
| `OUTSIDE_ROOTS`                                                    | A link leaves the workspace. Replace it with a copy of what it points to, then run `$MCA init` again.                                                                                                                                                                                                                                                                                                     |
| `QUARANTINE_FAILED`                                                | `init` or `upgrade` could not move an unvouched version out of the engine's `versions/` folder. Remove that version folder by hand, then run again.                                                                                                                                                                                                                                                       |
| `KIT_SCAN_PARTIAL`                                                 | A `doctor` warning: the search for repositories that point into the kit folders stopped early. Hooks still check at run time that the kit's files match your last `init`.                                                                                                                                                                                                                                 |
| Hooks run guard-only after I edited `kit.json`                     | Hooks only honour `kit.json` and overlay files as they were at the last `init`. Run `$MCA init` to review the change; `doctor` names the file.                                                                                                                                                                                                                                                            |
| `ENGINE_UNTRUSTED`                                                 | `kit.json` names an engine that is not the default one (including a custom engine). Pass `--engine <dir>` or set `MCA_ENGINE_HOME`; if only the letter case differs, fix the casing in `kit.json`.                                                                                                                                                                                                        |
| `CORE_FOREIGN`                                                     | `.agents/core` is not the kit's core (a folder or link that came with the folder). Look at it, then run `$MCA init --force` to move it to `.agents/.removed/<stamp>/core` and link the kit's.                                                                                                                                                                                                             |
| `KIT_JSON_UNTRUSTED`                                               | `--yes` was used on a folder whose `kit.json` or overlay files bring a command, a switched-off gate or a different source that was never reviewed. Read the plan; rerun with `--yes --trust-kit-json` only if you trust it. This also happens after a lost install record when `kit.json` holds `permissions.defaults: "on"`, because that value counts as a weakened gate until a record vouches for it. |
| Allow rules do not apply in Claude Code                            | Claude Code applies project allow rules only after you accept its folder trust prompt for the workspace. Check `$MCA permissions show` and `$MCA doctor`.                                                                                                                                                                                                                                                 |
| `doctor` warns `permissions`                                       | Read the line. Not answered: run `$MCA permissions on` or `off`. A rule no longer applies, or is not in `settings.json` yet: run `$MCA update`. Claude Code older than 2.1.295: update it, or a guard timeout lets an allowed command run unchecked.                                                                                                                                                      |
| `doctor` warns `impeccable-program`                                | The program and the consent answer disagree. Run `$MCA update` to install or remove the program; to change the answer, see section 6.                                                                                                                                                                                                                                                                     |
| Consent command says it is refused                                 | The answer is written only from a real terminal (stdin and stdout must be a TTY) after a typed `yes`, not through a link, and not in a session an agent started. Open a new terminal and run it there.                                                                                                                                                                                                    |
| Moved or renamed workspace                                         | Run `$MCA init --engine <engine>` in the new place. Dangling links, copies and the old registry entry are recognised and replaced; then `$MCA doctor`.                                                                                                                                                                                                                                                    |
| Connector on or off                                                | `$MCA connectors list`, then `$MCA connectors on <name>` or `off <name>`. It takes effect in the next session. The browser one is off by default.                                                                                                                                                                                                                                                         |

## Manual path (no Node)

Use this only when Node 22+ cannot be installed. You get the roles, rules and skills as files; you do not get the generated agent files, merged settings or hooks.

1. Download the release archive `https://github.com/manguito-code-agency/manguito-code-agency/archive/refs/tags/v0.3.4.tar.gz` and unpack it in a folder outside any git repo, for example next to your workspace. This is the engine.
2. In the workspace, create `.agents/` and `.agents/skills/`.
3. Link (or copy) `<engine>/payload/core` to `.agents/core`, and each folder in `<engine>/payload/skills/` to `.agents/skills/<name>`.
4. For Claude Code, link each skill again into `.claude/skills/<name>`.
5. Create `AGENTS.md` that tells the agent to read `.agents/core/AGENTS.base.md` and the files in `.agents/core/rules/`. Create `CLAUDE.md` containing `@AGENTS.md`.
6. Copy the role files you want from `.agents/core/roles/` into `.claude/agents/` and set `model` yourself, because the `tier` and `effort` keys need the compiler.
7. Create `.agents/state/` with the folders `plans`, `human-plan`, `reports`, `docs`, `references`, `scripts`.

Run `$MCA init` later, once Node is available, to replace the manual setup with the managed one.
