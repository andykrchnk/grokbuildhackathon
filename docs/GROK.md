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

| Role           | Output                                                                         | Boundary                                                                                   |
| -------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| Planner        | Proposed measurements or terrain sections, later the targets a message changes | Read-only. The host checks JSON, rejects invalid plans and freezes accepted criteria.      |
| Sketch         | Approximate parts streamed while the design is in progress                     | Disposable preview. It never supplies the scored geometry.                                 |
| Designer       | Replicad source and a mechanical assembly                                      | Read, Write and Edit in a temporary workspace. The host validates and compiles the result. |
| Specialist     | One part of the design, a test or a review for the designer                    | Reads files. Every change goes through the host, which writes nothing that does not build. |
| Reviewer       | Output and driver IDs for each compiled revision, plus the covered check IDs   | Read-only. The host rejects missing parts, incomplete coverage and changes to targets.     |
| Observer       | Comments on a rendered model or sequence of poses                              | Read-only. Observations can inform edits but cannot change a score.                        |
| Contact repair | A proposed literal replacement for a qualifying rotary interference failure    | Read-only proposal. The host verifies a unique match and tests the edited copy.            |

With your sign-in, every design works in the way of the designer below, with or without a team. That designer sees, measures and simulates its own work, so two steps do not run: the reviewer in a separate session and the closing look at the motion. The [quick sketch](engineering.md#replicad-previews) runs for every provider. The same holds for every provider with an API key. Grok Build runs them only with `XAI_API_KEY` on the server, which [has no design tools](#design-tools-teams-and-messages). In every case the host scores the design against the frozen checks.

Where the reviewer runs, it sees the frozen checks, part metadata and joints in a separate session. The host records the accepted mapping in the simulation replay. Unsupported requirements remain unverified. When the user has [changed a target](engineering.md#changing-a-target), the reviewer also gets those words, because they replace what the first request says. Vehicle courses with explicit objectives use their existing chassis checks. The scripted session test below changes the measured part ID between revisions while keeping the same width target.

These are roles within the [session coordinator](../apps/server/src/sessions.ts). A request can skip roles. The [provider](../packages/agent/src/grok.ts) starts the CLI in one of two ways:

- **One prompt, one answer** for the planner, the observer and the contact repair, and for all roles with `XAI_API_KEY`. The CLI gets streaming JSON, a file-tool allowlist and an 18-turn limit. No MCP server is available. A run ends after six minutes of silence or 30 minutes in total.
- **A conversation** for the designer and its specialists, in the agent mode of the CLI (`grok agent stdio`), with your sign-in. There is no way back to single prompts when it does not work: the run ends and says why. It has up to 90 rounds of tool calls and 60 minutes, and the server ends it after 45. Six minutes of silence end it too, but waiting for a tool of the host or for the team does not count. This mode ignores `--reasoning-effort`, so the host sets the depth of thinking with `session/set_config_option` before the first message. When the CLI refuses, the run goes on with the default of the CLI, which is slower. The first message also carries `design.ts` and `assembly.json`, up to 40,000 characters together, so no answer is spent on reading them.

Both deny Bash and disable web search and subagents. The agent mode ignores the list of allowed tools in the arguments. On Linux, a profile in the session leaves only the file tools and the two that reach the design tools, and the build of the image checks that list with the real CLI. On a Mac nothing takes the others away: the model sees a terminal and more than ten other tools. The permission rules refuse the terminal and every file outside the design.

In a conversation the CLI tells its model only the names of the design tools, and looking up their inputs took one answer or more before the first change. So the rules of the session hold the descriptions and inputs of all of them. What the model says before a long call is shown after a pause of 1.2 seconds, and not only when the call is written.

## Design tools, teams and messages

In a conversation Grok builds, checks, renders, measures and simulates its own draft. It can start a team, and it reads what you write while it works. Your sign-in in the CLI is enough for all of it.

These tools stay in the host. The [bridge](../packages/agent/src/host-bridge.ts) offers them to the CLI as an MCP server named `tendon`, one for each run:

- It listens on `127.0.0.1` on a free port and answers only requests with the random token of the run. The CLI gets both through its standard input, so they are in no argument and in no file that TendonAI writes.
- It offers only what the run may use. A specialist gets no tool to start others, for example.
- The CLI asks for the tools before it asks the model for anything. When it has not done so after a minute, the run ends and says so.
- It is gone when the run ends. A test or a wait that still goes on is stopped, and a change that is being built is finished first.

Your Grok account can bring MCP servers of its own, such as one for your mail. They stay visible to the model, but [deny rules](../packages/agent/src/grok-access.ts) refuse calls to servers with another name. When Grok asks for something that no rule covers, such as a server with an unusual sign in its name, the answer is no. On a Mac the CLI has one tool without a rule: it reads resources, which some MCP servers offer beside their tools. When the model uses it, TendonAI stops the run and says so.

Messages from you and from the team arrive with the result of the next design tool. They carry a mark that is new in every run, so a text in a file cannot pose as one of them. Pictures are saved in the design folder until the run ends, because the CLI shows the model a picture only when it reads one from a file.

The agent mode of the CLI does not accept `XAI_API_KEY`. A server that uses it instead of a sign-in has no teams and no messages during a run. Connect the Grok API in the app for that. It works without the CLI.

## File access

[Permission rules](../packages/agent/src/grok-access.ts) keep the file tools inside the design folder: everything next to the path that leads there is closed for reading and writing, including the home folder and the sign-in. The CLI compares these rules without letter cases, also on Linux, so none of them may match the path of the design in another spelling. The sandbox of the CLI stays off, because version 2.0.21 does not start with rules of that size. A hosted server runs the CLI of each person as a separate system user as well. They share one program, which none of them can change. The CLI keeps the conversation of every run. On your own computer they stay with the CLI. A hosted server erases them when the last run of the person ends. The host calls the engineering harness directly. Grok does not need shell access to run a simulation.

## Feedback and stopping

The [harness](../packages/harness/src/harness.ts) can spend up to three attempts on a scored task. Validation repairs can consume attempts without producing a measured iteration. A passing result ends the search. The next attempt starts from the best published source by overall score. Only versions judged by the same targets are compared, so the first one after a [changed target](engineering.md#changing-a-target) is published in any case. Feedback identifies the last failed iteration and the published one, reports measurements and available contact pairs, and flags checks that passed on the prior best design but now fail. Every scored revision must pass all frozen checks together. The designer can also receive recent iterations and a [rendered motion sheet](evidence/review.png). Without a renderer, numerical feedback still works.

Run the provider-independent integration check with `bun test apps/server/src/sessions.test.ts -t 'independent planning freezes'`. The scripted provider first misses the minimum width of 100 mm. Its next design meets that target but exceeds the maximum height of 30 mm. The final edit starts from the better first design and passes both checks. [Recorded live evidence](EXPERIMENTS.md) covers a separate Grok run.
