---
name: mca-fix
description: Fix open review findings by ID in one pass, then re-check by ID. With no IDs, every open must-fix and should-fix.
---

# Fix

## When to use

The owner asks in their own words or with `/mca-fix [<ID>...]`, or the lead starts it, after a review left findings open.

## Steps

1. Pick the topic: the `<TOPIC>` of the IDs given, else the topic this chat is working on; ask when the chat cannot tell. Read `.agents/state/human-plan/<topic>/FINDINGS.md`. With no topic folder (`/mca-security` then keeps its findings in the reply), take the cards of those IDs from the chat and report the result in the reply only.
2. Take the findings. With IDs: exactly those; an unknown or already fixed ID is named in the reply, with the open ones. With no IDs: every open Bug and Risk marked 🔴 or 🟡. A 🟢 is fixed only when named. A Gap waiting on a decision is not fixed: list it with its question. With nothing left, reply `No open findings to fix.` and stop.
3. Run one fix pass: the role that built the change, in a fresh agent, with every ID, its card, the paths, the plan path, zero comments and no commit.
4. Run the tests related to the changed files.
5. Re-check by ID: the reviewer that raised each finding (`code-reviewer`, `security-auditor`, `motion-reviewer`, `accessibility-auditor`, `copywriter` or `seo-specialist`) gets those IDs and the fix diff only. Run `node .agents/core/bin/mca.mjs reviewed start <repo>`, with the review's `--base` if it had one, before them and `reviewed record <repo> --snapshot <id> --open <must-fix still open>` after, as `mca-review` says. Every file `start` lists goes in that diff, also one the fix pass did not name.
6. Move each confirmed card under `## Fixed` with what now works and how it was proved, and update the checklist row. A finding that fails the re-check stays open and goes to the owner as a decision; there is no third round without them.

## Reply

```
<n> of <m> fixed
Gate: related tests <command> -> pass; full gate still owed
1. <ID> fixed: what now works
2. <ID> still open: what the owner decides
Next: <one action>
```

## Rules

- Fix only the listed findings. Anything else goes to `next-paths.md`.
- No commit, push or pull request.
