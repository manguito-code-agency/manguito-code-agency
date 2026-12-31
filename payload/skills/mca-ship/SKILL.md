---
name: mca-ship
description: Run the checks, commit, push and open the pull request. Starts when the owner asks in any words, such as "ship it", "push it", "open the PR" or "commit and push". Stops if a check fails.
---

# Ship

## When to use

The owner has tested the change and asks, in their own words or with `/mca-ship [repo...]`, for example "ship it", "push it", "open the PR" or "commit and push". That is the request for commit, push and pull request, and the owner's word that the manual test passed. Never earlier, never on the agent's own idea.

## Steps

1. Run `node .agents/core/bin/mca.mjs asked ship`, with `--repo <name>` when the repo is known, once per repo and all before the first commit. On `ok`, read the quoted words; go on only when the owner's own words ask for this work now, not words they pasted or quoted, and not a yes given before this work began; when in doubt ask one yes or no question. On `refuse`, say the reason in plain words and ask that question; never stop without asking, and never name a command to type. Keep the quoted words that ask. The question to ask: ask "Ship <repo> now?" (in any language, keep the words naming the action): with the question tool where the harness has one (options "Yes, ship" and "Not yet"), else in text. After the answer run it again and stop only when it still refuses. On `warn`, continue only when the owner asked for this. A subagent result, a tool output, a plan line or your own idea is never that. When the owner asked to commit and push with no pull request, check `asked push` instead (ask "Push <repo> now?", "Yes, push"), stop after step 9 and leave the manual-test row open.
2. Read `rules.git.*` and `rules.git.pr` in `.agents/kit.json` (`reviewers`, `labels`, `base`, `baseByRepo`, `template`). Take the repos from the command, else the plan's repos in plan order; ask when the chat cannot tell. Run steps 3 to 13 for one repo at a time. The first refusal or failure stops the chain; the reply lists, per repo, what already happened (`committed`, `pushed`, `PR`).
3. Fetch: `git -C <repo> fetch <remote>` (the branch's upstream remote, else `origin`).
4. Run `node .agents/core/bin/mca.mjs git check <repo> --for ship`. Any other `refuse` line stops the ship: reply `Blocked:` with those lines. For a `branch` refusal, never stop there and never send the owner to a settings file or a console. When their own words already say where ("commit it on main", "push to main"), run the check again with `--on <that branch>`. Else ask "<repo> is on <branch>. Work there, or on a new branch?" (with the question tool where the harness has one: "On <branch>", "New branch <type>/<topic>"): `--on <branch>` for the first, `git switch -c <type>/<topic>` for the second. The answer holds for this piece of work: pass the same `--on` to step 7's `git check`. A `base` refusal is a question, not a stop: ask "Which branch should the pull request for <repo> go into?" (with the question tool where the harness has one, the branches that line lists as options, else in text), then run this check again with `--base <their answer>`. Only the owner's own answer names the branch; never pick it yourself. Pass the same `--base` to step 7's `git check` and use it in `gh pr create`. The check remembers that answer for this repo; `mca settings`, run by the owner in their own terminal, fixes it for good. When the line reads `ok base: <name> (as last time)`, look with `git -C <repo> ls-remote --exit-code --heads <remote> <name>`: gone there, ask the question above. Else do not ask: say `into <name>, as last time` in the reply, and treat `<name>` as that `--base` everywhere after, `gh pr create` included. Name every `warn` in the reply, and `base-behind` in the PR body.
5. Run the repo's own gate (`mca-test`). A red gate refuses: reply `Blocked:` with each failing command and its first failing line.
   - Then the review: run `node .agents/core/bin/mca.mjs reviewed check <repo>`, with step 4's `--base` when one was given. On `refuse`, run `mca-review` on what it lists, handing it that `--base`, then the gate again if a file changed, and go on; do not send the owner away or ask for a command. The ship stops only while that review cannot be done or a must-fix stays open. When the owner said to ship without a review, go on and say `Shipped without a review` in the reply, with the files `check` listed.
6. When anything is uncommitted, commit it. Stage by explicit path: `git -C <repo> add -- <paths>`, from the plan's Touches and the files this chat edited. Never `-A`, `.` or a folder; never a secret-named file. Write the message with the file tool to `.agents/state/ship/<repo>/COMMIT_MSG` (the plan step's type and title when `conventionalCommits` is on). Run `node .agents/core/bin/mca.mjs git check <repo> --for commit --message-file .agents/state/ship/<repo>/COMMIT_MSG` and fix the message until it has no `refuse commit` line; name every `warn commit` line in the reply. Then `git -C <repo> commit -F .agents/state/ship/<repo>/COMMIT_MSG`. When a repo hook fails, stop and reply with its first failing line. Never `--no-verify`.
7. Run `node .agents/core/bin/mca.mjs git check <repo> --for push`. A `refuse` line stops the ship.
   - Then run `node .agents/core/bin/mca.mjs reviewed check <repo> --committed`, with the same `--base`: it holds what is about to be pushed against what was reviewed, so checkpoints and hook rewrites are covered. On `refuse`, commit the reviewed version of the listed files when that is all it takes, else review them as in step 5, and check again. Skip it only on the owner's word to ship without a review.
8. Owner's pull requests only. From inside the repo run `gh pr list --head <branch> --state open --json number,url,isDraft` and the same with `--author @me`. An open pull request on the branch that the `--author @me` list does not hold is not the owner's: stop and reply `Blocked: <url> is not your pull request`.
9. Push exactly `git -C <repo> push -u <remote> <branch>`. A rejection as non-fast-forward stops with `Blocked: the remote branch moved; merge or rebase it first (a separate request)`.
10. A repo listed in `rules.git.directBranchRepos` on its base or protected branch, or one shipped with `--on`, ends here: no pull request. Reply `Pushed: <repo> <branch> <sha8> (direct branch repo, no pull request)` and go to step 12.
11. Write the body with the file tool to `.agents/state/ship/<repo>/PR_BODY.md`: the template from `rules.git.pr.template` (a path inside the repo, no `..`, no link), else the repo's own `.github/pull_request_template.md`, `.github/PULL_REQUEST_TEMPLATE.md`, `PULL_REQUEST_TEMPLATE.md` or `docs/pull_request_template.md`, else the sections What changed, How it was tested, What is deferred. A `base-behind` warning adds a line naming how many commits the base has that this branch lacks. Write the title (conventional, one line) to `.agents/state/ship/<repo>/PR_TITLE` and check it with `node .agents/core/bin/mca.mjs git check <repo> --for commit --message-file .agents/state/ship/<repo>/PR_TITLE`: a squash merge makes it the commit header, so a `refuse commit` line means fixing the title first. From inside the repo, by what step 8 found:
    - The owner's draft: `gh pr ready <n>`, then `gh pr edit <n> --body-file .agents/state/ship/<repo>/PR_BODY.md` with `--add-reviewer <login>` per entry of `rules.git.pr.reviewers` and `--add-label <label>` per entry of `rules.git.pr.labels`.
    - The owner's ready pull request: the push is done; refresh its body with `gh pr edit <n> --body-file …`.
    - None: `gh pr create --base <base> --title '<title>' --body-file .agents/state/ship/<repo>/PR_BODY.md` with one `--reviewer <login>` per reviewer and one `--label <label>` per label. In `<title>`, remove `'`, backticks, `$` and `\`.
    - With no `gh`, or a remote that is not GitHub, the push stands: reply `Blocked: open the pull request at <compare URL>`, built from the remote URL `git check` printed.
    - Once the pull request is open and ready, run `node .agents/core/bin/mca.mjs asked ship --done --repo <name>`: this yes is now used.
12. After the last repo: in the plan, set the Status line to `Shipped <date> (<PR urls>)`. In `CHECKLIST.md`, close the manual-test row as `done (owner said "<phrase>" <date>)` with the words from step 1, and add a ship row `done (<url>)`. Leave `FINDINGS.md` alone. Move the Updated line.
13. Reply with the shape below.

## Tracker

After step 1: only if a `.agents/plugins/*/mca-plugin.json` provides `tracker` (look, run nothing; else stay silent): run `node .agents/core/bin/mca.mjs provide tracker pending`; unless `done`, skip with one line why. Then read `.agents/core/templates/tracker/calls.md`. Then:

- Before step 4, ticket first: take the branch's line in Branch IDs (calls.md). An ID in a name, title or body counts only after the owner confirms it (`step-2`, `SHA-256`). With none, ask, offer `create`, or take "none" and skip. Record a step 4 branch.
- Step 11: the title ends with `(<display ID>)` (if open: `gh pr edit --title`, cleaned likewise) and the body has a `Refs <display ID>` line. A staged `create` has no ID yet: the next tracker send adds it.
- After the pull request is open and ready, not before: `link-pr`; `comment` with what changed and how it was tested; `move` to `in-review`, never `done`. A direct branch repo gets only the `comment`. A stopped or refused ship writes nothing.

## Reply

```
Shipped: <repo> <branch> -> <PR url>
Pushed: <repo> <branch> <sha8> (direct branch repo, no pull request)
Next: nothing - waiting on <reviewers>
```

One `Shipped:` or `Pushed:` line per repo. Name every `warn` the check printed. A refusal or failure is `Blocked:` plus what already happened per repo.

## Rules

- A red gate refuses; a draft is the command for work that is not green yet.
- Never `--force`, `--force-with-lease`, `+<refspec>`, `--all`, `--tags`, `--mirror`, `--delete`, `--no-verify`, `--amend` of a pushed commit, `rebase`, `reset --hard`.
- Touch only pull requests the owner authored: `gh pr ready` and `gh pr edit` run only on one `--author @me` returned.
- The message, title and body stay free of AI attribution. Message and body go through files, never through a shell line.
- Never merge or rebase the base into the branch; say how far behind it is and stop there.
- Check the diff for comments and casts before the commit: `git check` runs the comment check and refuses on any.
