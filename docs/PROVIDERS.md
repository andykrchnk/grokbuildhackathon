# AI providers

Grok Build runs TendonAI by default. You can also connect a provider of your own. The host does the engineering either way: it freezes the test, compiles the geometry, runs the simulation and scores the result. A provider only decides what to design.

## What you can connect

| Provider      | Access                                              | On your computer | On a hosted server          |
| ------------- | --------------------------------------------------- | ---------------- | --------------------------- |
| Grok Build    | Your sign-in in the [command line tool](GROK.md)    | Yes              | When the operator set it up |
| Grok API      | API key from [xAI](https://console.x.ai)            | Yes              | Yes                         |
| OpenAI        | API key                                             | Yes              | Yes                         |
| Claude        | API key from Anthropic                              | Yes              | Yes                         |
| Google Gemini | API key                                             | Yes              | Yes                         |
| OpenRouter    | API key                                             | Yes              | Yes                         |
| Own server    | Address of an OpenAI-compatible API, such as Ollama | Yes              | No                          |
| Scripted demo | Nothing                                             | `pnpm demo` only | No                          |

Saving a provider checks the key and sends one tiny request to the chosen model, so a wrong key, an empty balance or a model without tool support shows up right there and not in the middle of a design. If a provider fails later, the app names the reason and what to do about it. Your designs and chats stay as they are.

Live design runs were made with Grok Build and with Claude models. The other providers follow their public API documentation and are tested against simulated servers, not yet with real accounts. If something does not work, please open an issue.

## Where your key is kept

- **On your computer** in `connections.json` inside the git-ignored `.local/` folder, readable by your user only.
- **On a hosted server** encrypted with `SESSION_SECRET` and tied to your account, so a copied record is useless for anybody else.
- The browser sends the key once and does not store it. The app shows only its last four characters. Keys never appear in logs, chats or exports.

Requests go directly from the server to the provider you picked. They contain your prompts, the design source, pictures of the model and earlier messages of the chat. The provider charges you for them.

## Host it yourself

`AGENT_PROVIDER` with its key in the server environment sets what everybody uses who has not connected anything. Users can connect their own provider on top and never see the key of the server. Leave `AGENT_PROVIDER` out and everybody has to bring their own. [.env.example](../.env.example) lists all settings.

The Docker image includes the Grok Build CLI, so that people can sign in with their own Grok account. Each of them gets a private folder and a separate system user, which needs a container that runs as root. Without that, the choice is shown as unavailable and the log says why. Build with `INSTALL_GROK=0` to leave the CLI out. `GROK_VERSION` names the public version it installs.

`pnpm demo` is not a way to host the app. It has no sign-in and answers only to the computer it runs on.
