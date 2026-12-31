---
name: mca-tweak
description: Small change to how something looks, made right away. Starts on "a bit smaller", "more space" or "otro color", in any language. Not for redesigns, new parts or logic.
---

# Tweak

## When to use

The owner asks, in their own words and in any language, for a small change to how something looks: size, spacing, colour, or wording they already approved, in at most about 5 source files. They never have to type a command.

Not a tweak: a new part, a script or logic, sign-in, money, personal data, a new dependency, or more files than that. Those take the normal road (`mca-plan`, or `mca-improve-design` for a design pass). When in doubt, take the normal road.

## Who does what

The lead makes the change itself. No builder, no reviewer per tweak. The owner's request is the yes: no plan and no plan edit. A plan-first reminder on the edit is only a reminder; carry on.

## Steps

1. Read the repo's `AGENTS.md`, `CLAUDE.md` and rules if this chat has not. Find the source of the part; edit sources, never built files.
2. When the size or look is open, show a trial on screen first, outside the repo's sources, and let the owner pick. When the request is exact, apply it at once.
3. Apply it once, using the repo's tokens and shared styles.
4. One quick check: build only that part, then take one capture from the workspace root with `node .agents/core/bin/mca.mjs capture <url|file> --sizes <list> --screen <name> --state <name> --phase after --out .agents/state/references/<topic>/tweaks`. Add `--hover <css>` or `--focus <css>` for those states. Where capture cannot reach (a phone app, a sign-in, clicks), take one screenshot another way or say it was not seen.
5. Look at the picture. Check that tap areas stay 24 px or more (from the styles when the picture cannot tell), text stays readable and keyboard focus stays visible. When the request itself breaks one of these, say so in one line and still make it.
6. Reload the page the owner has open, or ask them to when no tool can.
7. Reply in two or three lines: what changed and where to look.

## Rules

- Messages that arrive while you work are collected and applied together, with one check.
- One row per batch, never per message, and only when the topic has a `CHECKLIST.md`.
- No full gate per tweak. The batch gets one review before it ships: see `mca-review` and the workflow rule.
- Zero comments. No commit, push or pull request.
