# AI providers

Grok Build runs TendonAI by default. You can also connect a provider of your own. The host does the engineering either way: it freezes the test, compiles the geometry, runs the simulation and scores the result. A provider only decides what to design.

## What you can connect

| Provider                   | Access                                                  | On your computer | On a hosted server                                          |
| -------------------------- | ------------------------------------------------------- | ---------------- | ----------------------------------------------------------- |
| Grok Build                 | Your sign-in in the [command line tool](GROK.md)        | Yes              | When the operator set it up                                 |
| Claude Code                | Your sign-in in the command line tool, 2.1.259 or newer | Yes              | [For the operator only](#your-own-tools-on-your-own-server) |
| Codex (experimental)       | Your sign-in in the command line tool, 0.150.0 or newer | Yes              | For the operator only                                       |
| Antigravity (experimental) | Your sign-in in the command line tool, 1.5.29 or newer  | Yes              | For the operator only                                       |
| Grok API                   | API key from [xAI](https://console.x.ai)                | Yes              | Yes                                                         |
| OpenAI                     | API key                                                 | Yes              | Yes                                                         |
| Claude                     | API key from Anthropic                                  | Yes              | Yes                                                         |
| Google Gemini              | API key                                                 | Yes              | Yes                                                         |
| OpenRouter                 | API key                                                 | Yes              | Yes                                                         |
| Own server                 | Address of an OpenAI-compatible API, such as Ollama     | Yes              | No                                                          |
| Scripted demo              | Nothing                                                 | `pnpm demo` only | No                                                          |

Saving a provider checks the key and sends one tiny request to the chosen model, so a wrong key, an empty balance or a model without tool support shows up right there and not in the middle of a design. If a provider fails later, the app names the reason and what to do about it. Your designs and chats stay as they are.

Live design runs were made with Grok Build and with Claude models. Claude Code was tried with its real program on small edits. The other providers follow their public documentation and are tested against simulated servers and programs, not yet with real accounts. That is why Codex and Antigravity are marked as experimental. If something does not work, please open an issue.

## Command line tools

TendonAI starts the tool that is installed on the computer, unchanged, and gives it one design folder to work in. You sign in with the command of the tool itself. TendonAI only asks the tool whether it is signed in. It never starts that sign-in for Claude Code, Codex or Antigravity, and it never reads, copies or passes on what the tool stores.

- **Claude Code** gets its file tools, confined to the design folder, and the design tools of TendonAI. Your settings, hooks, MCP servers and skills are not loaded.
- **Codex** also runs commands, in its own sandbox: without network, and without your home folder. It can read system folders. Your `~/.codex/AGENTS.md` is still loaded.
- **Antigravity** may write in the design folder only. Your own hooks and MCP servers still start with it, although the agent cannot use them, and it keeps the conversation in `~/.gemini/antigravity-cli`.

### Teams and messages during a run

An agent can bring in a team, and you can write to it while it works. This needs a provider that uses the design tools of TendonAI:

| Provider                                        | Teams and messages during a run |
| ----------------------------------------------- | ------------------------------- |
| Grok Build and Claude Code, with your sign-in   | Yes                             |
| Every provider with an API key, and own servers | Yes                             |
| Scripted demo                                   | Yes                             |
| Codex and Antigravity                           | Not yet                         |

Grok Build and Claude Code reach these tools through a [small server](../packages/agent/src/host-bridge.ts) that exists for one run, listens on your computer only and needs the token of that run. Neither can use your own MCP servers in a design. [More about Grok Build](GROK.md#design-tools-teams-and-messages).

Codex and Antigravity work with files only, and the Team switch stays hidden. Antigravity can only refuse MCP servers all together, and it starts your own ones too. Codex was not available to try it. Both build a design in one go, and TendonAI tests it afterwards.

Each member of a team is a run of its own, so a team uses more of your plan than a single agent. With Grok Build and Claude Code it is also a program of its own, so a server with little memory [starts fewer of them](engineering.md#what-a-server-needs).

### What to expect

Codex and Antigravity report nothing while the model writes a long file, so a design can stand still for minutes. When you work on TendonAI itself with `pnpm dev:local`, stop a running design before you change server code: the restart does not end the tool.

The tool can know the name and e-mail address of your account. TendonAI tells it to keep them to itself and hides e-mail addresses it writes anyway, so that they do not end up in a project you share.

Every run counts against the plan or key you signed the tool in with, and its terms apply. For an app that other people use, connect an API key instead.

## Where your key is kept

- **On your computer** in `connections.json` inside the git-ignored `.local/` folder, readable by your user only.
- **On a hosted server** encrypted with `SESSION_SECRET` and tied to your account, so a copied record is useless for anybody else. It is deleted when you remove the connection or delete your account.
- **A sign-in to Grok Build on a hosted server** is different. The command line tool keeps it in a private folder on the server, and it is not encrypted. It is deleted when you remove the connection or delete your account, but not when you only switch to another provider. The tool also notes your conversations there. They are deleted when your run ends.
- The browser sends the key once and does not store it. The app shows only its last four characters. Keys never appear in logs, chats or exports.

Requests go directly from the server to the provider you picked. They contain your prompts, the design source, pictures of the model and earlier messages of the chat. The provider charges you for them.

## Host it yourself

`AGENT_PROVIDER` with its key in the server environment is for the admins of the server: the accounts in `ALLOWED_USERS` and the GitHub accounts in `ADMIN_GITHUB_IDS`. It is what they use until they connect a provider of their own, and they never see its key. Everybody else who [signs in with Google or GitHub](SIGN_IN.md) brings their own provider. Nothing they do runs on yours, and the app does not mention it to them. Leave `AGENT_PROVIDER` out and the admins bring their own too. [.env.example](../.env.example) lists all settings.

The Docker image includes the Grok Build CLI, so that people can sign in with their own Grok account. Each of them gets a private folder and a separate system user, which needs a container that runs as root. Without that, the choice is shown as unavailable and the log says why. Build with `INSTALL_GROK=0` to leave the CLI out. `GROK_VERSION` names the public version it installs.

Everybody runs the same program from the image, and such a folder takes only a few megabytes. The log says so at start. [What a server needs](engineering.md#what-a-server-needs) explains the other cases.

People who are not admins have limits. They can sign in to Grok Build while fewer than 40 folders of Google and GitHub accounts are in use, the [volume has room](engineering.md#limits-for-members) and fewer than five sign-ins to it are open. They can check a connection five times a minute. A folder of a Google or GitHub account that nobody used for 14 days is emptied, and its owner signs in to Grok Build again. The numbers are in [limits.ts](../apps/server/src/limits.ts).

### Your own tools on your own server

If you host TendonAI for yourself, your account can use Claude Code, Codex or Antigravity there too. This is off until you turn it on:

1. Install the tool on the server and sign it in there with its own command, in a terminal, as a normal user and not as root. A server has no browser, so sign Codex in with `codex login --device-auth`.
2. Set `OWNER_TOOLS` to the tools, for example `claude-code,codex`.
3. Set `OWNER_TOOLS_USER` to your username, unless you are the only user in `ALLOWED_USERS`. An account of Google or GitHub cannot have these tools, not even as an admin.
4. Set `OWNER_TOOLS_HOME` to the home folder of the user from step 1.

In production the server has to run as root, as it does in the Docker image, because it starts the tools as the user from step 1, away from its own settings. In that image, take a user with another number than 1000 to 1003, because those run the CAD compiler, and keep the home folder on a volume. Switching users this way was only tested with simulated programs so far.

Nobody else gets to use your sign-in. Other accounts do not see these tools, and the server refuses them, also in projects they share with you. When a setting is missing or unclear the tools stay off, and the log says why.

`pnpm demo` is not a way to host the app. It has no sign-in and answers only to the computer it runs on.
