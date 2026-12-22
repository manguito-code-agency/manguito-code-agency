---
name: mca-explore
description: Cheap codebase lookups through the explorer role. Finds where something lives, how a pattern is used, and which files a change would touch. Read-only.
---

# Explore

## When to use

"Where is X", "how is Y done here", "which files would this touch", or before planning in an unfamiliar repo. A one-file lookup the lead can answer in a single read needs no agent.

## Steps

1. Write a brief with one question, the repo, and the folders to search. Ask for facts with `path:line`, not opinions.
2. Start `explorer`. It reads and searches only.
3. Use the answer in the plan or the next brief. Pass the exact paths on; builders open only those files.
4. For several independent questions, start one explorer per question in parallel.

## Rules

- Explorer never edits and never runs build or test commands.
- Explorer looks at repos only. A web question goes to `researcher`, with a brief that holds the question and no repo or workspace text.
- Never load a whole state folder. Point at the file you need.
- The report lists every fact found, ranked, with the path first.
