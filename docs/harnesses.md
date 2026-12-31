# Harness support

v1 supports Claude Code and Antigravity. The other harnesses are researched and kept behind an adapter seam; none of them is built.

Facts verified 2026-12-01. Harnesses change fast; check their docs before relying on a detail.

## v1

| Harness                  | Always-on file                                                                         | Skills                                                      | Agents                                                                       | Hooks                           |
| ------------------------ | -------------------------------------------------------------------------------------- | ----------------------------------------------------------- | ---------------------------------------------------------------------------- | ------------------------------- |
| Claude Code              | `CLAUDE.md`, with `@path` imports. `AGENTS.md` is read only when no `CLAUDE.md` exists | `.claude/skills/<name>/` only; `.agents/skills` is not read | `.claude/agents/<name>.md` (`model`, `effort`, `tools`)                      | `.claude/settings.json` `hooks` |
| Antigravity (app, `agy`) | `AGENTS.md`, `GEMINI.md`, `.agents/rules/*.md`; 24 KB cap per file                     | `.agents/skills/<name>/SKILL.md`                            | `.agents/agents/<name>/agent.md` (`model`, `mainAgent`, `subagent`, `tools`) | `.agents/hooks.json`            |

### What the kit writes

| Part        | Claude Code                                                                         | Antigravity                            |
| ----------- | ----------------------------------------------------------------------------------- | -------------------------------------- |
| Always-on   | `CLAUDE.md` block: `@AGENTS.md`, then `@.agents/memory/MEMORY.md`                   | `AGENTS.md` block                      |
| Agents      | `.claude/agents/<name>.md`                                                          | `.agents/agents/<name>/agent.md`       |
| Skills      | `.claude/skills/<name>` links to `.agents/skills/<name>`                            | `.agents/skills/mca-<name>` (native)   |
| Settings    | `.claude/settings.json` (merged), `.mcp.json`                                       | `.agents/hooks.json` (kit-owned)       |
| Allow rules | `permissions.allow` in `.claude/settings.json`, when `permissions.defaults` is `on` | printed, never written (below)         |
| Models      | `opus`, `sonnet`, `haiku` per tier                                                  | `inherit`, `inherit`, `flash` per tier |
| Effort      | `low`, `medium`, `high`, `xhigh`                                                    | not written; follows the lead session  |

An empty tier in `kit.json` omits `model`, so the agent inherits the session's model. The fast tier holds six roles: `explorer`, `researcher`, `doc-writer`, `report-writer`, `device-checker` and `web-checker`; on Antigravity they run on `flash`.

Antigravity accepts only the model aliases `inherit`, `flash_lite`, `flash` and `pro`; an agent with any other model is skipped, so the kit rejects other values at `sync`. It has no per-agent effort field, so subagents follow the effort of the lead session. Only `planner` and `security-auditor` (tier `deep`) appear in the agent picker (`mainAgent: true`); the other roles are subagent-only. Overlay roles named `self`, `browser`, `research`, `deepagent` or `review-agent` are refused because Antigravity reserves those names. The lead's `invoke_subagent` calls omit `Model` and never pass `inherit`.

To reach Gemini 4 Neon, run the lead on it; every `inherit` role follows. For Carbon or Claude Opus on a deep role, open it as its own session: `agy --agent planner --model <id from agy models>`. Details: [contracts.md](contracts.md) section 4. Model behaviour follows Google's public docs at antigravity.google/docs.

Antigravity's legacy tool names `grep_search`, `find_by_name` and `list_dir` left its default tool set in CLI 1.2.7 but still work when listed; the kit does not map them, and `mca doctor` warns about a mapped name it does not know.

### Allow rules

With `permissions.defaults: "on"` the kit adds read and check commands to `permissions.allow` in `.claude/settings.json`, as `Bash(<rule>)` and, on Windows, also `PowerShell(<rule>)`. With the `frame-trace` plugin installed this includes its viewing tools and `adb devices` (group `phone-view`). Claude Code applies project allow rules only after you accept its folder trust prompt for the workspace.

Antigravity keeps its allow rules in its own settings, so the kit never writes them. `mca init`, `mca update` and `mca permissions show --antigravity` print the lines to add. A rule with a trailing `*` prints as `command(<prefix>)` on macOS and Linux and as `command(regex:<escaped prefix>( .*)?)` on Windows; an exact rule prints as `command(regex:<escaped command>)` everywhere; a rule already covered by a starred one is left out; tool rules such as `WebSearch` and `WebFetch` are not printed. Examples: `command(pnpm lint)`, `command(regex:cargo test)`, `command(regex:pnpm lint( .*)?)`. The forms come from `harnessForms` in `payload/core/permissions.json`.

On Claude Code 2.1.295 or newer the guard hook entry carries `onFailure: "block"`, so a guard that times out or crashes blocks the call; older versions let it continue (`mca doctor` shows `guard-timeout`). Antigravity has no such field.

### Resume pile

`mca-see-ya` and `mca-good-morning` work the same on both harnesses. Both run `node .agents/core/bin/mca.mjs see-ya list` as the first step of the skill. Neither uses dynamic context. These two have a frontmatter of `name` and `description` only; the four owner-only skills add one key (next section).

### Owner commands

A commit, a push, a pull request and a tracker send need the owner's words: `mca-checkpoint`, `mca-draft`, `mca-ship`, `mca-issues` (send) and `mca-issue` (new) run `node .agents/core/bin/mca.mjs asked <name>`, which reads the record the `ownerAsk` gate wrote (contracts.md section 11). The other commands need no check.

| Part                           | Claude Code                                                                                                      | Antigravity                                                                          |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Owner-only key                 | No kit skill carries `disable-model-invocation`, so plain words start every skill                                | The same                                                                             |
| Pick in the question tool      | `AskUserQuestion`: recorded from the harness's result                                                            | Not recorded; the owner answers in text, such as `yes, ship`                         |
| Text the `ownerAsk` gate reads | `UserPromptSubmit` payload `prompt`                                                                              | `PreInvocation` payload `lastUserInput`, first invocation of the turn                |
| Calling a command              | Type `/mca-<name> <args>`                                                                                        | Type the same text in the message box, or name the skill                             |
| Record of the owner's ask      | One record per Claude session and workspace                                                                      | One per chat with its id; else this workspace's last 10 minutes, any chat            |
| `/mca-cost`                    | Works: the session id comes from `CLAUDE_CODE_SESSION_ID` and the transcripts are under the Claude config folder | Not available: no session id and no usage record the kit can read; the skill says so |
| `/mca-stop` stop tool          | `TaskStop`                                                                                                       | `manage_task`                                                                        |

The `asked` command and the hook must resolve the same hooks folder (`$TMPDIR/mca-hooks-<uid>/`). Under a sandbox that changes `TMPDIR` for the agent's shell, the record is not found and `asked` refuses every command; set `MCA_HOOKS_DIR` so both use one folder.

### Swarm

`mca-swarm-it` starts several agents in the same folder: no worktree isolation on Claude Code, the `inherit` workspace on Antigravity. Claude Code documents 64 agents at once, or 32 on a computer with 4 GB of memory or less; Antigravity documents no number. The kit's own limit is `rules.workflow.maxAgents`, kept by the lead because the kit cannot count running agents. What the agents used is shown on Claude Code only.

### Commit messages

The `commitMessage` gate checks `git commit` in shell calls (contracts.md section 11):

| Shell      | Claude Code                                                                                                                       | Antigravity                  |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| Bash       | Read: `-m`, `-F <file>` and the `"$(cat <<'EOF' ...)"` form                                                                       | Same checker (`run_command`) |
| PowerShell | Read part by part for `git commit` with `-m` or `-F`; a here-string (`@' ... '@`), `--%` and anything the reader cannot split ask | n/a                          |

An `ask` is a confirmation prompt on Claude Code. Antigravity gets `{ "decision": "ask" }`; how it treats that is not verified.

### Asking the owner

The lead asks for plan approval, the plan's open questions and the report style in the harness's question tool, not in prose. The rules are in the `mca-plan` skill ("Asking for approval").

| Part               | Claude Code                                                                                                          | Antigravity                                                                                                            |
| ------------------ | -------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Tool               | `AskUserQuestion`                                                                                                    | `ask_question`                                                                                                         |
| Shape              | Up to 4 questions per call, each a tab with a header of 12 characters or fewer and 2 to 4 options                    | An interactive modal with options, a write-in and Submit or Skip; whether several questions are tabs is unconfirmed    |
| Write-in           | The harness always adds an "Other" row and a notes field                                                             | The write-in is built in; the kit adds no "other" option                                                               |
| Recommended option | Listed first, with ` (Recommended)` appended                                                                         | Listed first, with `(Recommended) ` prefixed                                                                           |
| Round size         | At most 4 tabs per call; the `Plan` tab rides in the last round, or alone after a full one                           | Same rounds of 4                                                                                                       |
| Not yet            | A skipped tab, a dialog closed by `askUserQuestionTimeout`, or a write-in on the `Plan` tab                          | A skipped tab, an auto-answer (`skipped=true`, which happens in non-interactive mode), or a write-in on the `Plan` tab |
| No tool            | The same questions as a numbered list in text, recommended option first, ending `Reply approve, revise, or not yet.` | Same                                                                                                                   |

Only the owner's own `Approve` on the `Plan` tab starts a build; everything counted as Not yet builds nothing. Antigravity's own Implementation Plan artifact (the Proceed button) lives in the conversation and does not replace the kit's approval. The hook adapters already map `ask_question` to the normalized `ask` tool.

### Hook events

| Normalized      | Claude Code      | Antigravity                                    |
| --------------- | ---------------- | ---------------------------------------------- |
| `pre-tool`      | PreToolUse       | PreToolUse                                     |
| `post-tool`     | PostToolUse      | PostToolUse (queue) and PostInvocation (drain) |
| `prompt`        | UserPromptSubmit | PreInvocation                                  |
| `stop`          | Stop             | Stop                                           |
| `session-start` | SessionStart     | SessionStart                                   |

How a gate result reaches each harness:

| Result  | Claude Code                                                                         | Antigravity                                                      |
| ------- | ----------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `block` | `permissionDecision: "deny"` with a reason; on prompts and stop `decision: "block"` | `{ "decision": "deny", "reason": ... }`                          |
| `ask`   | `permissionDecision: "ask"`                                                         | `{ "decision": "ask", "reason": ... }`                           |
| `warn`  | `additionalContext` (`systemMessage` on stop)                                       | queued, then injected as `injectSteps` after the next invocation |
| `pass`  | no output                                                                           | `{}`; `{ "decision": "allow" }` on pre-tool and stop             |

Antigravity's PostToolUse can only return `{}`, which is why warnings go through a queue. PreInvocation has no `decision` field: a prompt is blocked with an `errorMessage` step plus `terminationBehavior: "terminate"`. The checklist gate blocks the Claude Stop event once (never when `stop_hook_active`); Antigravity's Stop hook cannot hold the turn, so the same message is queued and injected on the next invocation. The gate acts only for the session that works on a checklist and waits while that session has a background agent running (contracts.md, `gates.checklist`). Changed files only add a reminder to the next prompt; files brought in by `lane land` count, other shell writes are not seen. It holds only while the checklist is unsaved this turn, when a subagent finished, an `AskUserQuestion` was answered or the owner used a status word; it reads the transcript tail from the harness's `transcript_path` (Claude) or `transcriptPath` (Antigravity). Its two consistency checks (a `Done: n of m` that disagrees with the rows, rows not done under a released or shipped heading) only warn on both harnesses. The Antigravity transcript shape is not verified, so there only the status-word trigger is certain. The hook core ships as `mca.mjs hook`; the adapter contract is in [contracts.md](contracts.md) section 11.

### Windows

| Part                | Claude Code                                                                                                                                                                                                                                                                                                  | Antigravity                                        |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------- |
| Hook command        | Exec form (`command: node`, `args`), no shell, on every OS. Needs Claude Code 2.1.139 or newer; `mca doctor` checks it.                                                                                                                                                                                      | `node ./core/bin/mca.mjs hook ...`                 |
| Shell tools guarded | Bash (Git Bash paths such as `/c/...` are read as `C:/...`), PowerShell and Monitor                                                                                                                                                                                                                          | Same checker; Antigravity on Windows is unverified |
| PowerShell guard    | A subset: redirects, write and delete cmdlets, nested shells, `cmd /c` (read part by part). Anything it cannot read gets `ask`.                                                                                                                                                                              | n/a                                                |
| Shells read         | Nested `sh`, `bash`, `zsh`, `dash`, `ash`, `hush`, `posh`, `rbash`, `yash` and the ksh family; best-effort `csh`, `tcsh` and `fish`; `su`/`runuser`/`script` with `-c`; `.exe`, `.cmd`, `.bat`, `.ps1` and `.com` names (Git Bash `bash.exe`); `cmd /c` and `cmd //c` from bash. Nesting deeper than 3 asks. | Same checker                                       |
| Skills and `core`   | Copies, refreshed by `mca upgrade`. Third-party skills get a copy under `.claude/skills/`.                                                                                                                                                                                                                   | Copies                                             |

## Later

Not built. Each needs one compiler target and one hook adapter (the seam in [contracts.md](contracts.md) section 12); the gates and the core do not change.

| Harness    | Always-on                                       | Skills                       | Agents                      | Hooks                                                                       |
| ---------- | ----------------------------------------------- | ---------------------------- | --------------------------- | --------------------------------------------------------------------------- |
| Codex CLI  | `AGENTS.md`                                     | `.agents/skills`             | `.codex/agents/<name>.toml` | `.codex/hooks.json`, Claude-shaped; hooks need trust and re-trust on change |
| Gemini CLI | `GEMINI.md`; `AGENTS.md` via `context.fileName` | `.agents/skills`             | `.gemini/agents/<name>.md`  | `.gemini/settings.json`; events renamed (BeforeTool, AfterTool, ...)        |
| Cursor     | `AGENTS.md`, `.cursor/rules/*.mdc`              | to verify                    | `.cursor/agents/*.md`       | `.cursor/hooks.json`, camelCase events, `permission` field                  |
| OpenCode   | `AGENTS.md`                                     | `.agents/skills` (to verify) | `.opencode/agents/*.md`     | JS plugins, not JSON hooks                                                  |

## The seam

Compiler target `payload/core/lib/compiler/targets/<id>.mjs` exports `id`, `renderRole`, `renderHooks` and `entrypoints`. Hook adapter `payload/core/lib/hooks/adapters/<id>.mjs` exports `id`, `events`, `normalize` and `emit`. Add the harness id to `kit.json` `harnesses`.
