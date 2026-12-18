# Engineering contracts

## Local development

Run from the checkout root after `pnpm setup:dev`. Use a separate terminal per server.

```sh
EXPERIMENTS_ROOT="$PWD/experiments" PORT=3001 pnpm --filter @repo/server dev
pnpm --filter @repo/web dev
bun apps/cli/src/main.ts --help
```

The server listens on loopback. Without an override, the experiment root resolves against the server's working directory. Check `GET /health`. The app serves tRPC under `/trpc`. The SPA still uses its existing local demo.

To try the CLI, save the following as `/tmp/engineering-input.json`.

```json
{
    "task": { "requirements": "Raise the payload at least one metre." },
    "environment": { "gravity": { "x": 0, "y": -9.81, "z": 0 }, "objects": [] },
    "objectives": [{ "id": "lift", "metric": "height", "operator": "atLeast", "target": 1, "unit": "m" }]
}
```

```sh
bun apps/cli/src/main.ts init --workspace "$PWD/experiments/lift" --input /tmp/engineering-input.json --json
bun apps/cli/src/main.ts history --workspace "$PWD/experiments/lift" --json
```

The `engine` bin accepts an experiment directory. Its basename is the ID. Supply `--input` for simulation and iteration commands with a config such as `{"timeStep":0.01,"steps":1000}`. Exit codes are 0 for success, 1 for operation failure, 2 for usage or schema errors and 3 for unavailable capabilities. JSON errors go to stderr. Unavailable tRPC operations return HTTP 501.

## Coordinates and ownership

Use right-handed coordinates, +Y up, and unit quaternions in x, y, z, w order. Part transforms map local coordinates into the world. Mesh vertices and colliders are local. Joint frames are relative to each body, with the axis in frame A. Mesh triangles use zero-based indices. Positions and box dimensions use metres. Convert CAD millimetres to metres by multiplying by 0.001 at compilation, and multiply by 1000 for millimetre exports. Keep this conversion out of physics and rendering.

Time is in seconds, mass in kilograms, density in kg/m³, angles in radians, angular speed in rad/s, gravity in m/s² and torque in N·m. Replay time is step × timeStep. Measurements and objectives use matching SI unit strings. The grouped assembly is the existing part index. Compiled designs add reusable part definitions and joints. Frames hold changing transforms keyed by part ID.

## Files and trust

```text
experiments/<experiment-id>/
  task.json
  environment.json
  objectives.json
  workspace/
    design.ts
    assembly.ts
  iterations/<iteration-id>/
    iteration.json
    source/
    assembly.json
    simulation.json
    evaluation.json
    artifacts/
```

Initialization exclusively creates the experiment and empty source files. Only the trusted host chooses the root and reads frozen criteria. The trusted harness calls `$$experiment.saveIteration` with the exact source and validated outputs. It stages the files outside history, then publishes them by directory rename. Never edit a published snapshot. History reads `iteration.json` (id, experimentId, createdAt) and `evaluation.json`. Store the compiled design in `assembly.json`.

File permissions and frozen objects alone cannot isolate untrusted processes. Before enabling providers, mount only the editable subtree in an isolated workspace. Bind the CLI to one experiment through a trusted broker. Reject caller-supplied host paths. Run compilation behind `DesignSandbox` with no inherited environment, credentials, host access or network. Limit resources and validate outputs. No sandbox or generated-code execution is enabled today.

## Events

`agent.events` is a tRPC SSE subscription scoped by experiment ID. The server relay is per process and live only. Preserve event IDs and UTC timestamps for future replay. Inject viewport delivery through `send` and optional screenshot capture through `capture`. A missing renderer returns `unavailable`. Screenshots travel as artifact references.

Session creation, provider adapters, CLI-to-server transport, CAD, physics, scoring and artifact delivery remain unimplemented. Use the contracts in the package entry points. Do not pass evaluation criteria to generated code or import engine runtimes into the SPA.
