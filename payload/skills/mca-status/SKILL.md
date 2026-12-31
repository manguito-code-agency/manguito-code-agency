---
name: mca-status
description: Shows a topic's status board from its checklist: done, left, your calls and the next step. Starts on "status", "where are we" or "what is left". Read only.
---

# Status

## When to use

The owner asks where a topic stands, such as "status" or "what is left", or types `/mca-status [topic]`.

## Steps

1. Find the checklists: `<topic>/CHECKLIST.md` under `gates.checklist.humanPlanDir` in `.agents/kit.json`, else `.agents/state/human-plan/`. Take the topic named, else the most recently changed checklist with an open row, else the most recently changed one. With none, reply `Nothing to show: no checklist yet.` and stop. A topic that has none: say so and list the topics that do.
2. Read that checklist and, when present, the same folder's `FINDINGS.md`. A row counts toward `<n>` only when its status starts with `done`, `skipped`, `replaced` or `cancelled`. A `waiting` row is not done: it goes under Your calls and is counted in `<w>` (leave that part out when none); `canceled`, `dropped` and `n/a` rows are closed but not counted in `<n>` or `<m>`; every other row is left.
3. Reply with the shape below, from the files only. Never fill a gap from memory or guess a status.

## Reply

```
<topic>: <n> of <m> steps done, <w> waiting for you (updated <date>)
1. Done: <step id and title, with its proof>
2. Left: <step id and title, status as written>
3. Your calls: <waiting rows and open Gap questions>, or "none"
4. Other topics with open rows: <names>
Next: <the first running or todo step, or the first of your calls>
```

## Rules

- Read only. Never write, edit, run a build or start an agent.
