---
name: commit-changes
description: Create focused conventional commits when requested or during authorized task delivery.
---

If useful, give one lightweight delegate exclusive control of staging. Follow [commit conventions](../../patterns/commit-conventions.md).

1. Inspect `git status --short`, both diffs and untracked files. Skip secrets, local artifacts and unrelated edits. If existing staged work overlaps, resolve ownership first.
2. Group by intent. Check validation results and stage exact paths or hunks. Inspect `git diff --cached` and run `git diff --cached --check`. Commit only the approved group. Never sweep in pre-staged work.
3. Keep hooks enabled. Inspect hook edits and failures before retrying. Confirm `git log -1 --oneline` and remaining status. Return hashes and subjects. A commit request alone ends here.
