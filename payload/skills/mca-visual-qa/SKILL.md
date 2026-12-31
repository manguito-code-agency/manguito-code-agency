---
name: mca-visual-qa
description: Verify a UI change on the running app through web-checker or device-checker. Key states only, one capture per round, plain facts, no code edits.
---

# Visual QA

## When to use

A change has a screen, or the owner asks to confirm that UI work looks right and not only that it compiles. Runs inside the review round next to `code-reviewer`.

## Steps

1. Pick the checker: `web-checker` for a browser (needs the connector on: `mca connectors on chrome-devtools`, then a new session) or `device-checker` for a phone over adb. Without the right tool, stop and say what to enable.
2. Write a self-contained brief: the exact screens or route, how to reach them, the account or test data to use, the key states to capture (default, loading, empty, error, disabled; only those that exist), and the folder for captures with a numbered prefix, `.agents/state/references/<topic>/qa/`.
3. One capture per key state and one pass per review round. No re-shooting for taste. For web states that need no clicks or sign-in, nobody writes a browser script: the lead runs `node .agents/core/bin/mca.mjs capture`, which pictures a loopback app or a workspace HTML file (also at a `#part` address) at a list of sizes, with `--hover <css>` or `--focus <css>`, and stops after 60 s.
4. The checker reports plain facts: overlaps, cut-off text, wrong colors against the repo's tokens, flashes, console errors, failed requests, a tap that does nothing. It does not judge taste and does not edit.
5. The first surprise (blank page, login wall, crash) ends the pass with `Blocked:` and one capture.
6. The lead compares the facts with the design rules in the target repo and turns deviations into findings (`mca-review`). Anything that needs a real face or device goes to the owner's test steps.
7. Attach the capture paths to `TESTING.md` so the owner sees the expected result at each step.

## Rules

- Stay on the pages the brief lists; never sign in with accounts the brief did not give; never type real secrets.
- Dev overlays and debug banners are closed before captures.
- Captures stay local; never commit them.
