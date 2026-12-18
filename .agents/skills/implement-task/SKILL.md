---
name: implement-task
description: Deliver explicit implementation requests such as Implement <issue-id> through verification and PR.
---

1. Check [permissions](../../../AGENTS.md). [Read and claim](../linear-task/SKILL.md) tracked work. For untracked work use the supplied scope and skip Linear.
2. [Prepare or resume the worktree](../../../README.md#parallel-work). Record base and initial status. Inspect owners, callers, checks and [patterns](../../patterns/CATALOG.md). Agree on contracts before parallel edits. Use [research](../../roles/researcher.md) for unknowns.
3. Implement and run focused checks. For UI, [test](../browser-verification/SKILL.md) and [polish](../design-finalization/SKILL.md). Run `pnpm verify` and check which tasks ran.
4. Give an independent [reviewer](../../roles/reviewer.md) the base, checkout and criteria. Use another model if available and useful. Run [QA](../../roles/qa-engineer.md) alongside review for flows and integrations. Without delegation, do the checks yourself and label self-review. Fix findings, repeat verification and re-review.
5. [Commit](../commit-changes/SKILL.md), [push and open the PR](../pull-request/SKILL.md), then update Linear. Report the PR, evidence and gaps. Keep blocked work open and flag any unverified PR as a blocked draft.
