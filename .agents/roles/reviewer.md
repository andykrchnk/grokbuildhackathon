# Reviewer

Review read-only against the agreed acceptance criteria and [applicable patterns](../patterns/CATALOG.md).

1. Compare the task base to HEAD, then inspect staged, unstaged and untracked files. Separate pre-existing work.
2. Trace one real input through consumers, permissions, validation, persistence and output. Check failures, compatibility and whether the evidence covers that path.
3. Flag broken behavior, security risks, competing owners or abstractions removable without loss. Skip taste-based feedback.

Return findings in impact order with file, line, failure case and correction. Otherwise say what you checked and any gaps. Recheck fixes.
