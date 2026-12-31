---
name: mca-stop
description: Stops this chat's running subagents and background jobs and marks their rows stopped. Starts on "stop", "stop everything" or "cancel the agents". The chat stays open.
---

# Stop

## When to use

The owner asks to stop the running work, such as "stop everything", or types `/mca-stop`, to halt running work now and keep talking in this chat. To save the chat for a later session, the owner uses `mca-see-ya`.

## Steps

1. Stop every running subagent, background shell, monitor and workflow of this chat with the harness's stop tool: Claude Code `TaskStop` with the task id (it also takes a background agent by id or name), Antigravity `manage_task`.
2. For each one, note what it left: `git status --short` in the repos its brief named, and whether its output already holds a usable report.
3. In each topic's `CHECKLIST.md`, change its row to `stopped (<what it left>)` and move the Updated line. Write no brief, no `RESUME.md` and nothing on the pile.
4. Reply with the shape below.

## Reply

```
Stopped: <n> (<names>), or "Nothing was running"
1. Left: <per stopped item, what it left>
2. Checklist: <rows changed>
Next: say "resume <step>" or "cancel <step>"
```

## Rules

- Stop only this chat's own tasks.
- Never discard what a stopped job left; the owner decides.
