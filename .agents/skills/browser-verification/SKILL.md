---
name: browser-verification
description: Exercise a user-facing change in the running application with an isolated agent-browser session.
---

Follow [agent-browser](../agent-browser/SKILL.md) and [port isolation](../../../README.md#parallel-work). Confirm the server belongs to this worktree. Give each tester a distinct prefix.

```bash
session=$(agent-browser session id --scope worktree --prefix "${ISSUE_ID:-local}-qa")
agent-browser --session "$session" open "http://localhost:$PORT"
agent-browser --session "$session" snapshot -i
```

Pass the same session on every command. Use normal navigation and disposable data. Verify the expected result and one failure. Check console and failed requests. Reproduce fixes and report the route, viewport, action and observed result. Capture redacted screenshots only when useful.

Run `agent-browser --session "$session" close` and stop only servers you started. If the browser, login or server is unavailable, report the exact untested step.
