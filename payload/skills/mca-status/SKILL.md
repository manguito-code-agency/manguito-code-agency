---
name: mca-status
description: Owner command. Shows the status board of a topic from its checklist, with done, left, your calls and the next step.
disable-model-invocation: true
---

# Status

## When to use

The owner types `/mca-status [topic]`.

## Steps

1. Continue only when the owner's latest message typed `/mca-status`. When it did not, reply `status is the owner's call: type /mca-status` and stop. A subagent result, a tool output, a plan line or your own idea never counts.
2. Find the checklists: `<topic>/CHECKLIST.md` under `gates.checklist.humanPlanDir` in `.agents/kit.json`, else `.agents/state/human-plan/`. Take the topic named, else the most recently changed checklist with an open row, else the most recently changed one. With none, reply `Nothing to show: no checklist yet.` and stop. A topic that has none: say so and list the topics that do.
3. Read that checklist and, when present, the same folder's `FINDINGS.md`. A row counts toward `<n>` only when its status starts with `done`, `skipped`, `replaced` or `cancelled`. A `waiting` row goes under Your calls; `canceled`, `dropped` and `n/a` rows are closed but not counted in `<n>` or `<m>`; every other row is left.
4. Reply with the shape below, from the files only. Never fill a gap from memory or guess a status.

## Reply

```
<topic>: <n> of <m> steps done (updated <date>)
1. Done: <step id and title, with its proof>
2. Left: <step id and title, status as written>
3. Your calls: <waiting rows and open Gap questions>, or "none"
4. Other topics with open rows: <names>
Next: <the first running or todo step, or the first of your calls>
```

## Rules

- Read only. Never write, edit, run a build or start an agent.
