# Benchmarks

Deterministic challenges for the engineering harness. Each directory stores a frozen `challenge.json`, a short brief, and fixtures that must pass or fail for a documented reason.

```sh
bun apps/cli/src/main.ts bench wiper --fixture working --json
bun apps/cli/src/main.ts bench --all --fixtures --json
```

CAD compilation needs Docker and `pnpm cad:setup`. These runs do not call Grok.
