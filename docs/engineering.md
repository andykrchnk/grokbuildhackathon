# Engineering contracts

## Local development

Run from the checkout root after `pnpm setup:dev`. Use a separate terminal per server.

```sh
EXPERIMENTS_ROOT="$PWD/experiments" PORT=3001 pnpm --filter @repo/server dev
pnpm --filter @repo/web dev
bun apps/cli/src/main.ts --help
```

The server listens on loopback. Without an override, the experiment root resolves against the server's working directory. Check `GET /health`. The app serves tRPC under `/trpc`. The SPA proxies `/trpc` to `127.0.0.1:3001` during development. For static hosting, route `/trpc` to the backend without buffering SSE responses.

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

## Rapier playback

Run `pnpm cad:setup` once with Docker running. From the repository root, run `bun apps/server/src/seed-pendulum.ts` with the server’s `EXPERIMENTS_ROOT`. Open the printed path in the web app and press Play. The example uses a fixed stand, an 800 mm rod released at 30°, a revolute pivot and a steel bob fixed to the rod. It needs no agent login.

The viewport requests 10 seconds at 120 Hz for saved designs with joints and dynamic parts. The server checks the revision before simulating. Frames include the initial pose. Playback interpolates position and quaternion rotation in the original CAD coordinate system. Drafts and older previews without revision IDs stay static until rebuilt. The CLI `simulate` command rebuilds the workspace from source and accepts its own step count and timestep.

Each run uses a separate Rapier world. Fixed meshes retain their triangles. Moving meshes use convex hulls, so holes and cavities are approximated for collisions and mass. Connected parts ignore mutual contacts. Moving joints require identity frame rotations and the same local axis on both bodies. Torque-limited motors are unsupported. The visible grid is not a collider.

## Replicad previews

Start Docker and run `pnpm cad:setup` from the repository root before the first build. Repeat after changing runner code or CAD dependencies. The build uses the pinned Node image, Replicad and OpenCascade from the workspace lockfile. No credentials are needed to compile a local design.

To check the runner without Grok, run `CAD_INTEGRATION=1 pnpm --filter @repo/harness test`. For an initialized experiment, `bun apps/cli/src/main.ts build --workspace "$PWD/experiments/lift" --json` returns the compiled model after you place a valid source pair in its workspace. The CLI does not publish an iteration.

The server builds changed files before publishing them. The runner receives TypeScript and geometry keys on stdin in a disposable, unprivileged container with no project mounts, no external network, a read-only root and a temporary work directory. Each build has one CPU, 768 MiB of memory, 48 processes, a 25-second deadline and a 12 MiB output limit. The host checks returned coordinates and triangle indices, converts millimetres to metres, and applies the assembly description. Previews support up to 256 parts and 300,000 combined vertices and triangles. A triangle mesh is the initial collision representation. The saved preview includes joint definitions and a revision ID for playback.

On a write or edit, the server starts a fresh container to load OpenCascade while the agent writes. An unused runner expires after two seconds. Each container receives at most one design.

During editing, the harness samples both files every 200 ms and builds a changed pair after two matching reads. Builds run serially. Only a valid, still-current draft emits `agent.preview`. The client fetches the latest mesh by session and revision, keeping the previous model and camera while edits are incomplete. Drafts are temporary. Cancellation or a failed final build restores the saved model.

The harness retains the latest successful `preview.json` outside the editable workspace. On `agent.completed` with `preview: true`, the client fetches the saved model through `experiment.preview`. The URL parameter `?experiment=<id>` reopens the saved model on this server.

## Design files (version 1)

See [the wheel and axle](../examples/wheel/). The axle is fixed, the wheel has 0.2 mm radial clearance, and the motor targets 2 rad/s around +Z.

- [design.ts](../examples/wheel/design.ts) imports from `replicad`. Export a synchronous, zero-argument `function design()` ending in a literal object of local solids, for example `return { axle, wheel }`. Use millimetres. Keep placements in the assembly.
- [assembly.json](../examples/wheel/assembly.json) contains `version: 1`, a name, nonempty parts and an array of joints. Each part has a stable ID, display name, geometry key, material, motion and transform. Several parts can reuse a geometry. Positions are metres. Supply density in kg/m³, friction as a coefficient and rotations as unit quaternions.
- A joint connects distinct part IDs at local frames A and B. Fixed joints need no axis. Revolute and prismatic axes are unit vectors in frame A. Only revolute joints accept a motor with target velocity in rad/s and positive maximum torque in N·m.
- `$$experiment.readSource` reads the pair. `$$cad.validateSource` checks JSON structure, references, TypeScript syntax and returned keys without importing the module. These checks cannot prove a solid is valid or safe to execute. The compiled design with meshes and colliders belongs in the iteration root, separate from the source pair.
- Earlier workspaces with an empty `assembly.ts` receive a draft JSON file on first edit. Convert any nonempty legacy assembly manually. The harness never runs legacy code.

Run `pnpm --filter @repo/harness test` to validate the example and check rejection of invalid edits.

## Files and trust

```text
experiments/<experiment-id>/
  task.json
  environment.json
  objectives.json
  preview.json  # after a successful CAD build
  workspace/
    design.ts
    assembly.json
  iterations/<iteration-id>/
    iteration.json
    source/
      design.ts
      assembly.json
    assembly.json
    simulation.json
    evaluation.json
    artifacts/
```

Initialization creates an empty design.ts and the JSON value `null` for the unbuilt assembly. A conversation without edits can leave this draft untouched. Only the trusted host chooses the root and reads frozen criteria. The trusted harness calls `$$experiment.saveIteration` with the design text, parsed assembly and validated outputs. It stages the files outside history, then publishes them by directory rename. Never edit a published snapshot. History reads `iteration.json` (id, experimentId, createdAt) and `evaluation.json`. Store the compiled design in `assembly.json`.

File permissions and frozen objects alone cannot isolate untrusted processes. Before enabling shell access, mount only the editable subtree in an isolated workspace. Bind the CLI to one experiment through a trusted broker. Reject caller-supplied host paths. Run compilation behind `DesignSandbox` with no inherited environment, credentials, host access or network. Limit resources and validate outputs. Never execute generated code in the server or browser.

## Events

`agent.events` is a tRPC SSE subscription scoped by experiment ID. The server relay is per process and live only. Preserve event IDs and UTC timestamps for future replay. Inject viewport delivery through `send` and optional screenshot capture through `capture`. A missing renderer returns `unavailable`. Screenshots travel as artifact references.

CLI-to-server transport, STEP/STL export, motor control, scoring and artifact delivery remain unimplemented. Use the contracts in the package entry points. Do not pass evaluation criteria to generated code or import engine runtimes into the SPA.

## Local Grok Build

The default server has no provider. For local OAuth, install [Grok Build](https://docs.grok.com/build/cli/headless-scripting) (flags checked with 2.0.21). Use a dedicated CLI home outside the checkout. Sign in once, then start the server from the repository root.

```sh
export GROK_LOGIN_HOME="$HOME/.local/share/grokbuildhackathon"
export GROK_BIN="$GROK_LOGIN_HOME/.local/bin/grok"
mkdir -p "$GROK_LOGIN_HOME"
HOME="$GROK_LOGIN_HOME" "$GROK_BIN" login --oauth
AGENT_PROVIDER=grok EXPERIMENTS_ROOT="$PWD/experiments" pnpm --filter @repo/server dev
```

Set `GROK_MODEL='grok-4.7[fast=true]'` in the server environment to request fast mode. Set `GROK_REASONING_EFFORT=low` for quick drafts. The setting applies to every request, so unset it for model defaults or use `medium`, `high` or `xhigh` if supported. Unset both variables for the CLI defaults.

With the same provider environment, run `AGENT_PROVIDER=grok bun apps/server/src/benchmark-cube.ts` from the repository root for one live, potentially billable cube request. It prints milliseconds from experiment creation to the first occurrence of each server event and deletes the temporary experiment. Compare `agent.preview` (first mesh available) and `agent.completed` (saved). Browser transfer and rendering are excluded.

Set `GROK_BIN` to the absolute path of your installation if different. The CLI manages its own saved login. When `GROK_LOGIN_HOME` is set the server omits any API key from the CLI environment. For API access instead, unset `GROK_LOGIN_HOME` and provide `XAI_API_KEY`. xAI receives prompts, history and any source read by Grok. Requests can incur charges.

Start the web app with `pnpm --filter @repo/web dev` and send a message in Design agent. The first message becomes the design brief for a new experiment with no evaluation objectives. Further messages reuse its source and include up to ten recent messages (12,000 characters). Reloading a model link restores the geometry and editable workspace without the chat transcript. The root URL opens an empty grid. The square button stops the active request.

To test without the browser, initialize `lift` as above. Subscribe first in another terminal. In a third terminal send a message. The mutation returns a session ID.

```sh
curl -N -G --data-urlencode 'input={"experimentId":"lift"}' http://127.0.0.1:3001/trpc/agent.events
curl -H 'Content-Type: application/json' -d '{"experimentId":"lift","message":"Draft a lever mechanism."}' http://127.0.0.1:3001/trpc/agent.sendMessage
```

To stop a run, POST the experiment ID and session ID as JSON to `/trpc/agent.cancel`. Wait for `agent.completed`, `agent.cancelled` or `agent.failed`. One run per experiment per server is allowed. Use one server per root. Each message starts a fresh CLI process with the current source, task and iteration history. The server does not store transcripts. The CLI may retain local session data in its login home.

Grok receives a temporary prompt, a copy of the two source files, a file tool allowlist and a five-minute deadline. Only successful runs can publish regular source files back to the workspace. The host supplies history directly. The agent cannot run shell commands. The harness runs the generated design separately in Docker. The CLI's strict sandbox does not enforce network isolation on macOS. Keep this unauthenticated server on loopback for trusted local use.

To switch providers, implement `AgentProvider` inside `@repo/agent` and select it in `apps/server/src/agent-provider.ts`. Emit only public messages and tool status, throw on failure, and stop the process on cancellation. The server owns terminal events and the harness owns file publication.
