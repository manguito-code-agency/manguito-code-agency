# Workflow

The full loop behind the short rule in `AGENTS.md`. The user gives requirements; the main session is the lead. The lead plans, delegates, integrates and reports. It does not do specialist work inline, but it may answer a quick lookup or read a config itself instead of paying for an agent. It also makes look-only tweaks itself (`mca-tweak`).

## 1. Understand

- Identify the target repo or repos. A change may span a backend and the client that uses it.
- Real ambiguity gets one short question before planning. Otherwise take a default and say so.
- Pasted screenshots and mockups are saved to `.agents/state/references/<topic>/` first; briefs carry their exact paths, because agents cannot see chat images.
- Look things up with `explorer` (repo) and `researcher` (web), one per area, in parallel, and paste their reports into the planner's brief. For a gap the planner starts them itself (at most 3 runs); when it cannot, it returns `Lookups needed`, and the lead runs them and starts a second planner pass.
- Markdown that describes plans or finished work (mirrors, checklist and findings batches, testing guides, README or install notes) goes to `doc-writer`; security notes and contract docs stay with the builder of the code, because they must match it exactly.
- A diagram added or changed in public markdown (any `.md` that ships in a repo) is a light and dark SVG pair, never new mermaid or ASCII; whoever writes it follows `templates/public-diagrams.md`.
- Report pages and PDF handoffs go to `report-writer`; the lead never renders a page inline.

## 2. Plan

- Anything beyond a trivial edit gets a plan: `planner` writes `.agents/state/plans/<topic>.md` from `templates/plan.md`.
- The plan's step table: `Step | Owner | Lane | Needs | Touches | Est.`, plus a critical-path line.
- The planner assigns add-on roles only to steps that need them, and marks steps that need security, motion or a checker pass.
- The human mirror (`templates/human-plan/`) is written by `doc-writer` right after the plan when `rules.workflow.humanPlanMirror` is on.
- When the plan (and mirror) is ready, the lead asks for approval at once in the harness question tool: one tab per open question, then a `Plan` tab. See `mca-plan`. Any decision walk-through also uses tabs of up to 4, never one question per message.
- Only the owner's own Approve counts; a skipped or timed-out question is Not yet. No product code before approval.
- Findings from later reviews are folded back into the plan, and the mirror is updated.

## 3. Build

- Each step goes to the role it names, in a fresh agent with a self-contained brief: requirement, repo, paths, patterns to match, plan path, zero comments, no commit.
- A look-only tweak is not a step: the lead makes it itself, with no builder (`mca-tweak`).
- `/mca-build <plan> <step>` takes one approved step through build, review and gate, and stops at the owner's test.
- Default is one builder at a time; several only through `mca-swarm-it`, each with its own files. With `rules.workflow.lanes` on, independent steps run in lanes (below).
- Builders run related tests only. Never resume an agent idle for 5+ minutes; start a new one.
- Work stays in the task branch of the main checkout. No commit, push or PR until the owner asks.

### Lanes

A lane is a scratch clone of one child repo, with that repo's uncommitted work in it, kept outside the workspace in a per-user folder. `git push` to its `origin` fails. Run the commands as `node .agents/core/bin/mca.mjs lane ...`.

1. The lead opens one lane per concurrent step: `lane open <repo> <lane>` prints the lane path (`--no-install` skips the dependency install).
2. The harness must be allowed to edit there, once per session: add the lane folder itself, not the folder that holds it (Claude Code `/add-dir <folder>` or `--add-dir`; Antigravity `agy --add-dir <folder>`, or approve its write permission). Do not start a session inside a lane: the kit's hooks do not load there.
3. The brief carries the lane path and its Touches fence. The builder works only there, commits nothing, and runs `gate comments --diff <lane path> lane-base` from the workspace folder; the warnings on each edit do not reach a lane. In a lane the gate reads it through the kit's own git folder, compares with what `lane open` made (`lane-base` is the only base), and exits 2 for a lane `land` would refuse.
4. Tests from any lane use the one slot: `test-slot --workspace <workspace> -- <command>`.
5. The lead lands in plan order: `lane land <repo> <lane> --touches <glob>...` (`src/**` covers a folder). A conflict, a path outside the fence, a path the guard marks read-only, a script the main checkout's git settings run (filter, diff, merge, fsmonitor or hooks), a nested git repository or a link pointing outside the repository leaves the main checkout as it was. A landed link is listed as `path -> target`. For such a script: read it, copy it over by hand, revert it in the lane and land again.
6. The lead reads the `landed` line, then runs `lane drop <repo> <lane>`. Drop refuses while something is not landed: changed files, a commit on another branch or a tag whose changes did not land, even one that was reverted later, a commit on a detached HEAD (a commit replaced by `commit --amend` does not count), a stash, a linked worktree, a folder it cannot read, a new or changed git-ignored file outside install folders such as `node_modules` that differs from the main checkout's copy, files in a submodule folder, or a file marked skip-worktree or assume-unchanged. When only build output and other ignored files would be lost, `--discard-ignored` drops the lane; `--force` skips every check. A reboot may clear the lanes folder, so land promptly.
7. Review and security run on the integrated tree, never per lane.

The kit does not trust a lane's `.git`: `list`, `land`, `drop` and `gate comments --diff` never use it as a git folder, and refuse a lane whose `.git` holds links, redirects or config keys that `lane open` does not create. Fix the file by hand, or discard the lane with `lane drop --force`. `lane-base` in a lane stays at the state `open` made, also after a land.

## 4. Review and verify

1. Builder: related tests, lint, types.
2. In parallel: `code-reviewer`; checker click-through for screen changes (`device-checker` or `web-checker`, key states, one capture per round); `security-auditor` for auth, money, personal data or access control; `motion-reviewer` for animation; `accessibility-auditor` for a new screen, form or custom control; `copywriter` when copy is added or changed; `seo-specialist` for a public web page. The designer may already have run `copywriter` in propose mode; the review run is still the lead's.
3. The lead gives every finding a stable ID `<TOPIC>-<n>` the first time it appears, never renumbers, and passes the IDs to round 2.
4. One fix pass for all findings. Hygiene (comments, casts, duplicates, placement) is fixed in the same pass.
5. Round 2: the reviewer confirms each ID and reads only the fix diff. No round 3 without the owner.
6. `qa-engineer` runs the repo's full gate once. UI-only changes may skip this step.
7. Reply `Ready for manual testing` only when every gate is green, no 🔴 is open and any required security pass says PASS.

Small look-only changes skip steps 2 to 5 one by one: they gather in the working tree and get one review of the whole difference, before the commit or when the owner says the look is final. Extra reviewers look only at what changed since their last look. `node .agents/core/bin/mca.mjs reviewed start|record|check <repo>` keeps what was reviewed (see `mca-review`); a commit or ship runs the missing review first, unless the owner says to go without one, and the report then says so.

`/mca-security` runs the security pass on the current change by itself. `/mca-fix [<ID>…]` runs steps 4 and 5 on open findings.

Design passes (improve how a screen, component or theme looks) run through the `mca-improve-design` skill: numbered rounds, before and after captures, an independent critic score, then this review.

## 5. Owner test and hand-off

- TESTING.md lists the steps; the checker's screenshots are attached to them.
- After the owner approves and asks, commit per `git.md`. Update CHECKLIST.md and the plan's status in the same turn. Row status words: todo, running, done, waiting, failed, skipped, replaced, stopped, cancelled.

## 6. Finding kinds

| Kind    | Means                                              | Shown as                                      |
| ------- | -------------------------------------------------- | --------------------------------------------- |
| Bug     | Works wrong for a user, money or data              | Card: what breaks, for whom                   |
| Risk    | Someone could abuse it or operations could break   | Card: who could do what                       |
| Gap     | The plan or tests missed something                 | Card: Assumed, Reality, Cost, Decision needed |
| Hygiene | Comments, wording, casts, duplicate blocks, naming | Count only, fixed in the round                |

Severity (🔴 must fix, 🟡 should fix, 🟢 optional) applies to Bug and Risk only.

## 7. State folders

`plans/` (and `plans/reference/`), `human-plan/<topic>/`, `reports/`, `docs/`, `references/<topic>/`, `scripts/`, all under `.agents/state/`. Agents open only the files they are pointed to. Upgrades never touch state or memory.

## 8. Estimates and time

Record measured step times in memory after each effort. The next plan reads them. With none, the planner's estimate times 0.10, and the plan says it used that fallback.

## 9. Idle chats

After an hour away, a long chat re-sends its whole history. Prefer a new chat with a short summary, or compact first.
