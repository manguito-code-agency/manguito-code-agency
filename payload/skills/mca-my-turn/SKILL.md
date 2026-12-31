---
name: mca-my-turn
description: Lists what waits on you: questions, owed tests, findings to decide, parked ideas. Starts on "my turn", "what do you need from me" or "what is waiting on me". Read only.
---

# My turn

## When to use

The owner asks what waits on them, such as "my turn" or "what do you need from me", or types `/mca-my-turn`.

## Steps

1. Open questions: each `.agents/state/plans/*.md` whose `Status:` is `draft` owes your approval; take its `Open questions` with their defaults. Add the `Open decisions` of each brief directly in `.agents/state/see-ya/` (not in its `handoff/` or `taken/` folders).
2. Across every topic folder (`gates.checklist.humanPlanDir` in `.agents/kit.json`, else `.agents/state/human-plan/`):
   - Owed tests: a `CHECKLIST.md` manual-test row that is not `done`, `skipped` or `cancelled`, or a `README.md` that says `Status: ready for testing`. Point to `TESTING.md` when it exists.
   - Waiting on you: other checklist rows marked `waiting` on the owner.
   - Findings that need a call: `FINDINGS.md` Gap cards still `open`, with their `Decision needed`.
3. Parked ideas: run `node .agents/core/bin/mca.mjs park list`.
4. Tracker: only if a `.agents/plugins/*/mca-plugin.json` provides `tracker` (look, run nothing; else stay silent): run `node .agents/core/bin/mca.mjs provide tracker pending`; unless `done`, skip with one line why. Then read `.agents/core/templates/tracker/calls.md`. Take `needsOwner` rows of `data.entries` and `data.unreadable`. Nothing else.
5. Reply as below without empty groups. All empty: `Nothing is waiting on you.`

## Reply

```
1. Questions: <topic>: <question> (default: <answer, or "none recorded">)
2. Tests: <topic>: <what to test> (<TESTING.md path>)
3. Calls: <topic> <ID>: <decision needed>
4. Parked: <n> ideas, newest first
5. Tracker: #<n> <job> <issue>: <reason or detail> (ask me to show them)
Next: <the one that blocks the most work>
```

## Rules

- Read only. Never write, answer a question, take a brief off the pile or start work.
- List only what the files say.
