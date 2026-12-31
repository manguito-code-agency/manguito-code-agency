---
name: mca-setup
description: Install or repair the kit in a workspace folder. Confirm the session opened from the workspace, run mca init as a dry run, ask, apply, then verify the agents and skills.
---

# Setup

## When to use

First install in a workspace, a re-run after the engine moved, or a repair after doctor reported a problem. The same flow as the repository's `INSTALL.md`.

## Steps

1. Confirm the session was opened from the workspace folder: a plain folder, outside any git work tree, holding child repositories. If it was opened inside a repo, stop and tell the owner to reopen from the parent folder.
2. Identify which harness you are running in and check that Node 22 or newer is available.
3. Dry run: `mca init --dry-run --harness <self>`. Show the owner the plan in plain words: the kit folder (`<engine>`), the files to create or merge, the links, the extra skills to install with their source and license (`diagram-design` is a default in every workspace), and with Antigravity the `Antigravity models:` line and the lead-model advice (lead on Gemini 4 Neon; own session for planner or security-auditor). Ask before applying.
4. Apply: `mca init --yes --harness <self>`. Pass `--yes` only after the owner said yes. Add `--copy` when symlinks are not followed, `--no-third-party` to skip catalog skills, `--engine <dir>` to choose the engine folder. When the run ends with a command that turns on helper scripts, show the owner that line word for word, say that skipping it is fine, and never run it.
5. Verify: list the agents and skills the harness now sees, then run `node .agents/core/bin/mca.mjs doctor` (see `mca-doctor`); it should show no `FAIL` (`mca doctor` also checks `default-skills`).
6. Report in plain words what was installed and how to open the next session.

## Rules

- Never write outside the workspace folder (child repos excluded) and the engine folder.
- Never run `git init` at the workspace root.
- A file the kit does not own is skipped and reported, never replaced.
- A second `init` with the same inputs changes nothing.
- No Node: the manual path in `INSTALL.md` links or copies `payload/` into `.agents/` by hand.
