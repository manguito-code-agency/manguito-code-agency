# Moving from a hand-made `.claude/` team setup

For anyone who already has agents, commands, hooks and a `CLAUDE.md` written by hand, and wants the kit to manage them. Nothing is deleted without a copy.

## Before you start

1. Open the session from your workspace folder: the plain folder that holds your repos. If your setup lives inside one repo, the kit does not install there. Move the shared parts up to the parent folder.
2. Run a dry run and read it:

   ```sh
   npx -y github:manguito-code-agency/manguito-code-agency#v0.3.2 init --dry-run
   ```

## What maps where

| You have                               | In the kit                                                                                                                                            |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `.claude/agents/<name>.md`             | A generated file per role, from `core/roles/<name>.md`. Your own roles go in `.agents/overlay/roles/<name>.md`.                                       |
| `.claude/commands/*.md`                | Skills. Put one in `.claude/skills/<name>/SKILL.md` yourself; the kit leaves it alone.                                                                |
| `.claude/skills/<name>`                | Kept. A kit skill of the same name is skipped and reported, not replaced.                                                                             |
| `CLAUDE.md` rules                      | Stay in your file, outside the kit block. Rules for every agent go in `.agents/overlay/rules/*.md`.                                                   |
| `AGENTS.md`                            | Same: the kit adds one managed block and keeps your text.                                                                                             |
| `.claude/settings.json` hooks          | Kept. The kit adds its own hook entries and its own keys, and restores prior values on uninstall.                                                     |
| Hook scripts                           | Kept where they are. Overlap with kit gates (plan, comments, guard) is your call: switch a kit gate off in `kit.json` `gates`, or remove your script. |
| `.mcp.json` servers                    | Kept. Enabled kit connectors are added next to them; the browser one is off and is not written until you turn it on.                                  |
| Notes, plans, reports in loose folders | Move them into `.agents/state/` (`plans/`, `human-plan/`, `reports/`, `docs/`, `references/`, `scripts/`).                                            |
| A memory file you keep by hand         | Stays as is. Copy entries into `.agents/memory/` with `mca.mjs memory add`.                                                                           |

## How `init` merges

1. Markdown files get one block between `<!-- mca:begin -->` and `<!-- mca:end -->`. Text outside it is never touched. Unbalanced markers make `init` refuse that file and report it.
2. JSON files are parsed. Only the kit's own entries are added; other keys and key order stay. A file with comments cannot be parsed, so it is left alone and the snippet to add is printed.
3. A file that exists and has no `generated-by: manguito-code-agency` line is skipped and reported.
4. Every pre-existing file the kit changes is copied first to `.agents/.backup/<timestamp>/`.
5. `kit.lock.json` records each change, so `mca uninstall` can undo exactly that, and keep any file you edited.

## Move custom agents and rules into the overlay

1. Copy your agent to `.agents/overlay/roles/<name>.md`. The same name replaces the kit role; a new name adds one.
2. Use the kit's frontmatter: `name`, `description`, `tier` (`deep`, `standard`, `fast`), `effort`, `access`, `tools` (abstract names: `read`, `search`, `write`, `edit`, `shell`, `web`, `agents`). Replace a fixed `model:` with a tier. Your old `model` and `tools` lines are not read.
3. Move rule text into `.agents/overlay/rules/<topic>.md`.
4. Keep the always-on block under 12,000 bytes. Long how-to text belongs in a skill.
5. Run `node .agents/core/bin/mca.mjs sync`, then `mca doctor`.

Delete the old copies only after you have checked the generated ones.

## Later releases

Run `mca update` to move to a new release: it upgrades the engine, re-syncs the workspace and offers new default skills. `mca upgrade` does the engine and workspace part offline.
