# Grok Build in TendonAI

TendonAI is built around the **Grok Build CLI**. It launches the tool as a local child process, with your own sign-in. The model service receives request content. You can also connect [another AI provider](PROVIDERS.md); the roles and boundaries below are the same for all of them.

## Start a live session

`pnpm demo` finds an installed CLI by itself and offers it first. When it is missing, too old, broken or signed out, the app says so and shows the command that fixes it. Install the CLI with the [Grok Build guide](https://docs.grok.com/build/cli/headless-scripting). Versions from 2.0.21 on are tested.

TendonAI looks for the CLI in `GROK_BIN`, in its own folder `~/.local/share/grokbuildhackathon`, in your `PATH` and in the usual install folders. It uses the sign-in that the CLI keeps itself and never reads it. Every run gets a clean environment without the MCP servers, rules, skills and hooks of other tools on your computer.

To run the full server with one Grok Build sign-in for its admins, follow the [quickstart](../README.md#quickstart) and set the provider. Other people who sign in with Google or GitHub never use this sign-in: they [connect their own](PROVIDERS.md#host-it-yourself).

```sh
export GROK_LOGIN_HOME="$HOME/.local/share/grokbuildhackathon"
mkdir -p "$GROK_LOGIN_HOME"
export GROK_BIN="$(command -v grok)"
# If grok is outside PATH, set GROK_BIN to its absolute executable path.
HOME="$GROK_LOGIN_HOME" "$GROK_BIN" login --oauth

AGENT_PROVIDER=grok EXPERIMENTS_ROOT="$PWD/experiments" PORT=3001 \
  MONGODB_URI=mongodb://127.0.0.1:27017 MONGODB_DB_NAME=tendon_demo \
  pnpm --filter @repo/server dev
```

Run `pnpm --filter @repo/web dev` in another terminal. Create a project and submit the [rover prompt](DEMO.md#live-design). A request can incur charges. Use synthetic designs and keep credentials outside the checkout.

The server selects local OAuth when `GROK_LOGIN_HOME` is set. For API access, omit it from the server environment and root `.env`, and supply `XAI_API_KEY` privately. Optional `GROK_MODEL` and `GROK_REASONING_EFFORT` are forwarded to the CLI.

## Who makes each decision?

| Role           | Output                                                                       | Boundary                                                                                   |
| -------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Planner        | Proposed measurements or terrain sections                                    | Read-only. The host checks JSON, rejects invalid plans and freezes accepted criteria.      |
| Sketch         | Approximate parts streamed while the design is in progress                   | Disposable preview. It never supplies the scored geometry.                                 |
| Designer       | Replicad source and a mechanical assembly                                    | Read, Write and Edit in a temporary workspace. The host validates and compiles the result. |
| Reviewer       | Output and driver IDs for each compiled revision, plus the covered check IDs | Read-only. The host rejects missing parts, incomplete coverage and changes to targets.     |
| Observer       | Comments on a rendered model or sequence of poses                            | Read-only. Observations can inform edits but cannot change a score.                        |
| Contact repair | A proposed literal replacement for a qualifying rotary interference failure  | Read-only proposal. The host verifies a unique match and tests the edited copy.            |

For generated test plans, the reviewer sees the frozen checks, part metadata and joints in a separate session. The host records the accepted mapping in the simulation replay. Unsupported requirements remain unverified. Vehicle courses with explicit objectives use their existing chassis checks. The scripted session test below changes the measured part ID between revisions while keeping the same width target.

These are roles within the [session coordinator](../apps/server/src/sessions.ts). A request can skip roles. The [provider](../packages/agent/src/grok.ts) uses streaming JSON, a file-tool allowlist and an 18-turn limit. It stops a run after six minutes of silence or 30 minutes in total. It denies Bash and disables web search, subagents and MCP servers.

[Permission rules](../packages/agent/src/grok-access.ts) keep the file tools inside the design folder: everything next to the path that leads there is closed for reading and writing, including the home folder and the sign-in. The sandbox of the CLI stays off, because version 2.0.21 does not start with rules of that size. A hosted server runs the CLI of each person as a separate system user as well. They share one unpacked copy of its large program, which none of them can change. The CLI keeps the conversation of every run. On your own computer they stay with the CLI. A hosted server erases them when the last run of the person ends. The host calls the engineering harness directly. Grok does not need shell access to run a simulation.

## Feedback and stopping

The [harness](../packages/harness/src/harness.ts) can spend up to three attempts on a scored task. Validation repairs can consume attempts without producing a measured iteration. A passing result ends the search. The next attempt starts from the best published source by overall score. Feedback identifies the last failed iteration and the published one, reports measurements and available contact pairs, and flags checks that passed on the prior best design but now fail. Every scored revision must pass all frozen checks together. The designer can also receive recent iterations and a [rendered motion sheet](evidence/review.png). Without a renderer, numerical feedback still works.

Run the provider-independent integration check with `bun test apps/server/src/sessions.test.ts -t 'independent planning freezes'`. The scripted provider first misses the minimum width of 100 mm. Its next design meets that target but exceeds the maximum height of 30 mm. The final edit starts from the better first design and passes both checks. [Recorded live evidence](EXPERIMENTS.md) covers a separate Grok run.
