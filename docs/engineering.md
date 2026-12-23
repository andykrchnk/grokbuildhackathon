# Engineering contracts

## Local development

Run from the checkout root after `pnpm setup:dev`. Use a separate terminal per server.

```sh
EXPERIMENTS_ROOT="$PWD/experiments" PORT=3001 pnpm --filter @repo/server dev
pnpm --filter @repo/web dev
bun apps/cli/src/main.ts --help
```

The server listens on loopback. Without an override, the experiment root resolves against the server's working directory. Check `GET /health`. The app serves tRPC under `/trpc`. The SPA proxies `/trpc` to `127.0.0.1:3001` during development. For static hosting, route `/trpc` to the backend without buffering SSE responses.

`pnpm dev:local` starts both with local data and sign-in on, see [README](../README.md#local-development). Its entry point is `apps/server/src/local.ts`; production starts `src/main.ts`. Both call `startServer` in `src/http.ts`, so they share the app, headers and routes.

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

## Sign-in

There are two kinds of accounts. The team signs in with a username and a password. Anybody else can sign in with Google or GitHub, where the operator turned that on. A server without settings for either has no sign-in and lets everybody in, so keep it on your own computer. With `REQUIRE_AUTH=1`, which the Docker image sets, such a server does not start. Both kinds need a `SESSION_SECRET` of at least 32 characters.

### Accounts with a password

`ALLOWED_USERS` lists the team, as `username:<argon2 hash>` separated by semicolons. A username has 1 to 40 letters, digits, dots, dashes, underscores or plus signs, and case does not matter. In an older entry with an email the username is the part before the @. The server refuses to start when two entries give the same username or one is not usable. Print an entry with `pnpm --filter @repo/server user:hash ana`.

A signed-in user with a password can add up to ten passkeys. This needs the password again unless the sign-in is less than ten minutes old. They can rename and remove their own. Passkeys are stored in the `auth_passkeys` collection, which the server creates. Each belongs to the host name it was made on, needs HTTPS (or `localhost`) and stops working when its user is removed from `ALLOWED_USERS`. A new `SESSION_SECRET` ends sessions, not passkeys. The server never deletes them by itself, so before you give a removed person's username to someone else, delete that username's entries in `auth_passkeys`, or choose another username.

### Accounts from Google and GitHub

[SIGN_IN.md](SIGN_IN.md) has the steps to register the app at both services, and the settings. A service is offered when its client ID and its client secret are both set. The callback addresses are `<PUBLIC_URL>/auth/callback/google` and `<PUBLIC_URL>/auth/callback/github`. Without `PUBLIC_URL` the server uses `https://$RAILWAY_PUBLIC_DOMAIN`. A setting that is incomplete or not usable stops the start with an error that names the variable and never its value.

`oauth.ts` talks to the services with plain `fetch`, as an authorization code flow with PKCE and state:

1. `POST /auth/oauth/start` answers with the address of the service and sets a signed, HTTP-only cookie for ten minutes. It works only under the host in `PUBLIC_URL`, because the browser comes back there.
2. The service sends the browser to the callback. The server takes the answer once, and only from the browser that started. It exchanges the code, reads the ID and the name of the person and drops the token. It asks for no more than that: `openid profile` at Google and no scope at GitHub.
3. It sets the session cookie and leads back to the page the person came from. When something went wrong, the address says so with one word of `SignInErrorZod`. When a service refused, the log names the step and never what was answered.

The first sign-in makes an account named `acct:<uuid>` in the `auth_accounts` collection. It holds the service, the ID of the person there, and when they signed in first and last. The name is kept only in the session cookie, and no email address or token is stored. `MAX_ACCOUNTS` limits the number of accounts, 200 by default, and with 0 nobody new gets in. Those who have an account can still sign in. Turning a service off ends the sessions of its accounts. Where a design could reach the server, only admins can sign in, see [isolation without Docker](#isolation-without-docker).

### Roles and workspaces

| Who signs in                            | Role   | Projects             | AI provider                                     |
| --------------------------------------- | ------ | -------------------- | ----------------------------------------------- |
| A username in `ALLOWED_USERS`           | Admin  | Shared with the team | Their own, or the one the server is set up with |
| A GitHub account in `ADMIN_GITHUB_IDS`  | Admin  | Shared with the team | Their own, or the one the server is set up with |
| Any other account from Google or GitHub | Member | Private              | Always their own                                |

`ADMIN_GITHUB_IDS` takes numeric IDs, because a GitHub name can be given up and taken by somebody else. An account from Google is never an admin. The role is not stored. The server works it out on every request, so after a change of the lists it also holds for sessions that are still open. When a member becomes an admin, the private projects stay stored and are out of reach until the ID leaves the list again.

A design of a member carries the ID of the account as its `workspace`. A design without that field belongs to the team. `access.ts` decides what a request can reach, and every tRPC procedure and `/export` ask it first. A design or an experiment of somebody else gets the same answer as one that does not exist. Admins do not see the projects of members either. An experiment without a design, such as those of the seed scripts, belongs to the team.

Build a new procedure on `procedure` in `router.ts`. It refuses a call that names neither a design nor an experiment. `unbound` is for calls that need none, and `access.test.ts` lists all of them.

### Sessions

The session is a signed, HTTP-only cookie that lasts seven days. Signing out ends it on the server too, also after a restart. So does removing the username from `ALLOWED_USERS`, deleting the account or changing `SESSION_SECRET`. An open event stream ends within 15 seconds after its session, and at once when its account is deleted.

Sign-ins that fail or are never finished count towards one limit, 20 in 15 minutes for each internet address. For one username it is five wrong passwords. One address can also make only five new accounts an hour. People behind one Wi-Fi often share an address, so raise `MAX_NEW_ACCOUNTS` in `auth.ts` before a workshop.

`GET /auth/me` tells the web app who is signed in. To a signed-out browser it answers 401 with the ways to sign in that this server has, and the sign-in screen shows only those. The page `/privacy` says what is stored and needs no sign-in. Keep it true when you change what the server stores.

Accounts, used sign-ins, passkey challenges and the counts of all limits live in the memory of one process, so run one server per address.

### Limits for members

Everybody shares one server and one volume, so members have limits. The numbers are in [limits.ts](../apps/server/src/limits.ts).

| What                                          | One member | All members together |
| --------------------------------------------- | ---------- | -------------------- |
| Runs of the design agent at once              | 1          | 2 of the 3 places    |
| Runs started in 24 hours                      | 30         |                      |
| Simulations at once, waiting ones too         | 1          | 8                    |
| Stress tests at once                          | 1          | 4                    |
| Downloads at once                             | 1          | 2                    |
| Open pages that follow a design               | 8          |                      |
| Requests to `/trpc` and `/export` in a minute | 300        |                      |
| Projects, removed ones not counted            | 20         |                      |
| Stored files, versions and removed projects   | 200 MB     |                      |

The limits for connecting an AI provider are in [PROVIDERS.md](PROVIDERS.md#host-it-yourself). Admins and a server without sign-in have none of these limits. They share what the server can do at once: three runs, two simulations and, [without Docker](#isolation-without-docker), four CAD builds. Other simulations and builds wait for a turn.

`places.ts` counts what goes on, and a restart sets those counts back. `room.ts` measures what is stored before a run or a new project starts, so one run can still go over the 200 MB. When an account is full, its removed projects are erased first. Runs and projects of members are also refused while the volume with `EXPERIMENTS_ROOT` has less than 1 GB free. The disk of MongoDB is not checked, so give it room for the accounts you allow. A refusal is a 429 with a sentence for the person.

### Deleting an account

Members find **Delete account** in the account menu. They type a word, and sign in again when the last sign-in is more than ten minutes old. That shows that the browser can still open the same Google or GitHub account. It does not ask for a password. Admins cannot delete their account there, because their projects belong to the team.

`account-erase.ts` first closes the account, ends its open requests, its runs and its sign-in to Grok Build. Then it erases the connected AI provider, the files, stored versions and messages of every design, the designs and at last the account. When a step fails, the account stays closed, and the deletion goes on at the next start or clean-up. The same person can sign in again later and starts with an empty account. Backups of the database are not touched.

To delete the account of a member yourself, set `deletingAt` of its entry in `auth_accounts` to a date and restart the server. `subject` in that entry is the ID at Google or GitHub.

## Coordinates and ownership

Use right-handed coordinates, +Y up, and unit quaternions in x, y, z, w order. Part transforms map local coordinates into the world. Mesh vertices and colliders are local. Joint frames are relative to each body, with the axis in frame A. Mesh triangles use zero-based indices. Positions and box dimensions use metres. Convert CAD millimetres to metres by multiplying by 0.001 at compilation, and multiply by 1000 for millimetre exports. Keep this conversion out of physics and rendering.

Time is in seconds, mass in kilograms, density in kg/m³, angles in radians, angular speed in rad/s, gravity in m/s² and torque in N·m. Replay time is step × timeStep. Measurements and objectives use matching SI unit strings. The grouped assembly is the existing part index. Compiled designs add reusable part definitions and joints. Frames hold changing transforms keyed by part ID.

## Rapier playback

Run `pnpm cad:setup` once with Docker running. From the repository root, run `bun apps/server/src/seed-pendulum.ts` with the server’s `EXPERIMENTS_ROOT`. Open the printed path in the web app and press Play. The example uses a fixed stand, an 800 mm rod released at 30°, a revolute pivot and a steel bob fixed to the rod. It needs no agent login.

The viewport requests 10 seconds at 120 Hz for saved designs with joints and dynamic parts. The server checks the revision before simulating. Frames include the initial pose. Playback interpolates position and quaternion rotation in the original CAD coordinate system. Drafts and older previews without revision IDs stay static until rebuilt. The CLI `simulate` command rebuilds the workspace from source and accepts its own step count and timestep.

Each run uses a separate Rapier world. The solver works in centimetres, because at metre scale the inertia of parts of a few millimetres falls below its rounding limits. Inputs and results stay in SI units. Parts connected by fixed joints move as one rigid body. A moving joint inside such a group is an error.

Fixed meshes retain their triangles. Moving meshes collide as convex hulls. Their mass, centre and inertia come from the real mesh, so a hollow part weighs what the part list says. When two hulls overlap at the start, one of the parts collides with its real surface instead, so a load can stand in a tray. Two hollow parts around each other cannot collide in Rapier. If their surfaces are apart at the start they pass through each other, and `passThrough` in the result names them. Dense, centered cylindrical meshes with two complete circular rims on a local coordinate axis use smooth Rapier cylinders. Parts connected by a joint ignore mutual contacts.

Moving joints require identity frame rotations and the same local axis on both bodies. Revolute motors apply equal and opposite angular impulses limited by maximum torque times the timestep. Environment objects are shifted by 0.03 mm, because the contact search can fail for two shapes with exactly the same centre. A simulation that breaks down ends with an error naming the time and the part. The visible grid is not a collider.

Each output interval is divided into equal steps of at most 1/480 s, or 1/1920 s with a motor attached to a fixed body, which reduces hinge separation on long arms. Each step refreshes torque and contacts and runs 24 internal constraint iterations. Output intervals above 1/8 s are unsupported for motorized worlds. Measurements such as peak tilt are sampled at the requested output rate. Stored replays retain the original physics results.

Run `CAD_INTEGRATION=1 pnpm --filter @repo/harness test` to check the [compact car](../examples/compact-car/) at 30–960 Hz. Rates dividing 480 share a solver step and have to agree. Nothing steers the car, so rounding alone moves it up to about 0.3 m sideways over 8.7 m, and other rates end elsewhere within that range. `packages/harness/src/physics.test.ts` covers small parts, hollow parts and fixed joints.

## Design and test

Start a new chat with “Build a vehicle that travels 5 m in 3 s without tipping. Limit drift to 0.5 m.” Vehicle prompts with a forward distance (up to 100 m) and deadline (0.1–30 s) retain the existing ground test. Explicit experiment settings take priority. For other new web prompts, `agent.sendMessage` sets `autoEvaluate`. A separate read-only provider call receives the original requirements and a menu of supported measurements. It returns JSON, never executable test code. The harness freezes the validated plan in `tests.json` outside the design workspace. Check the targets and any unverified requirements in chat. Start a new experiment to change the criteria.

A plan selects one tracked part, a world axis, an optional rotary input, a duration (0.1–30 s at 120 Hz) and up to 20 checks. See `TestPlanZod` for supported metrics. Dimensions measure the initial bounding box. Motion checks use recorded poses. A cycle requires a full driver revolution, a reversal of the output and the requested sweep. The harness interpolates output angle at each full turn, reports the worst return error and measures hinge separation at every recorded frame. Rotary checks assume planar motion about the chosen axis. They cannot establish strength, wear, sealing or other unmodeled properties. The plan lists a wanted strength as “Stress test: …”, for the [stress test](#stress-test) of the part. Other unsupported requirements remain unverified. Empty plans use ordinary CAD review.

For scored designs, the browser renders eight chronological poses from an immutable replay into a 1024 × 512 PNG. A failed trial supplies the next designer with measurements, failures and, when available, the image. The source stays at the best revision. Rapier records up to 16 distinct part contact pairs to help diagnose interference. Resuming a failed rotary design reuses its recorded feedback and recovers missing contact names from older geometry when needed. For a failed rotary design with reported contact, the server first asks a read-only observer about the motion. A separate repair request proposes one literal replacement in the saved TypeScript. The host checks that it matches a unique location in the scratch copy and sends the result through the same sandbox and tests. The repair consumes one attempt. A separate read-only call reviews the final saved replay. Only deterministic measurements determine pass or fail. Without a renderer, retries still use measurements.

The harness supplies a flat floor and gravity and tracks the dynamic `chassis` at 120 Hz. Distance is final displacement along +X. Tilt is the largest deviation from +Y (default limit 30 degrees). An explicit drift limit checks peak absolute Z displacement. Results describe the simulated model only.

Generated tests and the existing vehicle test allow three design attempts. One session, with all its attempts, may take up to 45 minutes. Planning and final observation run separately. Validation failures consume attempts. Each simulated design gets an immutable snapshot. The agent receives the measured failures and edits the best published source. A passing result stops retries. Use the timeline menu to replay any saved attempt. To compare two scripted motor settings without an agent, run `bun apps/server/src/seed-vehicle.ts` from the root with Docker and the same experiment root as the server. Open the printed path in the web app.

## Stress test

`$$stressTest` in `@repo/harness` estimates how much one part can take under a steady load. The person starts it in the viewport, the agent with the `stress_test` tool. Neither changes the frozen criteria or the result of a run. The answer is an estimate and never a certificate. It leaves out screws, glue, welds, impact, fatigue and how a print is filled, and it does not pass a load on to the next part.

A test holds the part by faces, loads others (a force, a force on a small spot, a pressure or a torque) and adds the part's own weight. `$$stressTest.suggest` proposes a first setup, described below. The solver in `packages/physics/src/stress` fills the part with small bricks, solves for the bending and reports the highest von Mises stress, the safety factor against the grade's limit, the largest deflection, the reactions and, when the part is pressed, buckling. `judgeStress` in `@repo/types` compares these with the wanted safety factor (2 unless given) and the allowed deflection.

- Units are millimetres, newtons, newton metres and megapascals. Holds, loads and gravity are stored in the part's own frame, so a test stays valid when the part moves. The agent's tool takes and returns the coordinates of the assembled model, like `measure_design`, and converts them.
- The limit comes from the grade in `packages/types/src/strength.ts`, chosen for the test or assumed from the material's name. A name whose strength is not clear, such as plain "Plastic", needs one. So does a name with a word that `grade-names.ts` does not know, because that word may stand for a foam, a casting or a weak alloy. A stronger alloy than those listed is judged as the weaker one listed, and a softer one, such as pure or cast aluminium, needs a grade of its own. A test without a grade of its own follows the material of the part.
- `stress.json` keeps up to 24 tests with their setup and figures. The coloured picture is not stored. The server calculates it again when it is opened and keeps the last 16 in memory. A test is marked as outdated when the shape, density or grade of its part has changed.
- When there is no room, a new test takes the place of one whose part is gone. After that the agent gives up its own oldest one, and a person is asked to delete one. A test that a person set up stays theirs when the agent repeats it.
- A test in `stress.json` that cannot be read is skipped, and the others still open.
- The server saves a snapshot after every test, new name, deletion and change of a material, and keeps every version of a design of the team. Of a design in a private account it keeps the newest two. With a detailed design each takes a few megabytes of MongoDB. A release from before stress tests cannot open a snapshot that has one.
- Each calculation runs in a process of its own, without the server's environment. Two run at a time (one with 6 GB of memory or less), six can wait, and each ends after 120 seconds. Stopping the run of an agent stops its test.
- A result with a doubt is only a rough estimate and never a pass. Show the doubts wherever the safety factor is shown. They depend on the load, so read them with `readStress` or `judgeStress` for the load on screen.
    - Three doubts only say how high the highest stress gets: a sharp inside corner, where it has no true value, the rim of a hold, and a hole or inner rounding only a few cells wide, or a shallow groove that the cells close. They stop mattering once the part has five times the reserve that is needed.
    - The others always count: walls thinner than a cell that carry load or bend furthest, which come out too stiff, walls hardly thicker than a cell that bend, a gap that counts as solid, solids that touch or overlap but were never fused, loose pieces that were left out, buckling that could not be worked out or that may come sooner because the walls are too thin for the cells, a peak that a finer grid still moves, a face that lifts off, bending of more than 10% of the size of the part, stretching of more than 5%, and a solution that did not settle.
- A gap that is too narrow to keep the cells on its two sides apart counts as solid. A straight one along the grid needs one empty cell, a slanted one two to four. The grid gets finer when that happens, and the result says so if the gap is still closed. Gaps are found by following the material from cell to cell, so one that ends close to a wall counts too. A cut that ends inside the material counts as such a gap when it leaves less than 70% of the wall, and as a groove otherwise. The finer grid is skipped when it would not open the gap either.
- Thin walls are looked for where they are, not on average, and at any slant. One that fills less than nine tenths of a cell is in doubt when it carries a good part of the load, or when it bends and what moves furthest is the wall itself or something that hangs on it. Fins that carry nothing get none. The cells see the middle of such a wall, where bending leaves no stress, so the energy that the bending takes says how hard the wall is pulled.
- A wall of one to two cells has the opposite trouble: the cells feel it bend but show as little as half of its stress. Where a coarser grid sees less than half of what this one does, the stress still grows with every finer grid, so the grid gets finer and the result is in doubt if the wall may be stressed as much as the rest. Single spots, such as the bend of a sheet, do not count.
- Some thin places still go unnoticed: a pin or a strip that lies in a single row of cells, and a straight lip just under two cells thick that carries more than the rest. A cut that no cell sees is always in doubt, but the stress beside it is not in the numbers.
- The solver works on ever larger cells to get to the answer quickly. These follow the material: what a gap keeps apart in the small cells stays apart in the large ones, so slim legs side by side bend and buckle one by one.
- The buckling load and the natural frequencies are looked for in cells twice as large, and the small cells finish the search. For buckling they do so only when the part would buckle at less than five times the load at which it gives way.
- Cells make a thin part too stiff, and cells twice as large about four times as much. So the difference between the two sizes tells what ever smaller cells would come to, and the buckling load and the frequencies shown are corrected by it. When the larger cells make the part more than 2.5 times as stiff, they are too large to go by. Then nothing is corrected, and frequencies from there on are left out. Buckling is in doubt in that case and when the correction is over 20%, if it comes before the part gives way.
- Large thin sheets get wider cells, so that the number of cells stays within what the time limit allows. They and parts full of narrow gaps, such as springs, take the longest: up to a minute, and on a busy machine some reach the limit.
- Buckling and natural frequencies are left out when their own calculation does not settle. For buckling the result says so. A wall thinner than a cell may really ring lower than it does here, so only the frequencies below that are shown, and sometimes none. Buckling at more than 200 times the load is not shown. A part that is free to move has no natural frequencies.
- The reactions of fixed holds are corrected to balance the loads exactly.

A first setup follows from the joints and neighbours:

- The part is held where it hangs on whatever is closer to the base of the machine. The base is what is bolted down, the part between several wheels or legs, or else the heaviest part.
- A hinge holds the wall of its hole. Any other joint holds the face it lies in front of. Several legs under one face hold it once, and a wheel is never held by the tread it stands on.
- Everything that hangs on the part pulls at its joint with three times its weight, shared between the joints that carry it. A motor adds its torque. A wheel or foot gets the push of the ground instead.
- A part that carries less than 50 N also gets the push of a hand, 50 N at the far end.
- A thin plate that lies on its broad side is held at two ends. Held all over, it could not bend and would pass every test.
- A part with a single surface, such as a ball, cannot be tested, because nothing is left to push on once it is held.

Compared with textbook formulas for steel parts:

| Case                                                  | Compared                 | Difference   |
| ----------------------------------------------------- | ------------------------ | ------------ |
| Bar 10 × 10 × 100 mm, pulled                          | Stretch                  | -0.2%        |
| The same bar, clamped at one end and bent             | Deflection, peak stress  | -0.4%, +8.4% |
| Shaft Ø20 × 60 mm, twisted                            | Peak stress              | +1.3%        |
| Round plate Ø100 × 3 mm, clamped rim, pressure on top | Deflection, peak stress  | +1.0%, -5.3% |
| Strip 120 × 40 × 5 mm with a Ø10 mm hole, pulled      | Peak stress at the hole  | +0.2%        |
| Column 10 × 6 × 200 mm, pressed                       | Load at which it buckles | +0.1%        |

How finely a round shape is drawn moves these values by up to about a point.

The stress right next to a clamped face is higher than the simple formula says, because a perfectly rigid hold also stops the part from getting thinner. For the pulled bar that is 27% above force divided by area.

## Physical connections

Run `bun apps/cli/src/main.ts inspect --workspace "$PWD/experiments/<id>" --json` to rebuild a design and list joint warnings. Agent previews and publication use the same CAD inspection. A rejected edit stays in the disposable workspace for up to two corrections. Only a passing draft replaces the saved files. Scored tests share one three-attempt budget.

Place both anchors at the same physical point (within 0.5 mm). Model a cylindrical pin on one part and cut a matching bore in the other. Put the anchors inside the bearing length. Use 0.2 mm radial clearance. The inspector samples oriented CAD triangles around the hinge axis, checks alignment, and checks for material at fixed and sliding anchors. These are local assembly checks. They do not prove manufacturability, full travel, or dynamic performance. Existing saved replays are unchanged.

The [four-bar wiper](../examples/wiper/) uses a frame-mounted motor. Its controller integrates persistent speed error to counter the linkage load within the specified torque cap. The CAD integration test checks three 70° round trips in 4.8 s, return within 3° and anchor separation at most 0.5 mm. This regression uses Rapier. It is not an official FunCADBench result.

## Replicad previews

Start Docker and run `pnpm cad:setup` from the repository root before the first build. Repeat after changing runner code or CAD dependencies. The build uses the pinned Node image, Replicad and OpenCascade from the workspace lockfile. No credentials are needed to compile a local design.

To check the runner without Grok, run `CAD_INTEGRATION=1 pnpm --filter @repo/harness test`. For an initialized experiment, `bun apps/cli/src/main.ts build --workspace "$PWD/experiments/lift" --json` returns the compiled model after you place a valid source pair in its workspace. The CLI does not publish an iteration.

The server builds changed files before publishing them. The runner receives TypeScript and geometry keys on stdin in a disposable, unprivileged container with no project mounts, no external network, a read-only root and a temporary work directory. Each build has one CPU, 768 MiB of memory, 48 processes, a 25-second deadline and a 12 MiB output limit. The host checks returned coordinates and triangle indices, converts millimetres to metres, and applies the assembly description. Previews support up to 256 parts and 300,000 combined vertices and triangles. A triangle mesh is the initial collision representation. The saved preview includes joint definitions and a revision ID for playback.

Where the server itself runs in a container without Docker, a child process does the same work, see [isolation without Docker](#isolation-without-docker).

On a write or edit, the server starts a fresh container to load OpenCascade while the agent writes. An unused runner expires after two seconds. Each container receives at most one design.

The server enables live preview, test planning and visual review for persisted chat. A first design request can start one extra read-only sketch session in parallel with planning or CAD. It has a separate workspace and session ID, a 60-second deadline and an output limit of eight validated parts. It streams one JSON object per line. When enabled, this worker owns sketch generation and the designer writes CAD directly. On blank projects the designer and test planner can start together with agreed part IDs. Terrain-dependent designs wait for the course. CAD takes priority and cancels any remaining sketch work.

For a new design Grok can write `preview-1.json`, `preview-2.json` and so on in the disposable workspace. Each file represents one part, for example `{"id":"arm","name":"Arm","shapes":[{"type":"rod","from":[0,0,0],"to":[40,20,0],"radius":4}]}`. Boxes take `center` and `size` triples. Sketch coordinates are absolute millimetres. Use matching part IDs in the final assembly. Each successful tool call can publish changed sketches via `agent.sketch`. Invalid or missing sketches are skipped. The browser labels them as approximate, and only the validated source pair can produce saved CAD or enter Rapier.

When a provider edits files without the host tools, the server publishes the validated CAD revision before stepping Rapier. `agent.motion` carries a sample of world transforms (SI) for that revision at up to 30 Hz of simulated time. Live tests target 4× speed. Rendering skips stale revisions. Playback and scoring use the full recorded frame sequence. Headless runs keep their normal simulation speed.

During editing, the harness samples both files every 200 ms and builds a changed pair after two matching reads. Builds run serially. Only a valid, still-current draft emits `agent.preview`. The client fetches the latest mesh by session and revision, keeping the previous model and camera while edits are incomplete. With `simulateDrafts`, live physics can start before the designer exits. Only an unchanged file pair reuses its simulation during final evaluation.

Every version that builds is also written to `draft.json` in the experiment directory. When a run ends normally, or once one of its iterations was tested, the draft is deleted. When it fails, times out or is stopped, the harness makes the draft the saved design and the terminal event carries `preview: true`. A draft with fewer parts than the saved design is dropped, because it is most likely a rewrite that had only begun. A server that starts keeps the drafts a stopped one left behind (`$$experiment.recoverDrafts`).

The harness retains the latest successful `preview.json` outside the editable workspace. On `agent.completed` with `preview: true`, the client fetches the saved model through `experiment.preview`. The URL parameter `?experiment=<id>` reopens the saved model on this server.

### Isolation without Docker

A design is code, and on a server with sign-in it can come from people nobody knows. `CAD_RUNTIME=process`, which the Docker image sets, runs each build as a child process with these limits:

- **Node's permission rules.** A build reads the runner, its libraries and its own empty work folder, and writes only in that folder. It cannot start programs or workers. It gets none of the server's settings in its environment.
- **A system user of its own**, when the server runs as root. Four builds can run at once, each as another user: `CAD_UID` and the three numbers after it. The work folder is closed to the others, and so is `EXPERIMENTS_ROOT`.
- **A kernel filter**, also when the server runs as root. `kernel-filter.ts` lists the system calls it refuses: network and local sockets, other programs, namespaces and shared memory. `setpriv` loads it, which needs util-linux 2.41 or newer. The image uses Debian 13 for that.
- **Time and size.** A build has 35 seconds, 320 MB for its JavaScript objects and 12 MB of output. Up to 24 builds wait for a place, each for a minute at most. The next one is turned away.

A server that runs as root builds nothing when `CAD_UID` is missing or the filter does not load. It never falls back to an unprotected build.

At start, `cad-guard.ts` runs a small probe the way a build runs. It tries to read the settings of the server and to open a socket. Then the server builds a tiny design. When the probe gets through, the design does not build, or a production server does not run as root, only admins can sign in. The log says which of these it was, or that the compiler is isolated.

This does not limit the processor time or all of the memory of a build, and the filter is a list of refused calls, not of allowed ones. A server that is not root, such as `pnpm demo` and `pnpm dev:local`, has only Node's rules and takes your own designs only. The stress test runs beside the compiler as the user of the server. It reads numbers and never code from a design.

## Design files (version 1)

See [the wheel and axle](../examples/wheel/). The axle is fixed, the wheel has 0.2 mm radial clearance, and the motor targets 2 rad/s around +Z.

- [design.ts](../examples/wheel/design.ts) imports from `replicad`. Export a synchronous, zero-argument `function design()` ending in a literal object of local solids, for example `return { axle, wheel }`. Use millimetres. Keep placements in the assembly.
- [assembly.json](../examples/wheel/assembly.json) contains `version: 1`, a name, nonempty parts and an array of joints. Each part has a stable ID, display name, geometry key, material, motion and transform. Several parts can reuse a geometry. Positions are metres. Supply density in kg/m³, friction as a coefficient and rotations as unit quaternions. A material may also carry a `color` as `#rrggbb` and a `finish` from `FinishZod`. Both only change how the part looks. Without them viewers derive a look from the material's name. `instructions.ts` in the harness tells agents what each finish is for.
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
  stress.json   # optional, stress tests of single parts
  preview.json  # after a successful CAD build
  draft.json    # only while a run is active
  workspace/
    design.ts
    assembly.json
  versions/<time>-<revision>.json.gz  # designs saved without a check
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

A run without measurable checks saves no iteration. Whenever the saved design is replaced, the harness therefore keeps the one before it and the new one in `versions`, unless an iteration holds them. Each file has the source pair and the model. The newest 30 stay. `$$experiment.getVersions` lists them, and `preview`, `readSource`, the export and `experiment.simulate` accept a version's ID. A version was never tested, so it is not in `getIterations` and agents do not see it as a result.

Servers can share the database, but each keeps its own experiment files. When a design's experiment directory is missing on the server that receives a message, chat recreates an empty experiment under the same ID from the first stored message and asks the agent to rebuild the model from the conversation. The link in the database never changes, and an existing directory is never replaced.

Everybody who can reach a design can rename and delete it: the whole team for its designs, and only the owner for those of a private account. The app calls designs projects. Both are refused with a conflict while the design runs on the server that gets the request. A rename keeps the design's place in the list and stops automatic naming.

`design.remove` erases nothing. It sets `deletedAt` in `app-designs`, which hides the design and its chat, and moves the experiment directory to `.trash/<experiment-id>` beside the others. The disk space stays in use. The team's designs stay there. Designs of a private account are erased for good after 14 days, or earlier when the account needs the room. To bring a design back, find its `id` in `app-designs`, sign in to the app and run this in the browser console:

```js
await fetch('/trpc/design.restore', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ designId: '<id>' }) });
```

File permissions and frozen objects alone cannot isolate untrusted processes. Before enabling shell access, mount only the editable subtree in an isolated workspace. Bind the CLI to one experiment through a trusted broker. Reject caller-supplied host paths. Run compilation behind `DesignSandbox` with no inherited environment, credentials, host access or network. Limit resources and validate outputs. Never execute generated code in the server or browser.

## Events

`agent.events` is a tRPC SSE subscription scoped by experiment ID. When the browser learns the experiment ID after dispatch, include `sessionId` to receive up to 128 recent session events before continuing live. The server retains only the latest session for each experiment in memory, excludes motion samples, replaces obsolete previews and review pictures and expires the buffer 30 seconds after completion. Without `sessionId`, the subscription remains live only. Preserve event IDs and UTC timestamps for future replay.

`agent.progress` is a short line about the run: `status` says what is happening right now and is not kept, `thought` is a title Claude gives its thinking, `stage` a step of the harness and `note` a message between agents. Tool events carry a one-line `label` and `detail`, never raw arguments or results. `actor` names the specialist that caused an event. `recordActivity` in `@repo/types` turns these events into the activity log. The server stores that log with the reply and the web applies the same function to live events. Inject viewport delivery through `send`.

The web chat opts into one static review for ordinary CAD edits and motion review for scored experiments. Both only run for providers without host tools, because the others look at their design themselves. The server renders the picture. `agent.review` carries it to the browser before the reviewer starts, which is the one place where pixels travel in SSE.

The server renders its own pictures of a design with `$$harness.render`, a software renderer in `@repo/cad`. No browser is involved, so reviews also work when nobody has the design open. `$$harness.distance` and `$$harness.clearances` measure gaps and overlaps between the placed meshes, over one pose or a whole motion. `$$harness.lookUp` searches the signatures of the installed Replicad and a set of tested recipes. A failed build names the line of `design.ts`, the call that failed and a likely cause. Treat that text as untrusted, because generated code can influence it.

The server writes `preview.png` in the temporary review workspace. A provider with `visualReview` enabled should inspect it before revising the source. Grok uses Read. The same CAD and joint checks apply to revisions. The review is skipped when the agent has already looked at the final version with `view_design`. Missing renders, unchanged files and failed revisions leave the first model saved. The host removes the temporary PNG with the workspace. The provider may retain the image in its own session history.

`GET /export?experimentId=…&format=stl|step` downloads the current design, as STL built from the saved preview or as STEP rebuilt in the CAD sandbox. `&iterationId=…` downloads that saved iteration instead; the web app sends it while an earlier iteration is shown. Both use millimetres. The CLI writes the same files with `--output`.

CLI-to-server transport and artifact delivery remain unimplemented. Use the contracts in the package entry points. Do not pass evaluation criteria to generated code or import engine runtimes into the SPA.

## Assistant requests

Short requests beside a run go through `ask` on the provider and `apps/server/src/assistant.ts`: `suggest` offers next steps after a reply, `complete` finishes the prompt the user is typing (Tab accepts it) and `name` names a project. They see the current parts, joints and conversation, use the quick model and never change files.

`talk` answers aloud for the whole team. It takes what the user said, or `progress` or `finished` when the team should speak up by itself, and the last spoken turns, which are not stored. It also sees the live run: who works on what, the newest steps and what came out. The reply holds the words to read, the parts and agents they name, and an action. `send` hands a request to the ordinary chat, or to its queue while a run is working; the spokesperson never changes a design itself. A newer question for the same design cancels the older one.

Speech stays in the browser (`apps/web/src/features/voice`): SpeechRecognition listens, speechSynthesis reads, and neither needs a key. Chrome, Edge and Safari can listen, Firefox cannot, and Chrome sends the sound to Google to recognize it. The server never receives sound. While the app speaks it keeps listening, so the user can cut in; words that match its own text are dropped as echo. Phones cannot do both, so there a tap on the orb interrupts. The `Permissions-Policy` header must allow `microphone=(self)`.

A design created without a name is stored as `New project` with `unnamed: true`. Its first message starts a naming request beside the run. When that request fails, the name comes from the words of the message. A name the user has set is never replaced.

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

Grok receives a temporary prompt, a copy of the two source files, an optional review image, a file tool allowlist and a deadline: a run ends after six minutes without a sign of life or 30 minutes in total. Only successful runs can publish regular source files back to the workspace. The host supplies history directly. The agent cannot run shell commands. Permission rules keep its file tools in the design folder; the sandbox of the CLI stays off, because it does not start with that many rules. The harness runs the generated design separately in Docker. Keep this unauthenticated server on loopback for trusted local use.

## Claude runs

Claude gets the host tools in `apps/server/src/design-tools.ts`: `apply_edits` changes both files and builds them in one step, and writes nothing that does not build. `check_design`, `view_design`, `measure_design`, `run_simulation`, `stress_test` and `cad_reference` build, show, measure, simulate, [stress test](#stress-test) and look up the Replicad API.

The lead can build a team (`team.ts`). It decides that itself, unless `team` in `agent.sendMessage` asks for one, which the Team switch in the composer sets. `agent.models` reports in `teams` whether the provider can. `delegate` starts specialists with a role (modeler, mechanism, tester or reviewer) and returns at once, so the lead keeps working beside them. Up to three work at the same time and up to six join one run. All of them share the workspace and their edits go through one queue. They talk with `send_message` to one member or everyone and with `ask_teammate`, which waits for an answer. Any message ends that wait, so two members that ask each other are never stuck. After a change the others read who changed which parts with their next step. `wait_for_team` gives the lead messages, reports and, once everyone is done, the state of the combined design.

A specialist that is done keeps its conversation: `RunOptions.standby` holds its run open and a message by name wakes it, so a reviewer can send work back. The lead's run ends when nobody works any more and it has read every report. Testers and reviewers cannot edit. Specialists cannot delegate, move the user's camera or change the test world. `agent.team` carries the whole team whenever a status, a focus or a current step changes, and is stored with the reply. Notes between members are `agent.progress` events of kind `note` with `actor` and `to`.

A message can join a run that is already going: `agent.addToRun` takes `{ designId, additionId, message }` and answers `{ accepted }`. `additions.ts` keeps the messages of one run. The lead reads them between two steps through `RunOptions.inbox`, and one that waits for its team is woken. It gets each message together with the original request and is told to finish that request afterwards. Before the run ends it is asked once more to compare its work with everything the user asked for. From then on the run accepts no more messages, and the web client sends a refused one as the next turn. `agent.addition` and `agent.addition.read` report the message and where in the reply it was read. Both are stored with the reply. The same `additionId` counts once, so a client may retry. `agent.models` reports in `additions` whether the provider can.

`apps/server/src/demo-provider.ts` is a scripted provider for local development without an API key. It builds one small rover with the real tools and a real team.

A run is stopped after seven minutes of silence or 45 minutes in total. After 30 minutes the lead and its team are asked to finish. The provider asks again after a dropped connection, an overload or five silent minutes, because the conversation only grows when an answer is complete.

To switch providers, implement `AgentProvider` inside `@repo/agent` and select it in `apps/server/src/agent-provider.ts`. Emit only public messages, `agent.progress` lines and tool status, throw on failure, and stop the process on cancellation. The server owns terminal events and the harness owns file publication.

## Server project storage

The server saves an experiment when created and after each agent run, including failed or cancelled runs. MongoDB GridFS holds compressed snapshots of CAD sources, previews, test inputs, terrain, iteration results, replays and available review images. The server publishes the new version in `experimentHeads` only after upload and rejects stale writes. Keep the heads and both `experimentSnapshots` collections together in backups.

Opening a saved project restores its current version under `EXPERIMENTS_ROOT` on demand. Wait for the run to finish before switching machines. Live streams, unfinished edits, credentials and CLI-only runs stay local. The archive limit is 256 MiB before compression including base64 overhead. Older versions of the team's designs and local restore directories have no automatic cleanup. Of a design in a private account only the newest two versions stay stored.

`clean-up.ts` runs at start and every six hours. It goes on with [deletions of accounts](#deleting-an-account) that did not finish, erases the designs that members removed more than 14 days ago, and empties the Grok Build folders of accounts that nobody used for 14 days. It never touches the team's designs.

Run `bun apps/server/src/import-projects.ts` from the repository root on each machine with pre-existing projects. It skips experiments already in MongoDB and reports missing local files.
