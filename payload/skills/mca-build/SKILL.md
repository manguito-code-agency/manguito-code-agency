---
name: mca-build
description: Build one approved plan step, review it, run the gate, stop for the owner's test.
---

# Build

## When to use

The owner asks in their own words or with `/mca-build <plan> <step>`, or the lead starts it. The plan is a topic name or a path under `.agents/state/plans/`; the step is its id in the plan's step table. A small look-only change needs no step: see `mca-tweak`.

## Steps

1. Read the plan. No such file: reply `Blocked:` with the plans that exist.
2. Refuse unless its `Status:` line says `approved` or `building`. A `draft` reply is `Blocked: <plan> is not approved yet`; ask for approval as `mca-plan` does, and set `Status: approved` only on the owner's own Approve.
3. Find the step's row. An unknown id: reply with the ids in the table.
4. Check its `Needs` against `.agents/state/human-plan/<topic>/CHECKLIST.md`. A needed step is closed only when its row says `done`, `skipped`, `replaced` or `cancelled`. Any other status, or no row, is open (with no `CHECKLIST.md` at all, ask the owner whether each needed step is finished): reply `Blocked: step <step> needs <id> (<its status>)` and build nothing. A step already `done`: say so and stop.
5. Set the plan to `Status: building` and the step's checklist row, when there is one, to `running`.
6. Start the step's `Owner` role in a fresh agent with a self-contained brief from `.agents/core/templates/brief.md`: the step, repo, paths it touches, patterns to match, plan path, zero comments, no commit, and its Checks line.
7. Run `mca-review` on the result, with its `accessibility-auditor`, `copywriter` and `seo-specialist` passes when they apply.
8. Run the repo's own gate as `mca-test` says. A red gate goes back to the builder. A fix made for the gate returns to the reviewer, and to the security auditor when one ran, as a fix diff before the owner's test, inside the review record of `mca-review`. When the gate cannot be cleared, mark the row `failed (cause, fix)` and reply `Blocked:`.
9. Mark the row `done` with its proof, move the Updated line and the Done count, add the owner's test steps to `TESTING.md`, and stop.

## Reply

```
Ready for manual testing: <what now works>
Gate: <command> -> pass, one per command
1. How to test it, step by step
Next: test it, then tell me to ship it
```

## Rules

- One step per run. Never start the next one.
- No commit, push or pull request.
- An open 🔴 or a security pass that does not say PASS is never `Ready for manual testing`.
