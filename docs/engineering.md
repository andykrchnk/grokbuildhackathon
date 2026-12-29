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

The AI connection of a removed username stays as well, and the next person with that username would use it. So before you take a username out of `ALLOWED_USERS`, let the person remove the connection in the app. Afterwards you can only do it yourself: delete the entry with that `_id` in `provider_connections` and empty the folder `u-<username>` in `GROK_HOMES`, which is `grok-homes` beside `EXPERIMENTS_ROOT` unless you set it, and those with a tool in front of that name, such as `codex-u-<username>`. Do not delete a folder, because it keeps its system user taken. Somebody who moves to a GitHub account in `ADMIN_GITHUB_IDS` finds the projects of the team there and connects their AI again.

The same goes for the agents that a removed username put in its team: delete the entry with that `_id` in `app-teams`.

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
| Any other account from Google or GitHub | Member | One, private         | Always their own                                |

`ADMIN_GITHUB_IDS` takes numeric IDs, because a GitHub name can be given up and taken by somebody else. An account from Google is never an admin. The role is not stored. The server works it out on every request, so after a change of the lists it also holds for sessions that are still open. When a member becomes an admin, the private projects stay stored and are out of reach until the ID leaves the list again.

A design of a member carries the ID of the account as its `workspace`. A design without that field belongs to the team. `access.ts` decides what a request can reach, and every tRPC procedure and `/export` ask it first. A design or an experiment of somebody else gets the same answer as one that does not exist. Admins do not see the projects of members either. An experiment without a design, such as those of the seed scripts, belongs to the team.

A release from before accounts does not know the `workspace` field and shows all private projects to the team. So when something is wrong, fix forward instead of rolling back. To stop members meanwhile, remove the client IDs and secrets of Google and GitHub and restart the server. Their accounts and projects stay stored. `ALLOWED_USERS` has to name somebody then, because a server without any way to sign in does not start, and Railway leaves the old one running.

Build a new procedure on `procedure` in `router.ts`. It refuses a call that names neither a design nor an experiment. `unbound` is for calls that need none, and `access.test.ts` lists all of them.

### Sessions

The session is a signed, HTTP-only cookie that lasts seven days. Signing out ends it on the server too, also after a restart. So does removing the username from `ALLOWED_USERS`, deleting the account or changing `SESSION_SECRET`. An open event stream ends within 15 seconds after its session, and at once when its account is deleted.

Sign-ins that fail or are never finished count towards one limit, 20 in 15 minutes for each internet address. A sign-in counts from its start until the person has proved who they are, so at most 20 sign-ins for each address can be under way at the same time. For one username it is five wrong passwords. One address can also make only 20 new accounts an hour. People behind one Wi-Fi often share an address, so raise `MAX_NEW_ACCOUNTS` in `auth.ts` before a bigger workshop.

`GET /auth/me` tells the web app who is signed in. To a signed-out browser it answers 401 with the ways to sign in that this server has, and the sign-in screen shows only those. The page `/privacy` says what is stored and needs no sign-in. Keep it true when you change what the server stores.

Accounts, used sign-ins, passkey challenges and the counts of all limits live in the memory of one process, so run one server per address.

### Landing page

On a server with a sign-in, `/` shows visitors the landing page and everybody who is signed in their projects. The landing page is made of plain files in `apps/web/public/welcome/`. They are not built, so edit them directly. `/welcome` shows it to everybody, and `/sign-in` always opens the app.

- `web.ts` decides by the session cookie. A link with `design`, `experiment`, `sign-in` or `account` in its query belongs to the app. Add a new name there when the app starts to use one on `/`.
- The cookie is strict, so the browser leaves it out when somebody comes from another site. Then a script at the top of the landing page looks for the username that the app keeps in the browser and goes on to `/sign-in`. For the same reason Google and GitHub lead back to `/sign-in`.
- Vite and a server without a sign-in open the app at `/`. Look at the landing page under `/welcome/index.html` there.
- Browsers keep the files in `/assets/` for a year, because their names change with them. They ask for everything else each time and get it again only when its content has changed.

### Limits for members

TendonAI is a demo, and everybody shares one server and one volume. So members have limits. The numbers are in [limits.ts](../apps/server/src/limits.ts). The first two come from `DEMO_LIMITS` in `@repo/types`, because the pages name them too.

| What                                                 | One member |
| ---------------------------------------------------- | ---------- |
| Projects                                             | 1          |
| Stored files and versions, those of deleted ones too | 25 MB      |
| Runs of the design agent started in 24 hours         | 30         |
| Requests to `/trpc` and `/export` in a minute        | 300        |
| Requests that are answered at the same time          | 12         |
| Open pages that follow a design                      | 8          |

Of the work below, a member can have one of each kind at once. How much all members together can have depends on the memory of the server:

| At once, of all members together         | Below 3 GB | From 3 GB on |
| ---------------------------------------- | ---------- | ------------ |
| Runs of the design agent                 | 1          | 2            |
| Simulations, waiting ones too            | 2          | 8            |
| Stress tests, waiting ones too           | 2          | 4            |
| Downloads                                | 1          | 2            |
| Requests that read or send a whole model | 1          | 2            |
| Prompts that are being improved          | 1          | 4            |

- **Waiting.** A member's request for a model, a simulation, a stress test or a download waits up to 15 seconds for its place, and the accounts take turns. A run does not wait. It is refused at once.
- **The team.** Admins, and everybody on a server without sign-in, have none of these limits. They share what the server can do at once: two runs, or three from 3 GB of memory on. Members never get the last of these places. In the queues for simulations and stress tests the team goes first. CAD builds have one queue for everybody. `limits.ts` has a few numbers for the team too, such as three whole models at once below 3 GB.
- **Storage.** `room.ts` measures what is stored before a run or a new project starts, and in a run before each further attempt. So a project can go over the 25 MB by one tested version. Then the run ends with the reason, and the next one is refused. The person can look at the project, download it or delete it. A new project erases at once what the account deleted before. So does a run that finds the account full.
- **Disk.** While less than 15% of the volume with `EXPERIMENTS_ROOT` is free, members cannot start runs or projects. On a large volume 1 GB is enough. The disk of MongoDB is not checked, so give it room for the accounts you allow.

`places.ts` counts what goes on, and a restart sets those counts back. A refusal is a 429 with a sentence for the person. The limits for connecting an AI provider are in [PROVIDERS.md](PROVIDERS.md#host-it-yourself).

`http.ts` also refuses requests that would fill the memory or hold it for a long time:

| Refused                                                                                                | Answer |
| ------------------------------------------------------------------------------------------------------ | ------ |
| A body of more than 256 KB                                                                             | 413    |
| A body that has not arrived after 30 seconds                                                           | 408    |
| More than 20 bodies on their way from one account or, before the sign-in, one address, or 400 together | 429    |
| Another answer, while a member has not fetched 64 MB of earlier ones, or all members together 192 MB   | 429    |

The last two do not count for the team. An answer that nobody reads is dropped after 75 seconds.

### What a server needs

Give a server for others at least 2 GB of memory. Beside the server itself, a run of a command line tool such as Grok Build takes about 450 MB, a stress test up to 750 MB and a simulation up to 370 MB, the last two for a few seconds. With less memory the server does less at once, but a run and a stress test can still be too much together. Then Linux should stop one of them and not the server, and the person reads that the memory ran out.

The server asks for its memory at start and needs no setting for it:

| Memory         | At once, of everybody                                                          |
| -------------- | ------------------------------------------------------------------------------ |
| Below 2 GB     | Two runs, two CAD builds, and one simulation or one stress test                |
| From 2 GB on   | The same, but a simulation and a stress test do not wait for each other        |
| From 3 GB on   | Three runs, four CAD builds and [more places for members](#limits-for-members) |
| More than 6 GB | Two simulations and two stress tests as well                                   |

Every specialist that runs on a command line tool is one more such program, also in a team whose lead works with an API key. One that is done keeps its program, so that it can go on at once, until another one of its team needs the place or the team ends. Runs and specialists share one pool of places (`maxTools`): two below 3 GB, three with 3 GB, five with 4 GB and fourteen with 8 GB. So a team works also where only one of them fits: its agents [take turns](#runs-with-host-tools). A run always finds a place while no team is at work. Below 4 GB a specialist takes the place of another run, and then a new design waits, also one of an admin. Designs with an API key need no place here. The planner and the quick sketch of a command line tool are programs too, but they never take the place of a run that could still start. So with 3 GB or less the planner runs before the designer, and the designer draws the sketch itself.

The places are counted with the 450 MB from above, which is on the safe side. The agent mode of Grok Build took about 95 MB for each program after a short conversation, on macOS as well as on Linux. A long run was not measured on Linux.

The volume holds the files of all projects and the sign-ins to the command line tools. Count up to 25 MB for each member, about 15 MB more for one who uses Grok Build, the projects of the team, which have no limit, and the 15% that stay free. MongoDB needs a disk of its own for the accounts, the conversations and compressed copies of all projects.

Grok Build for Linux is a single program. Everybody runs the one in the image, and nobody gets a copy. The build for macOS unpacks another program of about 350 MB. If a version for Linux ever does the same, the server unpacks it once for everybody into the temporary folder of the container, outside the volume. When that does not work, each person gets a copy on the volume. The log says at start which of the three it is.

The image uses Bun 1.3.14. Do not run a server that others can reach with a Bun before 1.3.11. A stranger could stop it: it hangs for ever when an upload that is sent in pieces is cut in the middle of a line end.

### Command line tools of other people

Grok Build, and with `USER_TOOLS` also Claude Code and Codex, work on the server for people nobody knows. Each person has a home folder and a system user of their own for each tool. The tools are told to load no hooks, plugins or MCP servers of the person. The only MCP server they get is the one with the [host tools](#runs-with-host-tools), which starts no program. That is not enough: the settings that an organization sends to its members are stronger than ours, and they can start programs. So two more things hold there:

- **The kernel refuses other programs.** `cli-barrier.ts` prepares it and `setpriv` applies it to every start, which needs util-linux 2.41 or newer. Claude Code and Grok Build get a filter that lets them start threads but no processes. Codex needs one helper for every step, so for Codex Landlock names the two files that may run.
- **Only personal plans.** Claude Code and Codex note the plan in the sign-in. When it is not a personal one, or none that TendonAI knows, the sign-in ends and its files are deleted. The plan is checked again before each run. When it is no longer a personal one, nothing starts and the person has to sign in again.

At start, the server tries for each tool whether a shell behind the same barrier can still start a program, and whether the tool itself starts. When one of them goes wrong, nobody can sign in to that tool, and the log says why. The build of the image tries the same with the real tools, and with settings that would start a program. It also lets the real Grok Build and Claude Code lead a conversation with a stand-in for the model: the lists of tools they offer are exact, a call reaches the host, a note and the news of a team arrive, and afterwards the design folder belongs to the server again.

The design folder belongs to the system user of the tool while it works. When Grok Build and Claude Code of one person work in the same team, one of them owns the folder and the other gets in through its group. Each loses access with its last run. There is no room for a third user, so a third tool is refused in words for the user, and the AI of the lead does its task. The build of the image tries this as well.

### Deleting an account

Members find **Delete account** in the account menu. They type a word, and sign in again when the last sign-in is more than ten minutes old. That shows that the browser can still open the same Google or GitHub account. It does not ask for a password. Admins cannot delete their account there, because their projects belong to the team.

`account-erase.ts` first closes the account, ends its open requests, its runs and its sign-ins to the command line tools. Then it erases the connected AI provider, the agents the person put in their team, the files, stored versions and messages of every design, the designs and at last the account. When a step fails, the account stays closed, and the deletion goes on at the next start or clean-up. The same person can sign in again later and starts with an empty account. Backups of the database are not touched.

To delete the account of a member yourself, set `deletingAt` of its entry in `auth_accounts` to a date and restart the server. `subject` in that entry is the ID at Google or GitHub.

## Coordinates and ownership

Use right-handed coordinates, +Y up, and unit quaternions in x, y, z, w order. Part transforms map local coordinates into the world. Mesh vertices and colliders are local. Joint frames are relative to each body, with the axis in frame A. Mesh triangles use zero-based indices. Positions and box dimensions use metres. Convert CAD millimetres to metres by multiplying by 0.001 at compilation, and multiply by 1000 for millimetre exports. Keep this conversion out of physics and rendering.

Time is in seconds, mass in kilograms, density in kg/m³, angles in radians, angular speed in rad/s, gravity in m/s² and torque in N·m. Replay time is step × timeStep. Measurements and objectives use matching SI unit strings. The grouped assembly is the existing part index. Compiled designs add reusable part definitions and joints. Frames hold changing transforms keyed by part ID.

## Rapier playback

Run `pnpm cad:setup` once with Docker running. From the repository root, run `bun apps/server/src/seed-pendulum.ts` with the server’s `EXPERIMENTS_ROOT`. Open the printed path in the web app and press Play. The example uses a fixed stand, an 800 mm rod released at 30°, a revolute pivot and a steel bob fixed to the rod. It needs no agent login.

The viewport requests 10 seconds at 120 Hz for saved designs with joints and dynamic parts. The server checks the revision before simulating. The last three simulations of a version of a design are kept in memory, so the same question is not calculated twice, also not by the scored test. A stopped or failed one is not kept. Each simulation runs in a process of its own, without the server's environment, and ends after 60 seconds. Time when the computer sleeps does not count, here and for stress tests, because the limit is counted in 60 short steps. The person then reads that the design takes too long to simulate. One runs at a time, or two with more than 6 GB of memory. Others wait for up to two minutes, those of the team first. Frames include the initial pose. Playback interpolates position and quaternion rotation in the original CAD coordinate system. Drafts and older previews without revision IDs stay static until rebuilt. The CLI `simulate` command rebuilds the workspace from source and accepts its own step count and timestep.

Each run uses a separate Rapier world. The solver works in centimetres, because at metre scale the inertia of parts of a few millimetres falls below its rounding limits. Inputs and results stay in SI units. Parts connected by fixed joints move as one rigid body. A moving joint inside such a group is an error.

Fixed meshes retain their triangles. Moving meshes collide as convex hulls. Their mass, centre and inertia come from the real mesh, so a hollow part weighs what the part list says. When two hulls overlap at the start, one of the parts collides with its real surface instead, so a load can stand in a tray. Two hollow parts around each other cannot collide in Rapier. If their surfaces are apart at the start they pass through each other, and `passThrough` in the result names them. Dense, centered cylindrical meshes with two complete circular rims on a local coordinate axis use smooth Rapier cylinders. Parts connected by a joint ignore mutual contacts.

Moving joints require identity frame rotations and the same local axis on both bodies. Revolute motors apply equal and opposite angular impulses limited by maximum torque times the timestep. Environment objects are shifted by 0.03 mm, because the contact search can fail for two shapes with exactly the same centre. A simulation that breaks down ends with an error naming the time and the part. The visible grid is not a collider.

Each output interval is divided into equal steps of at most 1/480 s, or 1/1920 s with a motor attached to a fixed body, which reduces hinge separation on long arms. Each step refreshes torque and contacts and runs 24 internal constraint iterations. Output intervals above 1/8 s are unsupported for motorized worlds. Measurements such as peak tilt are sampled at the requested output rate. Stored replays retain the original physics results.

Run `CAD_INTEGRATION=1 pnpm --filter @repo/harness test` to check the [compact car](../examples/compact-car/) at 30–960 Hz. Rates dividing 480 share a solver step and have to agree. Nothing steers the car, so rounding alone moves it up to about 0.3 m sideways over 8.7 m, and other rates end elsewhere within that range. `packages/harness/src/physics.test.ts` covers small parts, hollow parts and fixed joints.

## Design and test

Start a new chat with “Build a vehicle that travels 5 m in 3 s without tipping. Limit drift to 0.5 m.” Vehicle prompts with a forward distance (up to 100 m) and deadline (0.1–30 s) retain the existing ground test. Explicit experiment settings take priority. For other new web prompts, `agent.sendMessage` sets `autoEvaluate`. A separate read-only provider call receives the original requirements and a menu of supported measurements. It returns JSON, never executable test code. The harness freezes the validated plan in `tests.json` outside the design workspace. Check the targets and any unverified requirements in chat. To change a target, [write the new one](#changing-a-target).

A plan selects one tracked part, a world axis, an optional rotary input, a duration (0.1–30 s at 120 Hz) and up to 20 checks. See `TestPlanZod` for supported metrics. Dimensions measure the box around the [exact solid](#sizes-of-round-parts) in its initial position. Motion checks use recorded poses. A cycle requires a full driver revolution, a reversal of the output and the requested sweep. The harness interpolates output angle at each full turn, reports the worst return error and measures hinge separation at every recorded frame. Rotary checks assume planar motion about the chosen axis. They cannot establish strength, wear, sealing or other unmodeled properties. The plan lists a wanted strength as “Stress test: …”, for the [stress test](#stress-test) of the part. Other unsupported requirements remain unverified. Empty plans use ordinary CAD review.

An exact value, such as a plate leaning 15°, becomes two checks with the same target, `atLeast 15` and `atMost 15`. The targets stay as they are. The comparison in [compare.ts](../packages/evaluation/src/compare.ts) only treats a difference as equal when rounding explains it, for every check and on both sides:

| Value                | Counts as equal within                              | Where the rounding comes from                                                                    |
| -------------------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Angles in degrees    | 0.0002°, or a millionth of the target if larger     | Rotations written with six to eight decimals                                                     |
| Sizes in millimetres | 0.0002 mm, or a millionth of the target if larger   | The same rotations, single-precision CAD meshes and the subtraction of two positions             |
| Everything else      | A millionth of the target, so nothing at a 0 target | The solver keeps about seven digits. A motor at its torque limit can read a last digit too much. |

A plate at 14.999° still fails. So does a motion that only comes close, because the simulation of a moving part is not a rounding error: ask for a range there. Missing, infinite and wrongly labelled measurements always fail. Stored measurements keep the unrounded value, and the reason of a close miss shows all its digits. Do not raise these limits to make a design pass.

For scored designs, the browser renders eight chronological poses from an immutable replay into a 1024 × 512 PNG. A failed trial supplies the next designer with measurements, failures and, when available, the image. The source stays at the best revision. Rapier records up to 16 distinct part contact pairs to help diagnose interference. Resuming a failed rotary design reuses its recorded feedback and recovers missing contact names from older geometry when needed. For a failed rotary design with reported contact, the server first asks a read-only observer about the motion. A separate repair request proposes one literal replacement in the saved TypeScript. The host checks that it matches a unique location in the scratch copy and sends the result through the same sandbox and tests. The repair consumes one attempt. A separate read-only call reviews the final saved replay. Only deterministic measurements determine pass or fail. Without a renderer, retries still use measurements.

The harness supplies a flat floor and gravity and tracks the dynamic `chassis` at 120 Hz. Distance is final displacement along +X. Tilt is the largest deviation from +Y (default limit 30 degrees). An explicit drift limit checks peak absolute Z displacement. Results describe the simulated model only.

`maximumTilt` is the largest angle, at any recorded frame, between the tracked part's own +Y axis and +Y of the world. Only the rotation of the part's transform counts. A turn about the part's own +Y axis adds nothing. A plate drawn leaning 15° in `design.ts` and placed with an identity rotation measures 0°, because the mesh does not show which way it was meant to stand. Draw such a part upright and lean it with its transform. Whenever a test checks `maximumTilt`, `testBrief` in [harness.ts](../packages/harness/src/harness.ts) tells the designer so with every attempt. A designer without host tools can start its first draft before the test is planned and reads this only with its first correction.

Generated tests and the existing vehicle test allow three design attempts. One session, with all its attempts, may take up to 45 minutes. Planning and final observation run separately. Validation failures consume attempts. Each simulated design gets an immutable snapshot. The agent receives the measured failures and edits the best published source. A passing result stops retries. Use the timeline menu to replay any saved attempt. To compare two scripted motor settings without an agent, run `bun apps/server/src/seed-vehicle.ts` from the root with Docker and the same experiment root as the server. Open the printed path in the web app.

### Changing a target

“Make the upright plate 140 mm tall” in a later message changes what the design is judged by. The new checks take the place of the old ones, and every check that the message does not name stays.

- **Only the user changes a target.** The planner reads each later message in a call without tools or design files. A designer with host tools starts at the same time when the design already has checks and a saved model and [a place](#what-a-server-needs) is left for it. Otherwise the planner goes first. It gets the current checks and the ID and size of each part. The designer chose those IDs, so the planner is told that they are only names. Replies, part names and design files never reach it. It returns only the changes, and each one quotes the words that ask for it. `$$harness.changeChecks` refuses a change whose quote does not stand in the message in whole words, and merges the others. Whether the words really ask for that change is the planner's judgement. The designer cannot write checks, so it cannot lower a target it misses. A “yes” to a number that the agent proposed names no target, so write the number.
- **Old checks stay.** `$$experiment.freezeChecks` stores each new set in `checks/2.json`, `checks/3.json` and so on, together with the quotes. The first set stays in `tests.json`, `objectives.json` or `terrain.json`. No set is ever overwritten. `$$experiment.get` returns the newest one, or an earlier one by its number.
- **Every version keeps its verdict.** `iteration.json` names the set that judged the version. `getIterations` adds the targets of that set, and the Requirements panel shows them.
- **Versions are ranked only against others with the same targets.** The first scored version after a change is therefore saved even when it fails. When the designer leaves the model as it is, the saved model is scored once against the new checks. When the user returns to earlier targets, the versions judged by them count again.
- **The whole team gets the new targets.** Specialists read the first message as the goal of the user, and it still names the old size. So the server adds the changed targets and the user's words to the instructions of each one, or to its task when they change after the run began. This also holds for a team that the user put together. They do not depend on what the lead passes on.
- **Messages during a run count too.** They are read before the next version is scored. When nothing is scored any more, the new checks count from the next message on, and the chat says so.
- **A message waits until it is read.** What the planner has not read yet waits in `unread.json` beside the design and is read with the next message, also after a stopped run or a restart. After two unusable answers about the same words they are given up.
- **A driving test keeps its road.** A message can change the distance, the time, the drift and the tilt. A distance beyond the end of the course, together with its time, other slopes and other terrain are reported as unverified and need a new design. When a chat began without any target, a later message with a distance and a deadline gets the same road as a first one.

The chat names every changed target, for example `Checks changed · height 120 → 140 mm`, and lists what stays unverified. When the planner gives no usable answer twice before the work begins, the run stops and the design stays as it was. This also stops a designer that already works beside the planner, and nothing it built meanwhile is kept. When that happens to a message written during a run, the finished design is saved without a score. Each later message costs one more short model request.

A server from before this change refuses to restore a project that has a `checks` folder or an `unread.json`. Keep that in mind before a rollback.

## Stress test

`$$stressTest` in `@repo/harness` estimates how much one part can take under a steady load. The person starts it in the viewport, the agent with the `stress_test` tool. Neither changes the frozen criteria or the result of a run. The answer is an estimate and never a certificate. It leaves out screws, glue, welds, impact, fatigue and how a print is filled, and it does not pass a load on to the next part.

A test holds the part by faces, loads others (a force, a force on a small spot, a pressure or a torque) and adds the part's own weight. `$$stressTest.suggest` proposes a first setup, described below. The solver in `packages/physics/src/stress` fills the part with small bricks, solves for the bending and reports the highest von Mises stress, the safety factor against the grade's limit, the largest deflection, the reactions and, when the part is pressed, buckling. `judgeStress` in `@repo/types` compares these with the wanted safety factor (2 unless given) and the allowed deflection.

- Units are millimetres, newtons, newton metres and megapascals. Holds, loads and gravity are stored in the part's own frame, so a test stays valid when the part moves. The agent's tool takes and returns the coordinates of the assembled model, like `measure_design`, and converts them.
- The tool of the agent forgives a point that misses the part a little. It moves to the nearest face when that is at most an eighth of the part and 8 mm away and the next face is at least one and a half times as far, or when the point lies inside a hole. The two halves of a drawn hole count as one. When the holds leave the part free to move, a hold on a face that `$$stressTest.suggest` holds too counts as bolted, and only when there is none these faces are held instead, unless a load acts there. The answer names every such change in `adjusted`, and the line in the chat says `supports changed`. A test that a person set up is never changed this way.
- The limit comes from the grade in `packages/types/src/strength.ts`, chosen for the test or assumed from the material's name. A name whose strength is not clear, such as plain "Plastic", needs one. So does a name with a word that `grade-names.ts` does not know, because that word may stand for a foam, a casting or a weak alloy. A stronger alloy than those listed is judged as the weaker one listed, and a softer one, such as pure or cast aluminium, needs a grade of its own. A test without a grade of its own follows the material of the part.
- `stress.json` keeps up to 24 tests with their setup and figures. The coloured picture is not stored. The server calculates it again when it is opened and keeps the last 16 in memory. A test is marked as outdated when the shape, density or grade of its part has changed, or the way of calculating (`CALCULATION` in `stress.ts`).
- When there is no room, a new test takes the place of one whose part is gone. After that the agent gives up its own oldest one, and a person is asked to delete one. A test that a person set up stays theirs when the agent repeats it.
- A test in `stress.json` that cannot be read is skipped, and the others still open.
- The server saves a snapshot after every test, new name, deletion and change of a material, and keeps every version of a design of the team. Of a design in a private account it keeps the newest two. With a detailed design each takes a few megabytes of MongoDB. A release from before stress tests cannot open a snapshot that has one.
- Each calculation runs in a process of its own, without the server's environment, and ends after 120 seconds. Two run at a time, or one with 6 GB of memory or less. With less than 2 GB it also takes turns with the simulations. Six of the team and six of others can wait, for up to two minutes, and the team goes first. Stopping the run of an agent stops its test.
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

Place both anchors at the same physical point (within 0.5 mm). Model a cylindrical pin on one part and cut a matching bore in the other. Put the anchors inside the bearing length. Use 0.2 mm radial clearance. The inspector samples oriented CAD triangles around the hinge axis, checks alignment, and checks for material at fixed and sliding anchors. A warning says what each part has around the axis, such as a bore or a pin with its radius, or solid material on one side only. When a part consists of several solids, the warning says how far each loose one is from the main body and where. These are local assembly checks. They do not prove manufacturability, full travel, or dynamic performance. Existing saved replays are unchanged.

The [four-bar wiper](../examples/wiper/) uses a frame-mounted motor. Its controller integrates persistent speed error to counter the linkage load within the specified torque cap. The CAD integration test checks three 70° round trips in 4.8 s, return within 3° and anchor separation at most 0.5 mm. This regression uses Rapier. It is not an official FunCADBench result.

## Replicad previews

Start Docker and run `pnpm cad:setup` from the repository root before the first build. Repeat after changing runner code or CAD dependencies. The build uses the pinned Node image, Replicad and OpenCascade from the workspace lockfile. No credentials are needed to compile a local design.

To check the runner without Grok, run `CAD_INTEGRATION=1 pnpm --filter @repo/harness test`. For an initialized experiment, `bun apps/cli/src/main.ts build --workspace "$PWD/experiments/lift" --json` returns the compiled model after you place a valid source pair in its workspace. The CLI does not publish an iteration.

The server builds changed files before publishing them. The runner receives TypeScript, geometry keys and the rotations to measure on stdin in a disposable, unprivileged container with no project mounts, no external network, a read-only root and a temporary work directory. Each build has one CPU, 768 MiB of memory, 48 processes, a 25-second deadline and a 12 MiB output limit. The host checks returned coordinates and triangle indices, converts millimetres to metres, and applies the assembly description. Previews support up to 256 parts and 300,000 combined vertices and triangles. A triangle mesh is the initial collision representation. The saved preview includes joint definitions and a revision ID for playback.

Where the server itself runs in a container without Docker, a child process does the same work, see [isolation without Docker](#isolation-without-docker).

On a write or edit, the server starts a fresh container to load OpenCascade while the agent writes. An unused runner expires after two seconds. Each container receives at most one design.

`packages/cad/runner/booleans.mjs` keeps OpenCascade from calculating every cut, fusion and intersection twice, which Replicad 1.2.2 does. `booleans.test.ts` compares the results with and without it and fails when a new version of Replicad no longer needs it. Within one run the server keeps the solids of the last three texts of `design.ts`. A change of `assembly.json` alone uses them again and takes a few milliseconds.

The server enables live preview, test planning and visual review for persisted chat. The first message of a chat starts one extra read-only sketch session beside planning and CAD, for every provider and in any language. It answers nothing to a greeting, a question or a remark. It has a separate workspace and session ID, a 60-second deadline and an output limit of eight validated parts. It streams one JSON object per line. This worker owns sketch generation and the designer writes CAD directly. When a command line tool has [no place](#what-a-server-needs) for it, the designer draws the sketch itself. CAD takes priority and cancels any remaining sketch work.

The designer and the test planner start together, each in a session and a folder of its own. A designer without host tools still waits for a course that the design has to drive. One with host tools gets the rules for a vehicle at once and the course later. Until the checks are frozen, these wait: `run_simulation` without `part` and `seconds`, `set_environment`, `delegate`, the end of the run and every scoring. The other tools work at once. The frozen checks reach the designer once, as a note from TendonAI with the result of its next tool, or before its run ends.

For a new design Grok can write `preview-1.json`, `preview-2.json` and so on in the disposable workspace. Each file represents one part, for example `{"id":"arm","name":"Arm","shapes":[{"type":"rod","from":[0,0,0],"to":[40,20,0],"radius":4}]}`. Boxes take `center` and `size` triples. Sketch coordinates are absolute millimetres. Use matching part IDs in the final assembly. Each successful tool call can publish changed sketches via `agent.sketch`. Invalid or missing sketches are skipped. The browser labels them as approximate, and only the validated source pair can produce saved CAD or enter Rapier.

When a provider edits files without the host tools, the server publishes the validated CAD revision before stepping Rapier. `agent.motion` carries a sample of world transforms (SI) for that revision at up to 30 Hz of simulated time. Live tests target 4× speed. The scored run of a provider with host tools is shown in about one second whatever its length, because its designer has already played the motion while testing. Rendering skips stale revisions. Playback and scoring use the full recorded frame sequence. Headless runs keep their normal simulation speed.

During editing, the harness samples both files every 200 ms and builds a changed pair after two matching reads. Builds run serially. Only a valid, still-current draft emits `agent.preview`. The client fetches the latest mesh by session and revision, keeping the previous model and camera while edits are incomplete. With `simulateDrafts`, live physics can start before the designer exits. Only an unchanged file pair reuses its simulation during final evaluation.

Every version that builds is also written to `draft.json` in the experiment directory. When a run ends normally, or once one of its iterations was tested, the draft is deleted. When it fails, times out or is stopped, the harness makes the draft the saved design and the terminal event carries `preview: true`. A draft with fewer parts than the saved design does not replace it, because it can be a rewrite that had only begun. It goes to `versions` instead, and the `reason` of the terminal event tells the user to open it in the design history. A server that starts keeps the drafts a stopped one left behind (`$$experiment.recoverDrafts`).

The harness retains the latest successful `preview.json` outside the editable workspace. On `agent.completed` with `preview: true`, the client fetches the saved model through `experiment.preview`. The URL parameter `?experiment=<id>` reopens the saved model on this server.

### Sizes of round parts

`width`, `height` and `depth` come from the exact solid, not from its mesh. A mesh replaces a circle by a polygon whose corners lie on it, so a 60 mm disc measured 59.94 mm and failed `height atLeast 60`. The mesh itself stays as coarse as it was, for the viewport, collisions, masses and distances.

`packages/cad/runner/extent.mjs` starts at the outermost corners of the mesh and follows the exact edges and curved faces of the solid to their highest point, in all six directions of the world. For a turned part it looks along turned directions, so no angle needs another mesh. The result is a real point of the solid, accurate to about 0.00001 mm. The bounding box of OpenCascade is no replacement: for a cut dome in a turned position it can be more than 10 mm too large.

- **Where it is stored.** The compiled part carries `extent`: the box along its own axes and the box in its position, in metres from its origin. `partBox` in `@repo/types` reads it for the checks and for the sizes that the agent sees, so both say the same.
- **What the host accepts.** The box has to contain the mesh and may exceed it by no more than twice the mesh tolerance, which is 0.1 mm or a ten thousandth of the part if that is larger. Any other box is ignored. `assembly.json` cannot contain one.
- **Parts without it.** Designs saved earlier open as before and keep the size of their mesh until they are built again. A verdict saved earlier also stays until the design files change, and any edit scores it again. The same goes for anything that only exists as a mesh, and for a runner image from before this change: run `pnpm cad:setup` again.

A part that is 0.05 mm too small still fails. Do not widen a target or a comparison to make a round part pass.

### Isolation without Docker

A design is code, and on a server with sign-in it can come from people nobody knows. `CAD_RUNTIME=process`, which the Docker image sets, runs each build as a child process with these limits:

- **Node's permission rules.** A build reads the runner, its libraries and its own empty work folder, and writes only in that folder. It cannot start programs or workers. It gets none of the server's settings in its environment.
- **A system user of its own**, when the server runs as root. Four builds can run at once, or two with less than 3 GB of memory, each as another user: `CAD_UID` and the numbers after it. The work folder is closed to the others, and so is `EXPERIMENTS_ROOT`.
- **A kernel filter**, also when the server runs as root. `kernel-filter.ts` lists the system calls it refuses: network and local sockets, other programs, namespaces and shared memory. `setpriv` loads it, which needs util-linux 2.41 or newer. The image uses Debian 13 for that.
- **Time and size.** A build has 35 seconds, 320 MB for its JavaScript objects and 12 MB of output. Up to 24 builds wait for a place, each for a minute at most. The next one is turned away.

A server that runs as root builds nothing when `CAD_UID` is missing or the filter does not load. It never falls back to an unprotected build.

At start, `cad-guard.ts` runs a small probe the way a build runs. It tries to read the settings of the server and to open a socket. Then the server builds a tiny design. When the probe gets through, the design does not build, or a production server does not run as root, only admins can sign in. The log says which of these it was, or that the compiler is isolated.

On Railway, `scripts/check-config.ts` of the server runs before a deployment, as [.railway/railway.ts](../.railway/railway.ts) says. It checks the settings and does the same check of the compiler. When one of them fails, the deployment stops, its log says why and the old server keeps running. The build of the image also tries a few things that depend on the system, such as uploads and one stress test. When one of them fails, there is no new image.

This does not limit the processor time or all of the memory of a build, and the filter is a list of refused calls, not of allowed ones. A server that is not root, such as `pnpm demo` and `pnpm dev:local`, has only Node's rules and takes your own designs only. Simulations and stress tests run beside the compiler as the user of the server. They read numbers and never code from a design.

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
  checks/       # 2.json, 3.json, …: the checks after each change of a target
  unread.json   # messages the planner has not searched for new targets yet
  stress.json   # optional, stress tests of single parts
  preview.json  # after a successful CAD build
  draft.json    # only while a run is active
  workspace/
    design.ts
    assembly.json
  versions/<time>-<revision>.json.gz  # designs saved without a check, and smaller drafts of unfinished runs
  iterations/<iteration-id>/
    iteration.json
    source/
      design.ts
      assembly.json
    assembly.json.gz    # without .gz in older iterations
    simulation.json.gz  # without .gz in older iterations
    evaluation.json
    artifacts/
```

Initialization creates an empty design.ts and the JSON value `null` for the unbuilt assembly. A conversation without edits can leave this draft untouched. Only the trusted host chooses the root and reads frozen criteria. The trusted harness calls `$$experiment.saveIteration` with the design text, parsed assembly and validated outputs. It stages the files outside history, then publishes them by directory rename. Never edit a published snapshot. History reads `iteration.json` (id, experimentId, createdAt) and `evaluation.json`. Store the compiled design in `assembly.json.gz`. It and `simulation.json.gz` are compressed to about a fifth of their size.

A run without measurable checks saves no iteration. Whenever the saved design is replaced, the harness therefore keeps the one before it and the new one in `versions`, unless an iteration holds them. The draft of an unfinished run that did not replace the saved design is kept there too. Each file has the source pair and the model. The newest 30 stay. `$$experiment.getVersions` lists them, and `preview`, `readSource`, the export and `experiment.simulate` accept a version's ID. A version was never tested, so it is not in `getIterations` and agents do not see it as a result.

Servers can share the database, but each keeps its own experiment files. When a design's experiment directory is missing on the server that receives a message, chat recreates an empty experiment under the same ID from the first stored message and asks the agent to rebuild the model from the conversation. The link in the database never changes, and an existing directory is never replaced.

Everybody who can reach a design can rename and delete it: the whole team for its designs, and only the owner for those of a private account. The app calls designs projects. Both are refused with a conflict while the design runs on the server that gets the request. A rename keeps the design's place in the list and stops automatic naming.

`design.remove` erases nothing. It sets `deletedAt` in `app-designs`, which hides the design and its chat, and moves the experiment directory to `.trash/<experiment-id>` beside the others. The disk space stays in use. The team's designs stay there. Designs of a private account are erased for good at the first clean-up after one day, or at once when the member starts a new project. Until then the member can bring one back, but only without another project, because the server checks the number of projects then and not their size. To bring a design back, find its `id` in `app-designs`, sign in to the app as somebody it belongs to and run this in the browser console:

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

Speech stays in the browser (`apps/web/src/features/voice`): SpeechRecognition listens, speechSynthesis reads, and neither needs a key. Chrome, Edge and Safari can listen, Firefox cannot, and Chrome sends the sound to Google to recognize it. In Chrome and Edge the app prefers voices that Google and Microsoft run online, so these get the text it reads. The server never receives sound. While the app speaks it keeps listening, so the user can cut in; words that match its own text are dropped as echo. Phones cannot do both, so there a tap on the orb interrupts. The `Permissions-Policy` header must allow `microphone=(self)`.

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

Set `GROK_MODEL='grok-4.7[fast=true]'` in the server environment to request fast mode. Fast mode uses up more of your Grok plan. Every request thinks at the depth `low`, because the default of the CLI thinks for minutes before its first change. Set `GROK_REASONING_EFFORT` to `medium`, `high` or `xhigh` for more. With a sign-in in the app the depth is always `low`. Claude Code designs at `medium` and answers the short questions of the planner and the observer at `low`.

With the same provider environment, run `AGENT_PROVIDER=grok bun apps/server/src/benchmark-cube.ts` from the repository root for one live, potentially billable cube request. It prints milliseconds from experiment creation to the first occurrence of each server event and deletes the temporary experiment. Compare `agent.preview` (first mesh available) and `agent.completed` (saved). Browser transfer and rendering are excluded.

Set `GROK_BIN` to the absolute path of your installation if different. The CLI manages its own saved login. When `GROK_LOGIN_HOME` is set the server omits any API key from the CLI environment. For API access instead, unset `GROK_LOGIN_HOME` and provide `XAI_API_KEY`. xAI receives prompts, history and any source read by Grok. Requests can incur charges.

Start the web app with `pnpm --filter @repo/web dev` and send a message in Design agent. The first message becomes the design brief for a new experiment and sets its test when the brief matches a supported task. Further messages reuse its source and include up to ten recent messages (12,000 characters). A size or another target in them [replaces the old one](#changing-a-target). Opening a saved project restores its geometry and chat history. The root URL opens the project list. The square button stops the active request.

To test a saved project without the browser, replace `DESIGN_ID` with its ID. Use a fresh `clientMessageId` per prompt and reuse it for retries. Copy the two returned IDs into the subscription.

```sh
curl -H 'Content-Type: application/json' -d '{"designId":"DESIGN_ID","clientMessageId":"test-1","message":"Draft a lever mechanism."}' http://127.0.0.1:3001/trpc/agent.sendMessage
curl -N -G --data-urlencode 'input={"experimentId":"EXPERIMENT_ID","sessionId":"SESSION_ID"}' http://127.0.0.1:3001/trpc/agent.events
```

To stop a run, POST the experiment ID and session ID as JSON to `/trpc/agent.cancel`. Wait for `agent.completed`, `agent.cancelled` or `agent.failed`. One run per experiment per server is allowed. Use one server per root. Each design pass starts a fresh CLI process with the current source, task and iteration history. The server stores user prompts and assistant replies in MongoDB. On your own computer the CLI keeps its conversations in its login home. A server with accounts erases those of a person who connected their own Grok Build when their last run ends, and once more at every clean-up. It leaves the folder in `GROK_LOGIN_HOME` alone.

Grok receives its prompt, a copy of the two source files, an optional review image, a file tool allowlist and a deadline: a run ends after six minutes without a sign of life or 30 minutes in total. A design run also gets [host tools](#runs-with-host-tools) and more time. Only successful runs can publish regular source files back to the workspace. The host supplies history directly. The agent cannot run shell commands. Permission rules keep its file tools in the design folder; the sandbox of the CLI stays off, because it does not start with that many rules. The harness runs the generated design separately in Docker. Keep this unauthenticated server on loopback for trusted local use.

## Runs with host tools

Every provider with `hostTools` gets the tools in `apps/server/src/design-tools.ts`: `apply_edits` changes both files and builds them in one step, and writes nothing that does not build. Only the first version of a new design stays in the files while it does not build, unless a team has started, because there is nothing better to keep and a small correction is much faster than writing everything again. A later attempt of the same run goes on with it, and a team cannot start before it builds. An edit replaces one quoted place, every place with `replace_all`, or the whole file with `replace_file`, which is refused once a team has worked on the design. In `assembly.json` a quote may differ in its white space. Its answer names what changed, and lists all parts only up to eight; `check_design` always lists them all. With `then` the same call also takes a picture, looks for overlaps or runs a simulation of the design it has just built. A check that fails there says so and does not undo the change. `check_design`, `view_design`, `measure_design`, `run_simulation`, `stress_test` and `cad_reference` build, show, measure, simulate, [stress test](#stress-test) and look up the Replicad API.

The lead can build a team (`team.ts`). It decides that itself, unless `team` in `agent.sendMessage` asks for one, which the Team switch in the composer sets. `agent.models` reports in `teams` whether the provider can. `delegate` starts specialists with a role (modeler, mechanism, tester or reviewer) and returns at once, so the lead keeps working beside them. Up to three work at the same time and up to six join one run. With a command line tool each of them is one more program, so all teams together [share the places](#what-a-server-needs) that the memory leaves. `delegate` says how many fit at a time, and refuses more by name. All of them share the workspace and their edits go through one queue. They talk with `send_message` to one member or everyone and with `ask_teammate`, which waits for an answer. Any message ends that wait, so two members that ask each other are never stuck. After a change the others read who changed which parts with their next step. `wait_for_team` gives the lead messages, reports and, once everyone is done, the state of the combined design.

A person can also put the team together, with the button beside the Team switch. `team.save` keeps it in the `app-teams` collection, one for each person and for all their projects, also for people who share the designs of the team. So it is there after signing in again and in every browser. Whoever saves last replaces the whole team, and an empty one means that the lead chooses. A team from before that, which only the browser had as `axial.agent.agents`, moves there with the first `team.get` that finds none. The browser asks for the team again before each message while the switch is on, and does not send the message without an answer. The window where the team is put together also waits for the current one before anything can be changed. The browser sends the team as `agents`: up to six, each with a `name`, a `role`, and optionally a `note`, a `provider` and a `model` of it. `TeamSetupZod` checks the names, and a provider that is not connected or a model that it does not have is refused. The browser leaves these out, so that agent works like the lead, and sends them again once the provider is back. `delegate` then takes only these names and no role. The server adds the role, the note and the model, so the lead cannot change them, and it answers `wait_for_team` with who has not started yet. On a server without room for all of them at once, the lead brings them in one after another. `agent.models` reports in `programs` how many command line tools fit beside the lead, and the window of the team says so. The note goes into the instructions of that agent and into the list the lead gets. What the user asks for in a request comes before it. It never changes the tools: a tester or reviewer still cannot edit. Without `agents` the lead chooses who joins.

The agents of one team can run on different providers. `connections.ts` keeps one connection for each provider of a user, of which one is in use, and finds any of them by its ID. `agent.models` lists in `crew` what agents can run on, and `connection.save` with `team` connects one more without changing the one in use. Every member has its own provider, model and conversation, and only one whose provider is a command line tool takes a [place](#what-a-server-needs), whatever the lead runs on. When another provider than that of the lead fails with an `AgentError`, the member goes on with the provider of the lead: same name, task and mailbox, a new conversation, and a `stage` line that says why. It fails only when that does not work either, when no place is free or when the run was told to come to its end, because the lead then finishes the task itself. `runsOn` in `agent.team` names the provider and the model of each member of a mixed team.

A specialist that is done keeps its conversation: `RunOptions.standby` holds its run open and a message by name wakes it, so a reviewer can send work back. When another command line tool of its team finds no free place, one that is done makes room: its tool leaves, those who judge before those who build, and the next one starts when that tool is gone. No other run can take the place in between. A message by name still brings it back, in a new conversation that starts with its task, its last report and its last messages. Without a place it waits until there is one, before anybody new can start, and shows as waiting. Close to the end of a run, or when nobody of the team has a place to pass on, the lead gets the task instead. The lead's run ends when nobody works any more and it has read every report. Testers and reviewers cannot edit. Specialists cannot delegate, move the user's camera or change the test world. `agent.team` carries the whole team whenever a status, a focus or a current step changes, and is stored with the reply. Notes between members are `agent.progress` events of kind `note` with `actor` and `to`.

A message can join a run that is already going: `agent.addToRun` takes `{ designId, additionId, message }` and answers `{ accepted }`. `additions.ts` keeps the messages of one run. The lead reads them between two steps through `RunOptions.inbox`, and one that waits for its team is woken. It gets each message together with the original request and is told to finish that request afterwards. Before the run ends it is asked once more to compare its work with everything the user asked for. From then on the run accepts no more messages, and the web client sends a refused one as the next turn. `agent.addition` and `agent.addition.read` report the message and where in the reply it was read. Both are stored with the reply. The same `additionId` counts once, so a client may retry. `agent.models` reports in `additions` whether the provider can.

`apps/server/src/demo-provider.ts` is a scripted provider for local development without an API key. It builds one small rover with the real tools and a real team.

A run is stopped after seven minutes of silence or 45 minutes in total. After 30 minutes the lead and its team are asked to finish. A provider with an API key asks again after a dropped connection, an overload or five silent minutes, because the conversation only grows when an answer is complete.

Grok Build and Claude Code lead their conversation themselves, so `cli-run.ts` in `@repo/agent` brings the same contract to them:

- **Host tools** are an MCP server for one run (`host-bridge.ts`), on `127.0.0.1` and behind a random token. Calls run one after another. The bridge emits the tool events, so the reader of the CLI skips these calls.
- **`inbox`** is read after every host tool. The note follows the result behind a mark that only this run knows. The user's message can therefore wait while the model only uses its own file tools.
- **`standby`** is called when an answer ends. What it returns becomes the next message of the same conversation, and nothing closes it.
- **Silence** is watched here, because the CLI shows more signs of life than its events do. `ownProcess` tells the server to leave its own seven-minute timer off. Time in a host tool or in `standby` does not count.
- **Connecting** happens before the model is asked for anything. A tool that has not asked for the host tools a minute after its first event is stopped (`connectMs`), because its model would only guess.
- **Cancelling** returns at once. It aborts the host tool or the wait and stops the process with everything it started, and the run ends when both are gone. A tool that is changing the design finishes first. A message that nobody read by then stays unread.

A command line tool takes part when its definition has a `talker`. It needs a way to add an MCP server for one run, to refuse all others and to take a second message. Without one it gets a single prompt and file tools.

To switch providers, implement `AgentProvider` inside `@repo/agent` and select it in `apps/server/src/agent-provider.ts`. Emit only public messages, `agent.progress` lines and tool status, throw on failure, and stop the process on cancellation. The server owns terminal events and the harness owns file publication.

## Server project storage

The server saves an experiment when created and after each agent run, including failed or cancelled runs. MongoDB GridFS holds compressed snapshots of CAD sources, previews, test inputs, terrain, iteration results, replays and available review images. The server publishes the new version in `experimentHeads` only after upload and rejects stale writes. Keep the heads and both `experimentSnapshots` collections together in backups.

Opening a saved project restores its current version under `EXPERIMENTS_ROOT` on demand. Wait for the run to finish before switching machines. Live streams, unfinished edits, credentials and CLI-only runs stay local. The archive limit is 256 MiB before compression including base64 overhead. Older versions of the team's designs and local restore directories have no automatic cleanup. Of a design in a private account only the newest two versions stay stored.

`clean-up.ts` runs at start and every six hours. On every server it tidies the folders of the command line tools on its own disk: it erases conversations and old copies of the program, and empties the folders of Google and GitHub accounts that nobody used for 14 days. In production, and wherever sign-in with Google or GitHub is set up, it also goes on with [deletions of accounts](#deleting-an-account) that did not finish and erases the designs that members removed more than a day ago. Any other server leaves the accounts in its database alone, because their files may be on the server they belong to. The clean-up never touches the team's designs.

Run `bun apps/server/src/import-projects.ts` from the repository root on each machine with pre-existing projects. It skips experiments already in MongoDB and reports missing local files.
