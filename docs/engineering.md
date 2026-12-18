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

Each run uses a separate Rapier world. Fixed meshes retain their triangles. Moving meshes use convex hulls, so holes and cavities are approximated for collisions and mass. Dense, centered cylindrical meshes with two complete circular rims on a local coordinate axis use smooth Rapier cylinders instead. Connected parts ignore mutual contacts. Moving joints require identity frame rotations and the same local axis on both bodies. Revolute motors apply equal and opposite angular impulses limited by maximum torque times the timestep. The visible grid is not a collider.

Motorized worlds subdivide each output interval into equal steps of at most 1/480 s. Worlds with a motor attached to a fixed body use at most 1/1920 s to reduce hinge separation on long arms. Each step refreshes torque and contacts and runs 24 internal constraint iterations. Output intervals above 1/8 s are unsupported for motorized worlds. Measurements such as peak tilt are sampled at the requested output rate. Stored replays retain the original physics results.

Run `CAD_INTEGRATION=1 pnpm --filter @repo/harness test` to check the [compact car](../examples/compact-car/) at 30–960 Hz. Rates dividing 480 share a solver step. The 500, 600 and 960 Hz cases test finer integration independently.

## Design and test

Start a new chat with “Build a vehicle that travels 5 m in 3 s without tipping. Limit drift to 0.5 m.” Vehicle prompts with a forward distance (up to 100 m) and deadline (0.1–30 s) retain the existing ground test. Explicit experiment settings take priority. For other new web prompts, `agent.sendMessage` sets `autoEvaluate`. A separate read-only provider call receives the original requirements and a menu of supported measurements. It returns JSON, never executable test code. The harness freezes the validated plan in `tests.json` outside the design workspace. Check the targets and any unverified requirements in chat. Start a new experiment to change the criteria.

A plan selects one tracked part, a world axis, an optional rotary input, a duration (0.1–30 s at 120 Hz) and up to 20 checks. See `TestPlanZod` for supported metrics. Dimensions measure the initial bounding box. Motion checks use recorded poses. A cycle requires a full driver revolution, a reversal of the output and the requested sweep. The harness interpolates output angle at each full turn, reports the worst return error and measures hinge separation at every recorded frame. Rotary checks assume planar motion about the chosen axis. They cannot establish strength, wear, sealing or other unmodeled properties. Unsupported requirements remain unverified. Empty plans use ordinary CAD review.

For scored designs, the browser renders eight chronological poses from an immutable replay into a 1024 × 512 PNG. A failed trial supplies the next designer with measurements, failures and, when available, the image. The source stays at the best revision. Rapier records up to 16 distinct part contact pairs to help diagnose interference. Resuming a failed rotary design reuses its recorded feedback and recovers missing contact names from older geometry when needed. For a failed rotary design with reported contact, the server first asks a read-only observer about the motion. A separate repair request proposes one literal replacement in the saved TypeScript. The host checks that it matches a unique location in the scratch copy and sends the result through the same sandbox and tests. The repair consumes one attempt. A separate read-only call reviews the final saved replay. Only deterministic measurements determine pass or fail. Without a renderer, retries still use measurements.

The harness supplies a flat floor and gravity and tracks the dynamic `chassis` at 120 Hz. Distance is final displacement along +X. Tilt is the largest deviation from +Y (default limit 30 degrees). An explicit drift limit checks peak absolute Z displacement. Results describe the simulated model only.

Generated tests allow three design attempts with up to five minutes each. The existing vehicle test retains its shared five-minute budget. Planning and final observation run separately. Validation failures consume attempts. Each simulated design gets an immutable snapshot. The agent receives the measured failures and edits the best published source. A passing result stops retries. Use the timeline menu to replay any saved attempt. To compare two scripted motor settings without an agent, run `bun apps/server/src/seed-vehicle.ts` from the root with Docker and the same experiment root as the server. Open the printed path in the web app.

## Physical connections

Run `bun apps/cli/src/main.ts inspect --workspace "$PWD/experiments/<id>" --json` to rebuild a design and list joint warnings. Agent previews and publication use the same CAD inspection. A rejected edit stays in the disposable workspace for up to two corrections. Only a passing draft replaces the saved files. Scored tests share one three-attempt budget.

Place both anchors at the same physical point (within 0.5 mm). Model a cylindrical pin on one part and cut a matching bore in the other. Put the anchors inside the bearing length. Use 0.2 mm radial clearance. The inspector samples oriented CAD triangles around the hinge axis, checks alignment, and checks for material at fixed and sliding anchors. These are local assembly checks. They do not prove manufacturability, full travel, or dynamic performance. Existing saved replays are unchanged.

The [four-bar wiper](../examples/wiper/) uses a frame-mounted motor. Its controller integrates persistent speed error to counter the linkage load within the specified torque cap. The CAD integration test checks three 70° round trips in 4.8 s, return within 3° and anchor separation at most 0.5 mm. This regression uses Rapier. It is not an official FunCADBench result.

## Replicad previews

Start Docker and run `pnpm cad:setup` from the repository root before the first build. Repeat after changing runner code or CAD dependencies. The build uses the pinned Node image, Replicad and OpenCascade from the workspace lockfile. No credentials are needed to compile a local design.

To check the runner without Grok, run `CAD_INTEGRATION=1 pnpm --filter @repo/harness test`. For an initialized experiment, `bun apps/cli/src/main.ts build --workspace "$PWD/experiments/lift" --json` returns the compiled model after you place a valid source pair in its workspace. The CLI does not publish an iteration.

The server builds changed files before publishing them. The runner receives TypeScript and geometry keys on stdin in a disposable, unprivileged container with no project mounts, no external network, a read-only root and a temporary work directory. Each build has one CPU, 768 MiB of memory, 48 processes, a 25-second deadline and a 12 MiB output limit. The host checks returned coordinates and triangle indices, converts millimetres to metres, and applies the assembly description. Previews support up to 256 parts and 300,000 combined vertices and triangles. A triangle mesh is the initial collision representation. The saved preview includes joint definitions and a revision ID for playback.

On a write or edit, the server starts a fresh container to load OpenCascade while the agent writes. An unused runner expires after two seconds. Each container receives at most one design.

The server enables live preview, test planning and visual review for persisted chat. A first design request can start one extra read-only sketch session in parallel with planning or CAD. It has a separate workspace and session ID, a 60-second deadline and an output limit of eight validated parts. It streams one JSON object per line. When enabled, this worker owns sketch generation and the designer writes CAD directly. On blank projects the designer and test planner can start together with agreed part IDs. Terrain-dependent designs wait for the course. CAD takes priority and cancels any remaining sketch work.

For a new design Grok can write `preview-1.json`, `preview-2.json` and so on in the disposable workspace. Each file represents one part, for example `{"id":"arm","name":"Arm","shapes":[{"type":"rod","from":[0,0,0],"to":[40,20,0],"radius":4}]}`. Boxes take `center` and `size` triples. Sketch coordinates are absolute millimetres. Use matching part IDs in the final assembly. Each successful tool call can publish changed sketches via `agent.sketch`. Invalid or missing sketches are skipped. The browser labels them as approximate, and only the validated source pair can produce saved CAD or enter Rapier.

During scored runs the server publishes the validated CAD revision before stepping Rapier. `agent.motion` carries a sample of world transforms (SI) for that revision at up to 30 Hz of simulated time. Live tests target 4× speed. Rendering skips stale revisions. Playback and scoring use the full recorded frame sequence. Headless runs keep their normal simulation speed.

During editing, the harness samples both files every 200 ms and builds a changed pair after two matching reads. Builds run serially. Only a valid, still-current draft emits `agent.preview`. The client fetches the latest mesh by session and revision, keeping the previous model and camera while edits are incomplete. Live physics can start before the designer exits. Only an unchanged file pair reuses its simulation during final evaluation. Drafts are temporary. Cancellation or a failed final build restores the saved model.

The harness retains the latest successful `preview.json` outside the editable workspace. On `agent.completed` with `preview: true`, the client fetches the saved model through `experiment.preview`. The URL parameter `?experiment=<id>` reopens the saved model on this server.

## Design files (version 1)

See [the wheel and axle](../examples/wheel/). The axle is fixed, the wheel has 0.2 mm radial clearance, and the motor targets 2 rad/s around +Z.

- [design.ts](../examples/wheel/design.ts) imports from `replicad`. Export a synchronous, zero-argument `function design()` ending in a literal object of local solids, for example `return { axle, wheel }`. Use millimetres. Keep placements in the assembly.
- [assembly.json](../examples/wheel/assembly.json) contains `version: 1`, a name, nonempty parts and an array of joints. Each part has a stable ID, display name, geometry key, material, motion and transform. Several parts can reuse a geometry. Positions are metres. Supply density in kg/m³, friction as a coefficient and rotations as unit quaternions.
- For hinged solids drawn in assembled millimetres, the source may replace parts and joints with `links` and `hinges`. Each link is `[id, name, motion, material]` with geometry named by ID. Each hinge is `[id, partA, partB, [x, y, z], axis]` with an optional final `[radPerSecond, maxTorqueNm]`. Axis is x, y or z. Source validation converts anchors to metres, fills identity transforms and validates the expanded assembly.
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
  tests.json    # optional, generated once before design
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

`agent.events` is a tRPC SSE subscription scoped by experiment ID. When the browser learns the experiment ID after dispatch, include `sessionId` to receive up to 128 recent session events before continuing live. The server retains only the latest session for each experiment in memory, excludes motion samples, replaces obsolete previews and expires the buffer 30 seconds after completion. Without `sessionId`, the subscription remains live only. Preserve event IDs and UTC timestamps for future replay. Inject viewport delivery through `send` and optional screenshot capture through `capture`. A missing renderer returns `unavailable`. Screenshot pixels stay out of SSE. The web chat opts into one static review for ordinary CAD edits and motion review for scored experiments.

After a successful build, `agent.preview` with a request ID asks the browser to render two 512 px views from the specified revision. Only the assembly goes into the image. Chat content, user camera settings, selection and screen pixels are excluded. The client calls `viewport.submitScreenshot` with a base64 PNG or null. The server checks the experiment, session, revision, request ID, size and PNG header. A request expires after 15 seconds or cancellation.

The server writes `preview.png` in the temporary review workspace. A provider with `visualReview` enabled should inspect it before revising the source. Grok uses Read. The same CAD and joint checks apply to revisions. Missing renders, unchanged files and failed revisions leave the first model saved. The host removes the temporary PNG with the workspace. The provider may retain the image in its own session history.

CLI-to-server transport, STEP/STL export, and artifact delivery remain unimplemented. Use the contracts in the package entry points. Do not pass evaluation criteria to generated code or import engine runtimes into the SPA.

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

Start the web app with `pnpm --filter @repo/web dev` and send a message in Design agent. The first message becomes the design brief for a new experiment and sets its test when the brief matches a supported task. Further messages reuse its source and include up to ten recent messages (12,000 characters). Opening a saved project restores its geometry and chat history. The root URL opens the project list. The square button stops the active request.

To test a saved project without the browser, replace `DESIGN_ID` with its ID. Use a fresh `clientMessageId` per prompt and reuse it for retries. Copy the two returned IDs into the subscription.

```sh
curl -H 'Content-Type: application/json' -d '{"designId":"DESIGN_ID","clientMessageId":"test-1","message":"Draft a lever mechanism."}' http://127.0.0.1:3001/trpc/agent.sendMessage
curl -N -G --data-urlencode 'input={"experimentId":"EXPERIMENT_ID","sessionId":"SESSION_ID"}' http://127.0.0.1:3001/trpc/agent.events
```

To stop a run, POST the experiment ID and session ID as JSON to `/trpc/agent.cancel`. Wait for `agent.completed`, `agent.cancelled` or `agent.failed`. One run per experiment per server is allowed. Use one server per root. Each design pass starts a fresh CLI process with the current source, task and iteration history. The server stores user prompts and assistant replies in MongoDB. The CLI may retain local session data in its login home.

Grok receives a temporary prompt, a copy of the two source files, an optional review image, a file tool allowlist and a five-minute deadline. Only successful runs can publish regular source files back to the workspace. The host supplies history directly. The agent cannot run shell commands. The harness runs the generated design separately in Docker. The CLI's strict sandbox does not enforce network isolation on macOS. Keep this unauthenticated server on loopback for trusted local use.

To switch providers, implement `AgentProvider` inside `@repo/agent` and select it in `apps/server/src/agent-provider.ts`. Emit only public messages and tool status, throw on failure, and stop the process on cancellation. The server owns terminal events and the harness owns file publication.

## Server project storage

The server saves an experiment when created and after each agent run, including failed or cancelled runs. MongoDB GridFS holds compressed snapshots of CAD sources, previews, test inputs, terrain, iteration results, replays and available review images. The server publishes the new version in `experimentHeads` only after upload and rejects stale writes. Keep the heads and both `experimentSnapshots` collections together in backups.

Opening a saved project restores its current version under `EXPERIMENTS_ROOT` on demand. Wait for the run to finish before switching machines. Live streams, unfinished edits, credentials and CLI-only runs stay local. The archive limit is 256 MiB before compression including base64 overhead. Older versions and local restore directories currently have no automatic cleanup.

Run `bun apps/server/src/import-projects.ts` from the repository root on each machine with pre-existing projects. It skips experiments already in MongoDB and reports missing local files.
