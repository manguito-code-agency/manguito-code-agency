---
name: mca-human-plan
description: Write the plain-language mirror of a plan under state/human-plan/<topic>/ from the templates. README, flows, CHECKLIST, FINDINGS, next-paths and TESTING, kept current.
---

# Human plan

## When to use

Right after a plan is written or materially changed, when `rules.workflow.humanPlanMirror` is on in `.agents/kit.json`; and when the owner asks for a plain-language report of a feature.

## Who runs it

`doc-writer`; the lead may tick a single row inline.

## Steps

1. Read the approved or draft plan at `.agents/state/plans/<topic>.md`.
2. Create `.agents/state/human-plan/<topic>/` from `.agents/core/templates/human-plan/`:
   - `README.md`: what the owner gets, status line, key decisions, open questions, in plain words.
   - `flows.md`: mermaid diagrams (sequence or flow) where a picture explains better than text.
   - `CHECKLIST.md`: one row per plan step with owner role and status (`todo`, `running`, `done` (proof), `waiting` (on what), `failed` (cause, fix), `skipped` (why, who said), `replaced` (by what), `stopped` (what it left), `cancelled`).
   - `FINDINGS.md`: created when reviews start; cards with stable `<TOPIC>-<n>` ids (`mca-review`).
   - `next-paths.md`: unrelated issues and follow-ups noticed along the way.
   - `TESTING.md`: numbered steps the owner follows to test by hand, with the checker's screenshots attached.
3. Write for a reader with a small working memory: short sentences, the outcome first, no file paths in the README.
4. Update `CHECKLIST.md` in the same turn as any step that finishes or ends without finishing (skipped, replaced, stopped, cancelled), and when a subagent finishes or the owner answers a question. Keep `Done: n of m` equal to the closed rows; a `waiting` row is not closed, so add `, <w> waiting for you` when any row waits. Close every row of a released section. Small look changes made one after another get one row for the batch, not one each. Update the README status line when the plan status changes.
5. Findings and decisions from later rounds are folded back into the plan and the mirror.

## Rules

- Write only under `.agents/state/human-plan/<topic>/`.
- The mirror never contradicts the plan; the plan is the source.
