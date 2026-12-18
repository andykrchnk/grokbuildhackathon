---
name: pull-request
description: Publish an authorized task branch or update its GitHub PR.
---

1. Read `branch=$(git branch --show-current)` and `gh pr list --head "$branch" --state all`. Confirm the assigned feature branch. Use the existing PR target or resolve [the default base](../../../README.md#parallel-work) again. Fetch and check `git diff "origin/$base...HEAD"`. Stop on unexpected commits, divergence or conflicting PRs.
2. Push with `git push -u origin "$branch"`. Update an open PR via `gh pr edit`. Otherwise use `gh pr create --draft --base "$base" --head "$branch" --title "$title" --body-file "$body"`.
3. For tracked work, use `<issue-id>: <short title>` and link the Linear URL without auto-close keywords. Summarize decisions, checks, useful screenshots and gaps. Confirm URL and target with `gh pr view` for [handoff](../linear-task/SKILL.md). On failure keep local commits and report the failed step.
