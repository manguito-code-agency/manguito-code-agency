---
name: mca-review
description: Review a finished change in at most two rounds. Parallel code, security, motion, accessibility, copy, SEO and checker passes, stable finding IDs, one fix pass, then a round that only confirms the IDs.
---

# Review

## When to use

After a builder hands back a change and its related tests pass, before the final gate. Small look-only changes are not reviewed one by one: they gather in the working tree and get one review of the whole difference, before the commit or when the owner says the look is final. `mca-checkpoint`, `mca-draft` and `mca-ship` run this review themselves when it is missing.

## Review record

The kit keeps, outside the repo, what of each repo was reviewed. Per changed repo:

1. Before the reviewers start: `node .agents/core/bin/mca.mjs reviewed start <repo>`, with `--base <branch>` when the skill that started this review has one. It prints a snapshot id, the base commit and the files changed since the last recorded review. Every listed file goes into the diff the reviewers get (`git diff <base> -- <paths>`, new files read whole). `code-reviewer` reads all of them; each other reviewer only those in its area, so one whose area did not change since its last look is not started.
2. After each round: `node .agents/core/bin/mca.mjs reviewed record <repo> --snapshot <id> --open <n>`, with the id that round's `start` printed, where `<n>` counts the 🔴 findings still open (also those `start` says are open in the last record) and a security pass that does not say PASS. It records the files as they were at `start`, so a later edit counts as not reviewed. Run it only when the reviewers read what was listed. When it refuses the id (another chat started a review of this repo), run `start` again, have the reviewers read only what changed since they looked, and record the new id.

`node .agents/core/bin/mca.mjs reviewed check <repo>` answers `ok` or `refuse` with the files. No record (work done outside the kit, or before it kept one) means review it now.

## Steps

1. `reviewed start` as above. Round 1, in parallel and each in a fresh agent with a self-contained brief (diff location, plan path, topic):
   - `code-reviewer`, always.
   - A checker click-through of the changed flow (`web-checker` or `device-checker`), only for changes with a screen. Key states only, one capture per round. See `mca-visual-qa`.
   - `security-auditor`, when the change touches auth, money, personal data or access control.
   - `motion-reviewer`, when the change animates anything. See `mca-review-motion`.
   - `accessibility-auditor`, for a new screen, form or custom control.
   - `copywriter` in review mode, when copy is added or changed.
   - `seo-specialist`, for a public web page.
2. The lead gives every finding an ID `<TOPIC>-<n>` the first time it appears and never renumbers. Record cards in `.agents/state/human-plan/<topic>/FINDINGS.md` (template in `.agents/core/templates/human-plan/FINDINGS.md`).
3. One fix pass for all findings, by the builder role. Hygiene (comments, casts, duplicated blocks, placement, naming) is fixed in the same pass.
4. Round 2: `reviewed start` again (same `--base`), so the fix diff is what it lists. The reviewer receives the IDs and the fix diff only, confirms each ID, and reads nothing else. Mark each card fixed with a line saying what works now and how it was proved.
5. No round 3 without the owner. Anything still open goes to the owner as a decision. A finding the owner accepts as it is no longer counts: run `reviewed record <repo> --open <n>` with no `--snapshot` and no `start`; it changes only the count and marks no file as reviewed.

Only when `tracker.deferredIssues` is `true` in `.agents/kit.json`: each finding the owner defers becomes an issue. Read `.agents/core/templates/tracker/calls.md`, call `create` with the card as title and body, and write the ID or `staged` on the card so it is not filed twice. A Risk or security finding is filed only on the owner's yes, because the tracker may be public. With `no tracker provider; skipped`, say nothing.

## Finding kinds

| Kind    | Means                                            | Shown as                                      |
| ------- | ------------------------------------------------ | --------------------------------------------- |
| Bug     | Works wrong for a user, money or data            | Card: what breaks, for whom                   |
| Risk    | Someone could abuse it or operations could break | Card: who could do what                       |
| Gap     | The plan or tests missed something               | Card: Assumed, Reality, Cost, Decision needed |
| Hygiene | Comments, casts, duplicate blocks, naming        | Count only, fixed in the round                |

Severity (🔴 must fix, 🟡 should fix, 🟢 optional) applies to Bug and Risk only. Cards use plain words: no file paths, error codes or commit ids; those stay in the reviewer's report.

## Rules

- Reviewers are read-only and never edit.
- A change is ready only when every gate is green, no 🔴 is open and any required security pass says PASS.
