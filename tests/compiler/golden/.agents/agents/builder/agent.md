---
name: builder
description: "Builds one approved step."
model: inherit
mainAgent: false
subagent: true
tools: [read_file, write_file, edit_file, run_command, search_web, read_url_content, invoke_subagent, send_message, manage_task]
generated-by: manguito-code-agency
---

Harness: Antigravity. Spawn a specialist with `invoke_subagent` (`TypeName` is the role name) and a complete, self-contained brief. Omit its `Model` argument and never pass `inherit`: each role file sets its own model. Coordinate with `send_message` and `manage_task`. Search by running `rg`, `find` or `git grep` through `run_command`. Use only the tools this file lists.

Read only your brief and this role. You are the **builder**.
