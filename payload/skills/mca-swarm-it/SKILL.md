---
name: mca-swarm-it
description: Runs several agents at once on parts that share no files, in the same folder. Starts on "swarm it" or "swarm it with 6", only on the owner's words. Never commits.
---

# Swarm it

## When to use

The owner says "swarm it", in any language, or types `/mca-swarm-it [task or plan] [with <n>]`. Only on their words: when a plan has separate parts you may offer it in one line, never start it yourself. `with 1` means the normal way. Read-only work, such as several searches, needs no plan and no file lists.

## Steps

1. An approved plan starts at once. A new task gets the normal plan and one approval first (`mca-plan`), with the split in it.
2. Split the open steps whose needed steps are done. Each part lists what it may change: exact files or `<folder>/**`, tests by name. Two parts want one file: cut them differently or run them one after the other; a lane only when both are long, really need that file and lanes are on, landed after the round is checked. Parts on different branches, or one needing another, go in a later round. Docs, indexes, `package.json`, lock files and installs wait for the end. A shared file a part will surely need (a table, a type, a config) goes on that part's list, or change it first. A submodule or nested repo is its own `repo` (`web/vendor/lib`); one that `start` cannot name is done the normal way after the round.
3. One part only, or one agent would do it all in a few minutes: say `This is one piece of work, so more agents will not help. Doing it the normal way.` Then do that.
4. Write `.agents/state/swarm/<topic>.json` with the file tool: `{ "parts": [{ "name": "orders screen", "repo": "web", "touches": ["src/orders/**"] }] }`. Add `"max": <n>` only when the owner said a number.
5. Run `node .agents/core/bin/mca.mjs swarm start <topic>`. It refuses lists that overlap: fix the split and run it again.
6. Say one line and start without waiting: `Swarm: <n> agents at once (your max is <max>): <parts>. They share no files. After them, 1 agent for <shared files>. More agents use up your usage limit faster. Starting now.`
7. Set each part's checklist row to `running`. Start one fresh agent per part, in the step's `Owner` role, never more than the max running at once, reviewers included; the rest wait for a free place, also when the harness refuses a start. Each brief is `.agents/core/templates/brief.md` with its list and the lines below, word for word. Same folder: no worktree isolation on Claude Code, the `inherit` workspace on Antigravity.
8. When the round is done, run `node .agents/core/bin/mca.mjs swarm check <topic>` and compare it with each agent's file list. A file nobody reported, on another part's list or on nobody's, or a moved branch or commit: look, and ask the owner when it is not clear. Never discard it.
9. Next round: change the list, then run `start` again. Last, one agent in the step's `Owner` role does the shared files alone, then runs lint, types and the related tests of all parts once. List its files as the only part, `start` before it and `check` after it; with no shared files, only `check` again after it. Of the brief lines it gets only the git one and the changed-file one.
10. One `mca-review` and one fix pass for everything, then one full check (`mca-test`). Never per agent. Then, as `mca-build` does, mark each checklist row `done` with its proof or `failed (cause, fix)` and add the owner's test steps to `TESTING.md`.
11. Report the result and the real minutes, and save the minutes with `mca-memory`. On Claude Code add what these agents used, from `node .agents/core/bin/mca.mjs cost`; where it cannot tell, say `not available`.

## Brief lines

```
Other agents are working in this same checkout. These rules win over any role file that says to run the repo's lint or types.
- Change only files on your list. Need another file? Stop and report `Blocked: needs <file>`.
- Run only the tests for your own files, through the shared test slot: node .agents/core/bin/mca.mjs test-slot --workspace <workspace> -- <command>. Lint and format only your own files.
- No full test run, whole-repo type check, whole-repo format or build, and no package installs.
- Git is for reading only: no switch, stash, restore, reset, add or commit.
- A test that fails because of a file you do not own: report it, do not fix it.
- End with the list of every file you changed.
```

## When something goes wrong

- An agent fails: the others go on. A fresh agent gets the same list, the cause and what is already there, once.
- It fails again: its files stay as they are and the parts that need it wait. Say what works and ask: try another way, or take that part out.
- `Blocked: needs <file>`: once the round is checked, add the file to that part if nobody else has it, else run it after that part; then `start` again for what is left.
- The owner says stop: `mca-stop` stops all of them.

## Rules

- No commit, push or pull request.
- Every number you report comes from a command or a clock, never a guess.
