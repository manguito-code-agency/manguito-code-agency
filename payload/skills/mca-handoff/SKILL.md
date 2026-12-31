---
name: mca-handoff
description: Writes a resume brief so a second chat can continue while this one keeps working. Starts on "handoff" or "continue this in another chat". Stops nothing.
---

# Handoff

## When to use

The owner asks for a handoff, such as "continue this in another chat", or types `/mca-handoff [slug]`, usually to open a second chat on another harness or model while this one keeps working. The optional slug names the work; without one, use the kebab-case name of the topic.

## Steps

1. Stop nothing and take nothing from the pile. Note every subagent and background job still running, with the files its brief touches.
2. For every effort this chat worked on that has `.agents/state/human-plan/<topic>/`, bring it up to date as `mca-see-ya` step 3 does: `CHECKLIST.md` ticks with proof, `RESUME.md`, `FINDINGS.md` and `next-paths.md`, the owner's decisions folded into the plan, and a memory entry through `mca-memory` when a lasting rule came up. Rows of work still running stay `running`.
3. Write the brief from `.agents/core/templates/see-ya/brief.md`, with one more frontmatter line, `kind: handoff`, and one more section after "Next steps", "Still running in the first chat": each agent or job with the files its brief touches. "Rules that bind this work" always gains: "The first chat is still working. Do not edit the files under Still running until it reports them done; write only your own topic's files."
4. Write it to `.agents/state/see-ya/handoff/<YYYY-MM-DD-HHMM>-<slug>.md`. The same slug replaces the earlier file. A handoff brief is never on the resume pile: `mca-good-morning` does not list it and cannot take it.
5. Reply with the shape below.

## Reply

```
Handoff brief: <absolute path>
1. Still running here: <agents and jobs, or "nothing">
2. Updated: <files>
Next: open a second chat (another harness or model) in <workspace> and tell it: read <absolute path> and continue from it
```

## Rules

- Write only under `.agents/state/` and, through `mca-memory`, the memory store.
- The brief points to files; it never copies what they hold.
- Never put secrets, tokens, passwords or personal data in the brief.
- The checkout is not locked: the brief names what the first chat is still editing, and the second chat keeps off those files.
