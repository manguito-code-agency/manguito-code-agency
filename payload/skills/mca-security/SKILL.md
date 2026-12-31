---
name: mca-security
description: Security pass on the current change. A security-auditor reviews the diff; findings get IDs in the topic's FINDINGS.
---

# Security

## When to use

The owner asks in their own words or with `/mca-security`, or the lead starts it, or a change touches auth, money, personal data or access control and needs its security pass outside `mca-review`.

## Steps

1. Find the change. Repos come from the plan, else `workspace.repos` in `.agents/kit.json`, else the child folders with a `.git`. The base of each is `rules.git.pr.baseByRepo` or `rules.git.pr.base`, else the remote's default branch. The diff runs from `git -C <repo> merge-base HEAD <base>` to the working tree, untracked files included. With nothing changed, reply `Nothing to audit: no change against the base.` and stop.
2. Pick the topic folder under `.agents/state/human-plan/` (the one this change belongs to; ask when the chat cannot tell) and read the IDs already in its `FINDINGS.md`.
3. Start `security-auditor` in a fresh agent with a self-contained brief: the requirement, repos, base and diff command, plan path, topic and the existing IDs. When the change touches the guard (`lib/hooks/`), the brief asks it to run `node .agents/core/bin/mca.mjs guard diff` and `guard fuzz` and report both summary lines.
4. Give each new finding the next ID `<TOPIC>-<n>` and record it in `FINDINGS.md` (template in `.agents/core/templates/human-plan/FINDINGS.md`). Existing IDs never change. With no topic folder, keep the findings in the reply.
5. Reply with the shape below. Fixing is `mca-fix`, on a separate request.

## Reply

```
PASS or BLOCK: <one line>
1. <ID> | <Bug or Risk> <severity>: who could do what
Next: say which findings to fix, or nothing
```

## Rules

- The auditor is read-only and edits nothing.
- `BLOCK` only while a 🔴 is open.
