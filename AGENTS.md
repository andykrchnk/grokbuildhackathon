# Working here

For `Implement <issue-id>`, follow [implement-task](.agents/skills/implement-task/SKILL.md) through PR and handoff. For narrower requests use the relevant [skill](.agents/skills/CATALOG.md). Read files directly if discovery fails.

- Follow explicit developer decisions, nearest repository instructions, executable config, then local examples. Linear owns tracked requirements and progress.
- Use one owner and worktree per task. Agree on shared interfaces and file ownership before splitting work. Coordinate root and lockfile edits. Preserve other people's changes.
- Read [applicable patterns](.agents/patterns/CATALOG.md). Extend the existing owner. Justify new dependencies or abstractions against a simpler option.
- The primary agent owns delivery. Give [delegates](.agents/roles/CATALOG.md) a goal, evidence, file limits and expected result. No nested delegation. Review every implementation.
- Resolve routine decisions locally. For blockers, report impact, attempts and the smallest decision needed. Continue independent work.

## Permissions

Implementation authorizes issue claims and updates, local work, testing, scoped delegation, commits, feature branch push and PR creation or updates. A question, plan or issue link alone grants no writes. Respect client permissions.

Ask separately before destructive actions, production changes, secret management, paid provisioning, merges, shared history rewrites, integration branch pushes or scope changes.

## Workspace

`apps/*` holds apps and `packages/*` shared code. Run `pnpm setup:dev` per checkout, `pnpm run doctor` for diagnostics and `pnpm verify` before handoff. See [onboarding](README.md).

## Working on TendonAI

Start with the [architecture](ARCHITECTURE.md) and [reproducible rover](docs/DEMO.md). Keep repository maintenance separate from the runtime design agent.

- The server launches Grok Build in a scratch directory. The designer edits `design.ts` and `assembly.json`. The host owns validation, compilation, simulation, scoring and publication. See [Grok roles](docs/GROK.md).
- Freeze criteria outside the editable directory. Keep one stable ID per body and joint. Never relax a target to make a run pass. Report unsupported requirements explicitly.
- Add a measurement in `@repo/types` and `@repo/evaluation`, expose it to planning only when supported, then test passing, failing and invalid cases. Add a replayable fixture when changing mechanics.
- Check the [experiments](docs/EXPERIMENTS.md) before updating claims. Distinguish a live model decision from a scripted fixture. Keep secrets, raw chat logs and local experiment directories out of Git.

## Web architecture

Run `pnpm --filter @repo/web dev` with Node 24. For static hosting serve
`apps/web/dist/client` and rewrite unmatched paths to `/index.html`.
The included `_redirects` handles hosts supporting that format. The [landing page](docs/engineering.md#landing-page) is plain files in `apps/web/public/welcome`.

- In `apps/web/src`, import downwards through app → pages → widgets → features → entities → shared. Keep file routes thin. Compose providers in app and create Query clients per router. Keep asynchronous server data in Query and interactive state in the owning Zustand slice.
- Use `@/` for src. Import a slice through its `index.ts`, use relative imports inside it and avoid peer slice imports. Direct shared imports such as `@/shared/ui/button` are fine. Create segments only as needed.
- Keep framework-independent domain contracts in `@repo/types`. Keep rendering, fixtures and browser types in web. The assembly and simulation stores own the local preview. The viewport accepts selection via `useAssembly.getState().select(id)` and camera commands via `focusCamera(id)`. Pass null to clear or reset.
- Install Base UI components from apps/web with `npx shadcn@latest add @fluid/base/button`. Review diffs before overwriting. The registry hard-codes some targets, so `src/components` links to `shared/components` and its `ui` links to `shared/ui`. Keep symlinks enabled. Normalize generated imports to `@/shared/ui`. Keep theme overrides in `shared/theme.css`.

## Engineering architecture

Use Node 24, Bun and pnpm. Import only package roots. `pnpm verify` checks the import graph in `scripts/check-boundaries.mjs`.

| Workspace          | Responsibility                                                               | Allowed workspace dependencies              |
| ------------------ | ---------------------------------------------------------------------------- | ------------------------------------------- |
| `@repo/types`      | Portable schemas, events and errors                                          | None                                        |
| `@repo/cad`        | Compile design sources, mesh, collision geometry and export                  | types                                       |
| `@repo/physics`    | Independent headless worlds, bodies and joints                               | types                                       |
| `@repo/evaluation` | Deterministic metrics and comparison against frozen objectives               | types                                       |
| `@repo/harness`    | Experiment files, engineering orchestration, artifacts and viewport commands | types, cad, physics, evaluation             |
| `@repo/agent`      | Provider contract and session-scoped event validation                        | types                                       |
| `@repo/cli`        | Parse engine commands and format results                                     | types, harness                              |
| `@repo/server`     | Bun, Hono, tRPC, agent sessions and SSE                                      | types, harness, agent                       |
| `@repo/web`        | Interactive workspace                                                        | types and type-only `AppRouter` from server |

- Add shared data in the owning domain under `packages/types/src`. Pair `ThingZod` with `type Thing = z.infer<typeof ThingZod>`. Use `z.input` for differing inputs. Parse untrusted data once, use stable IDs and discriminated, JSON-safe events. Keep binary data in separate artifacts.
- Add a private function to the owning module, expose it as a concise method on a named `$$model` object and re-export the model through `src/index.ts`. Export schemas, types and utilities directly. Pass instances and external adapters explicitly. Leave unsupported operations throwing `NotImplementedError`.
- Connect new capabilities through the harness, then expose a thin CLI command or tRPC procedure. Add tests for invalid input, isolation and event round trips. The engineering CLI calls the harness directly. The Grok designer receives file tools in a scoped workspace. Never load generated code into the host.
- Read [the engineering contracts](docs/engineering.md) before changing units, storage, execution or events.
