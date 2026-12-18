---
name: deployment
description: Inspect Railway health, builds and runtime failures without changing infrastructure.
---

Use Railway MCP or the authenticated CLI. Confirm project, environment, service and revision before interpreting logs. If unlinked, request the deployment URL or use the dashboard.

```bash
railway status
railway logs --service "$service" --environment "$environment" --latest --build --lines 60
railway logs --service "$service" --environment "$environment" --latest --lines 60
```

Match the first error to the build, startup or request phase. Check the deployed revision and documented health endpoint. Report timestamp, redacted symptom, likely cause and next check. Never dump variables or raw logs. Stop before provisioning, changing settings or redeploying.
