---
name: mca-cost
description: Shows what this chat used, by the lead and each subagent, in tokens and estimated cost. Starts on "cost", "how much did this use" or "how many tokens".
---

# Cost

## When to use

The owner asks, such as "how much did this use", or types `/mca-cost`, to see where this chat's tokens went and how much of the current usage window it used.

## Steps

1. Without a Claude Code session id (Antigravity, or `CLAUDE_CODE_SESSION_ID` unset), reply `Token usage is not available here: no Claude Code session id. Antigravity keeps no usage record the kit can read.` and stop.
2. Run `node .agents/core/bin/mca.mjs cost`. With `--json` only when the owner asked for it.
3. Relay the output as is: the table, the total, the subagent count, the footer and the `This chat:` line. Add no summary of the chat and no advice.

## Reply

```
<the command's output, unchanged>
Next: nothing
```

## Rules

- The numbers are an API-equivalent estimate from list prices, not a bill; a `?` means the model is not in the price table and only tokens are known.
- With fresh figures saved by `mca.mjs statusline`, the `This chat:` line is an estimate of this chat's part of the account limits: its share of the usage found in local transcripts × the account's used %. Without them it is only the local share, and the limit itself needs `/usage`.
- Never read or open a transcript yourself; the command is the only reader.
