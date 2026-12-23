# How TendonAI tests a design

The unit of work is an **experiment**. It owns a brief, a physical environment and checks. Each scored **iteration** records a specific source pair, its compiled assembly, simulated motion and the resulting evaluation.

```mermaid
flowchart TD
    UI[React and Three.js] -->|prompt| API[Bun / Hono / tRPC]
    API -->|session| G[Grok Build CLI]
    G -->|design.ts and assembly.json| H[Engineering harness]
    CLI[Engineering CLI] --> H
    API -->|frozen test plan| H
    H -->|validated source| C[Replicad in isolation]
    C -->|compiled design| P[Rapier world]
    P -->|frames| E[Deterministic evaluation]
    E -->|metrics and failures| H
    H -->|iteration| API
    API -->|feedback on retry| G
    API -->|events and replay data| UI
```

These arrows show data flow. The [import checker](scripts/check-boundaries.mjs) enforces package direction. The harness imports the engineering packages and accepts callbacks for editing. It can run without the server, browser or model provider.

## From brief to bodies

| Boundary              | Contract and implementation                                                                                                                                                                                                                                                                                                                            |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Browser → server      | [Routes](apps/server/src/router.ts) expose tRPC procedures and SSE subscriptions. [Access](apps/server/src/access.ts) checks first whether the person may reach the design. [Events](packages/types/src/events.ts) carry experiment and session identifiers. The browser requests previews and replays separately.                                     |
| Server → provider     | [Sessions](apps/server/src/sessions.ts) coordinate planning, editing, cancellation and observation. [AgentProvider](packages/agent/src/index.ts) streams typed events and supports cancellation.                                                                                                                                                       |
| Source → CAD          | [Source validation](packages/cad/src/source.ts) checks TypeScript and assembly references. [The runner](packages/cad/src/runtime.ts) executes generated geometry in Docker, or in a guarded child process on a server without Docker, and validates its output. [Inspection](packages/cad/src/inspection.ts) catches assembly problems before scoring. |
| CAD → physics         | [Design schemas](packages/types/src/design.ts) separate part definitions from changing [simulation state](packages/types/src/simulation.ts). CAD millimetres become metres once. Transforms use right-handed coordinates, +Y up, and quaternions.                                                                                                      |
| Physics → evaluation  | [Rapier](packages/physics/src/index.ts) owns one world per run. [Metrics](packages/evaluation/src/index.ts) check frame completeness and compute displacement, drift and tilt. [Motion analysis](packages/evaluation/src/motion.ts) handles rotary and dimensional checks.                                                                             |
| Evaluation → revision | [The harness](packages/harness/src/harness.ts) records the trial, compares it with the best previous result and feeds failures back. [The experiment store](packages/harness/src/experiment.ts) separates scratch edits from published source and iteration history.                                                                                   |

## Why the test survives a redesign

A vehicle test can come from [explicit numeric requirements](packages/harness/src/requirements.ts). Live terrain planning produces [bounded course sections](apps/server/src/terrain.ts). Other designs can use a schema-checked plan of supported measurements. The designer receives a copy of the source. It cannot change the active test by editing that copy.

For the rover, distance alone could reward a vehicle that leaves the track. The platform check requires course contact, final platform contact and sufficient chassis height before counting forward progress beyond the platform edge. Peak tilt uses the entire sampled trajectory.

A sketch can arrive before CAD compilation. A valid draft can also begin simulation early. The harness reuses a speculative result only for the matching final design. A rejected edit cannot replace the last valid model. See the [draft and publication tests](packages/harness/src/harness.test.ts).

## Fidelity and execution limits

The render mesh can show holes that a moving convex collider fills. [Cylinder detection](packages/physics/src/cylinder.ts) provides smoother rolling contact for qualifying wheels. [Motor impulses](packages/physics/src/motor.ts) are torque-limited. Motorized worlds use smaller solver steps than the recorded frame interval when needed. See [physics details](docs/engineering.md#rapier-playback).

The [stress test](docs/engineering.md#stress-test) is separate from this. It estimates the strength of one part at a time with a [finite element solver](packages/physics/src/stress/stress.ts), and it never decides whether a run passes. Simulations and stress tests each run in [a process of their own](packages/harness/src/calculation.ts) with a time limit, so a heavy design does not hold up the server.

The CAD container runs as an unprivileged user with a read-only root, no network, limited memory and a timeout. A hosted server runs in a container without Docker of its own. There each build is a child process with [a system user of its own and a kernel filter](docs/engineering.md#isolation-without-docker). The Grok CLI runs separately on the host. A server that runs as root gives the CLI of each person a system user of its own too. None of this isolates the whole server.

## Accounts

`pnpm demo` has no sign-in and answers only to the computer it runs on. On a hosted server the team signs in with passwords and shares its projects. Other people sign in with Google or GitHub, get one private project of up to 25 MB and bring their own AI provider. They have [limits](docs/engineering.md#limits-for-members), because everybody shares one server and one volume. A server without settings for sign-in lets everybody in, so keep that one on loopback. See [sign-in](docs/engineering.md#sign-in).

## Storage

The server keeps project and chat records in MongoDB. [Experiment files](docs/engineering.md#files-and-trust) live under `EXPERIMENTS_ROOT`. The [snapshots](apps/server/src/snapshots.ts) also save them as compressed archives to GridFS and restore them on demand. A standalone CLI run writes locally. No credentials or live processes are part of a replay.

[Run the demo](docs/DEMO.md) · [Provider behavior](docs/GROK.md) · [Contributor rules](AGENTS.md)
