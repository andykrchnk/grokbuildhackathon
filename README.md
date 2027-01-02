# TendonAI

**Build hardware like software, powered by [Grok Build](docs/GROK.md).** Describe a mechanism and the test it has to pass. Grok writes the CAD and the assembly, TendonAI runs the mechanism in a physics simulation, and Grok revises the design using what was measured.

![Rover designed by Grok climbing the ramp and crossing the green 5 m line, next to its three passed checks](docs/showcase/rover.webp)

> **This is a demo from a hackathon, not a finished product.** On the hosted demo everybody gets one project of up to 25 MB. [On your own computer](#try-it) there is no such limit.

**New: bring your own AI provider.** Grok Build runs the show, and you can now also connect your own key for Grok, OpenAI, Anthropic, Google Gemini or OpenRouter, your own Claude Code, Codex or Antigravity, or a model on your own computer. [Try it without an account](#try-it).

## A design has to pass its test

> Design a four-wheel electric rover that travels 5 metres within 10 seconds, climbs a 15-degree ramp and reaches the elevated platform without tipping over.

Grok Build designed the rover above from this prompt, and it passed on its first scored iteration. The original run measured **8.534 m in 10 simulated seconds**. Rebuilt from the same files with today's engine, as shown here, it travels 8.602 m. [Rebuild the exact design](docs/DEMO.md) without an AI account, or [inspect the original measurements](docs/evidence/evaluation.json).

When a design falls short, the measurements go into the next attempt:

![Reference rover on the ramp with its second attempt compared to the first: 9.716 m instead of 1.795 m](docs/showcase/attempts.webp)

This comparison is scripted so that anyone can repeat it: the first attempt stops at 1.795 m, the second one turns its wheels faster and passes. The [experiment log](docs/EXPERIMENTS.md) keeps live model decisions and scripted runs apart.

## Take a look around

### Agents work as a team

![Four agents build a rover: they ask each other questions, and tags on the model show who works on what](docs/showcase/team.webp)

The lead splits the work, specialists build and review at the same time, and tags on the model show who works on what. They ask each other questions, and a reviewer can send work back. _Recorded in the local demo at about four times the speed. The demo plays a script without an AI model, but the CAD, the simulation and the stress test in it are real._

### Everything moves in the simulation

![The desk crane turns around its tower while its hook swings out](docs/showcase/crane.webp)

Motors, joints, gravity and contacts come from [Rapier](packages/physics/src/index.ts). The crane turns on its own motor and the hook swings along. A team of agents designed it, here with a Claude model as an example of an own provider. The prompt was in Slovak, so its parts have Slovak names.

### See where a part gives way

![Lattice boom of a desk crane in the stress test. The load grows to five times the everyday load, the boom bends and its colors turn from blue to red](docs/showcase/stress-test.webp)

The load on the boom of the crane (_Výložník_) grows to five times the everyday load. The bending is exaggerated: the tip really moves about 0.13 mm.

| Overloaded                                                                                                   | On a phone                                                                                     |
| ------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| ![Sensor mast bent under too much load, red at its foot, overloaded 1.15 times](docs/showcase/overload.webp) | <img src="docs/showcase/phone.webp" width="220" alt="The stress test of the crane on a phone"> |

The [stress test](docs/engineering.md#stress-test) proposes how the part is held and loaded, then shows the stress, the bending and the load at which the part gives way. It is an estimate and says what it is unsure about.

### Pick the look and take the model with you

| Materials, light theme                                                                              | Who talked to whom                                                                           |
| --------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| ![Desk crane in the light theme with the material editor of its boom](docs/showcase/materials.webp) | ![Map of the four agents with the number of notes between them](docs/showcase/team-map.webp) |

Export the design as STL for 3D printing or as STEP for other CAD programs. Dictate a prompt or talk to the agents.

## Try it

You need [Node 24](https://nodejs.org), [Bun](https://bun.sh) 1.2.20 or newer and pnpm 9.0.2. There is no account to create, and neither Docker nor a database to set up.

```sh
git clone https://github.com/andykrchnk/grokbuildhackathon.git
cd grokbuildhackathon
pnpm install --frozen-lockfile
pnpm demo
```

The terminal prints the address when everything is ready. The app then asks what the design agent should run on:

| Choice                                                    | What you need                                                                                    |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| **Grok Build** (recommended)                              | The [command line tool](https://docs.grok.com/build/cli/headless-scripting) and your own sign-in |
| **Claude Code**, or experimental: Codex and Antigravity   | The command line tool, signed in to your own account                                             |
| **Grok, OpenAI, Claude, Google Gemini or OpenRouter**     | Your own API key                                                                                 |
| **A model on your computer**, such as Ollama or LM Studio | The address of its server. The model has to support tools                                        |
| **Scripted demo**                                         | Nothing. It plays a prepared design without an AI model                                          |

![The choice of the AI provider. Grok Build is recommended and ready, Claude Code and Antigravity are ready and Codex is not installed](docs/showcase/providers.webp)

Your key stays on your computer, in a file that only your user can read, and goes to nobody but the provider you picked. You can switch or remove the provider in the app at any time. [More about providers](docs/PROVIDERS.md), including your own server.

Designs run as code on your computer in this mode, without the Docker sandbox. Use it for your own designs only.

## Host it for others

People sign in with Google or GitHub, get one private project each and bring their own AI: Grok Build with their own account first of all, or their own API key. The server needs no key of its own.

1. Deploy the [Dockerfile](Dockerfile) with a MongoDB and a volume at `/data`. The container has to run as root, because it gives the CAD compiler and the Grok Build of each person a system user of their own. Give it [at least 2 GB of memory](docs/engineering.md#what-a-server-needs).
2. [Register TendonAI at Google, GitHub or both](docs/SIGN_IN.md). That page has every step.
3. Set `PUBLIC_URL`, `SESSION_SECRET`, `MONGODB_URI`, `MONGODB_DB_NAME` and the two values of each service. [.env.example](.env.example) explains all settings.

GitHub accounts in `ADMIN_GITHUB_IDS` and usernames in `ALLOWED_USERS` share the projects of the team. Everybody else has [limits](docs/engineering.md#limits-for-members), such as one project of up to 25 MB, so that nobody can fill the server.

## What happens after a prompt?

1. **Define the test.** The harness extracts vehicle targets or asks a read-only planner to select supported measurements. It stores the validated criteria outside the editable design. [Planning](packages/harness/src/requirements.ts) · [Terrain](apps/server/src/terrain.ts)
2. **Build the mechanism.** Grok writes Replicad geometry in `design.ts` and specifies bodies, materials, joints and motors in `assembly.json`. A Docker worker builds the geometry. [Agent](packages/agent/src/grok.ts) · [CAD](packages/cad/src/runtime.ts)
3. **Run the test.** Rapier simulates forces, collisions and constrained motion headlessly. The evaluator scores recorded frames. A good-looking preview alone cannot pass. [Physics](packages/physics/src/index.ts) · [Scoring](packages/evaluation/src/index.ts)
4. **Revise and replay.** For scored tasks, the harness can use up to three attempts. A failed test provides measurements and, when available, images for the next edit. Engineers can replay saved iterations in the browser. [Iteration loop](packages/harness/src/harness.ts) · [Review images](packages/cad/src/render.ts)

## Quickstart

Use Node 24, pnpm 9.0.2, Bun 1.2.20 or newer and a running Docker engine. The [image](Dockerfile) uses Bun 1.3.14. Version 1.2.20 or newer is enough on your own computer, but a server that others can reach needs [1.3.11 or newer](docs/engineering.md#what-a-server-needs). Run from the repository root.

```sh
pnpm install --frozen-lockfile
pnpm cad:setup
export EXPERIMENTS_ROOT="$PWD/experiments"
bun apps/server/src/seed-vehicle.ts --ramp
```

This runs two physics tests with scripted motor settings, prints the scores and gives you a replay path. It needs neither a database nor an AI account. For the actual Grok-generated source and a fresh live prompt, follow [the demo](docs/DEMO.md).

### View the replay

In the same terminal, start local MongoDB and the API. Use a separate database for development. Without settings for [sign-in](docs/engineering.md#sign-in) the server lets everybody in, so it listens only on this computer.

```sh
docker compose up -d --wait mongo
MONGODB_URI=mongodb://127.0.0.1:27017 MONGODB_DB_NAME=tendon_demo \
  AGENT_PROVIDER=disabled PORT=3001 pnpm --filter @repo/server dev
```

In another terminal, run `pnpm --filter @repo/web dev`. Append the printed `/?experiment=…` path to the web URL. Select an iteration and press Play. [Check API health](http://127.0.0.1:3001/health). To generate designs, [enable Grok Build](docs/GROK.md) and create a project.

## Local development

```bash
pnpm dev:local
```

Open <http://localhost:5175> and choose **Continue as local developer**. This starts the API (3005) and the web app (5175), or the next free ports, and prints the address. Use `localhost`, not `127.0.0.1`, or passkeys will not work.

- It cannot reach a MongoDB: it does not read `.env` and loads no database driver. Projects, chats, experiment files and the local account live in the git-ignored `.local/` folder and survive a restart. Delete the folder to start over.
- Without credentials a scripted demo agent answers. For real answers, put `ANTHROPIC_API_KEY` into `.env.local` yourself.
- The CAD compiler runs as a child process without Docker, so it is not isolated. Use this mode only for your own designs.
- The one-click sign-in exists only here. `src/main.ts`, which production runs, does not contain it.

`LOCAL_API_PORT` and `LOCAL_WEB_PORT` change the first ports to try.

## Database

The server requires MongoDB and refuses to start, naming the missing variables, without `MONGODB_URI` and `MONGODB_DB_NAME`. Develop with the local MongoDB, which `docker compose up -d --wait mongo` starts and [.env.example](.env.example) points to, or with a development database of your own. Never use the database of a server with accounts: it holds private projects, which a checkout from before accounts shows to the whole team, and your server could erase their records while the files stay behind on the other server.

Bun reads `.env` from its working directory, so point it at the root file explicitly.

```bash
cd apps/server && bun --env-file=../../.env --watch src/main.ts
```

Tests never use the database in `MONGODB_URI`. Database tests run only with `MONGODB_TEST_URI` set to an isolated standalone MongoDB, each in a throwaway database that is dropped afterwards. They are skipped without it and refused when it matches `MONGODB_URI` or a Railway host.

```bash
pnpm --filter @repo/server test
MONGODB_TEST_URI='mongodb://127.0.0.1:27017' pnpm --filter @repo/server test
```

## Scope

The current prototype tests rigid-body motion, contact and selected dimensions. A [stress test](docs/engineering.md#stress-test) estimates how much a single part can take under a steady load. Neither can certify strength, fatigue, manufacturing tolerances or safety. Unsupported checks remain unverified. Saved artifacts include source files, meshes, simulation frames and evaluations. A design can be [exported as STEP or STL](packages/cad/src/index.ts).

| Read next                                    | What to look for                                   |
| -------------------------------------------- | -------------------------------------------------- |
| [Demo](docs/DEMO.md)                         | Rerun a recorded design or start a live experiment |
| [Experiments](docs/EXPERIMENTS.md)           | Measured results, failures, and repeatable checks  |
| [Grok Build](docs/GROK.md)                   | Agent roles, tools, permissions and login          |
| [AI providers](docs/PROVIDERS.md)            | Own keys, local models and hosting it yourself     |
| [Sign-in](docs/SIGN_IN.md)                   | Turning on Google and GitHub on your own server    |
| [Architecture](ARCHITECTURE.md)              | Execution boundaries and data flow                 |
| [Engineering contracts](docs/engineering.md) | File formats, units and API details                |
| [Contributor instructions](AGENTS.md)        | Package ownership and extension rules              |

## Development

`pnpm setup:dev` installs dependencies and hooks, creates a missing `.env` and runs `pnpm run doctor`. That file points to the local MongoDB, so start it before the server or supply the environment overrides above. Use `pnpm verify` for the workspace checks. MongoDB integration tests require a separate `MONGODB_TEST_URI` on an isolated test host.

<details>
<summary>Contributor tools, parallel work and troubleshooting</summary>

## Personal setup

Install only the missing tools you need. On macOS with Homebrew:

```bash
brew install gh worktrunk agent-browser railway
wt config shell install
agent-browser install
gh auth login
railway login
```

Restart the shell after [Worktrunk](https://worktrunk.dev/) setup. Use [GitHub CLI](https://cli.github.com/) for PRs, [agent-browser](https://agent-browser.dev/installation) for UI and [Railway](https://docs.railway.com/cli) for deployments. Keep credentials in personal login stores.

| Client                                                           | Project instructions and skills                                       | Personal setup                      |
| ---------------------------------------------------------------- | --------------------------------------------------------------------- | ----------------------------------- |
| [Codex desktop/CLI](https://developers.openai.com/codex/skills/) | AGENTS.md and .agents/skills                                          | Register MCP in settings or CLI     |
| [Claude Code](https://code.claude.com/docs/en/memory)            | CLAUDE.md imports AGENTS.md, .claude/skills links to shared skills    | Approve project trust and MCP       |
| [Grok Build](https://docs.grok.com/build/agents-window/skills)   | AGENTS.md, .agents/skills in Agents Window, .grok/skills link for CLI | Configure MCP in the client you use |

If a client skips links or hides a skill, tell it to read [the catalog](.agents/skills/CATALOG.md) and the desired SKILL.md directly.

### MCP

Add only missing entries for your client. For [Linear](https://linear.app/docs/mcp) and [Context7](https://context7.com/docs/resources/all-clients), use personal OAuth.

```bash
# Codex
codex mcp add linear --url https://mcp.linear.app/mcp
codex mcp add context7 --url https://mcp.context7.com/mcp/oauth
codex mcp add railway -- railway mcp

# Claude Code
claude mcp add --scope user --transport http linear https://mcp.linear.app/mcp
claude mcp add --scope user --transport http context7 https://mcp.context7.com/mcp/oauth
claude mcp add --scope user railway -- railway mcp

# Grok CLI
grok mcp add --transport http linear https://mcp.linear.app/mcp
grok mcp add --transport http context7 https://mcp.context7.com/mcp/oauth
grok mcp add railway -- railway mcp
```

Restart your client and complete its sign-in prompts. In GUI settings use the same HTTP URLs and `railway mcp` as a local stdio command. Confirm you can read an issue in `spacexaivienna-hack`, look up a library and list accessible Railway projects. If Linear opens the wrong workspace, reconnect under a separate name. Doctor reports configuration hints only.

## Parallel work

Check `git worktree list` and open PRs. Resume existing work in place. Set `ISSUE_ID` to the Linear identifier and `SLUG` to a short kebab-case description. For new work with [Worktrunk](https://worktrunk.dev/switch/) run

```bash
issue_key=$(printf '%s' "${ISSUE_ID:?Set ISSUE_ID}" | tr '[:upper:]' '[:lower:]')
branch="feature/$issue_key-${SLUG:?Set SLUG}"
git fetch origin &&
base=$(gh repo view --json defaultBranchRef --jq '.defaultBranchRef.name') &&
test -n "$base" &&
git rev-parse --verify "origin/$base^{commit}" &&
wt switch --create "$branch" --base "origin/$base"
```

If the base check fails, stop. Without Worktrunk replace the last line with `git worktree add -b "$branch" "../$issue_key" "origin/$base"`. Track an existing remote task branch with `git worktree add --track -b "$branch" "../$issue_key" "origin/$branch"`. Enter the new directory, confirm `git branch --show-current`, run `pnpm setup:dev` and supply only required local values. Run every task command there.

Reserve ten ports per issue. Use the numeric suffix of `ISSUE_ID` to set the web port with `PORT=$((10000 + (${ISSUE_ID##*-} % 1000) * 10))`. Use the next port for the API. Check each with `lsof -nP -iTCP:"$PORT" -sTCP:LISTEN`. On collision add 10000 and recheck below 60000. Pass ports explicitly to each app's dev script and confirm the bound URLs. Point the UI at this worktree's API. Use a [worktree browser session](.agents/skills/browser-verification/SKILL.md).

Before handoff, fetch again and check for changes to shared contracts. Coordinate conflicts with the owner. After merge, check for unpushed or local changes and get approval before removing a worktree. Never force cleanup.

## Checks

- `pnpm dev` starts workspace dev scripts. For isolation run `pnpm --filter @repo/web dev` for a workspace named @repo/web with its own port options.
- `pnpm verify` checks formatting, runs lint, check-types and build through Turbo (`pnpm verify:static`) and then the tests. Empty workspaces execute zero tasks. Each package must declare its own scripts.
- [Verify](.github/workflows/ci.yml) runs the same on GitHub in several jobs, because the heavy suites slow each other down on one small runner. To repeat one of them, run for example `pnpm exec turbo run test --filter=@repo/cad`. The test files of a package run side by side, except with Bun, so split a file that takes much longer than the others.
- `pnpm lint`, `pnpm check-types` and `pnpm build` run individually. `pnpm format` rewrites files across the repository.
- Production settings live in [.railway/railway.ts](.railway/railway.ts). `railway up` ships code and does not read that file. After changing it, review `railway config plan` and run `railway config apply` once approved. Never apply a plan that removes the volume.
- If hooks or binaries are missing, rerun setup. If login fails, check `gh auth status` or `railway whoami`. For failed deployments follow [Railway diagnostics](.agents/skills/deployment/SKILL.md) with the [CLI or MCP](https://docs.railway.com/ai/mcp-server).

</details>
