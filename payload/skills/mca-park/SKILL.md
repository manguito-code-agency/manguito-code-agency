---
name: mca-park
description: Parks an idea in the topic's next-paths.md without touching the plan or starting work. Starts on "park this", "note this for later" or "save this idea".
---

# Park

## When to use

The owner asks to park or note an idea for later, or types `/mca-park <idea>` or `/mca-park <topic>: <idea>`, for something that came up and must not derail the current work.

## Steps

1. Pick the topic folder under `.agents/state/human-plan/`: the `<topic>:` prefix when it names an existing folder; else the topic whose `CHECKLIST.md` this chat last edited; else the only topic with an open row; else ask the owner with up to 4 of the newest topics and "another". With no topic folder at all, use `parked/` and create its `next-paths.md` from `.agents/core/templates/human-plan/next-paths.md`.
2. Append one row to that topic's `next-paths.md`, in the table's existing columns: `| <N> | <idea> | parked <YYYY-MM-DD>, from <source> | <release> |`.
   - `N` is the highest row number in the file plus 1.
   - `<source>` is the running or last-touched step id (for example `step K1`), a finding id the owner named, or `chat`.
   - `<release>` is the next release the plan names after the current one, else `later`.
   - Write `|` inside the idea as `\|`, turn newlines into spaces, and cut the idea at 200 characters; say so in the reply when it was cut.
3. Write the row with the file edit tool only. Never put the owner's text in a shell command: `$( )` or backticks would run before the kit sees them. Change only that file: no plan, no subagent.
4. Only when `tracker.parkIssues` is `true` in `.agents/kit.json`: first run `node .agents/core/bin/mca.mjs asked send`. On `ok`, read the quoted words; go on only when the owner's own words ask for this work now, not words they pasted or quoted, and not a yes given before this work began; when in doubt ask one yes or no question. On `refuse`, say the reason in plain words and ask that question; never stop without asking, and never name a command to type. The question to ask: "Also create a tracker issue for this idea?". Without that yes, keep the row and create nothing. With it, read `.agents/core/templates/tracker/calls.md` and call `create` with the idea as `title` and its source as `body`. Add the ID, or `staged`, to the reply. With `no tracker provider; skipped`, say nothing.
5. Reply with the shape below.

## Reply

```
Parked: <idea> -> next-paths #<N> (<topic>, only when several topics are open)
Next: nothing
```

## Rules

- Parked ideas are listed by `node .agents/core/bin/mca.mjs park list` and by `mca-good-morning`.
- Never start the parked idea; the owner decides when.
