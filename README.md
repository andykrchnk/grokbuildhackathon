# SpaceXAI hackathon

Use Git, Node 24, Bun 1.2.20 or newer, pnpm 9.0.2 and one coding agent. From the checkout root run

```bash
pnpm setup:dev
pnpm verify
```

Setup installs dependencies and hooks, creates `.env` if missing and runs `pnpm run doctor`. Plain `pnpm doctor` runs pnpm’s built-in check. The server needs `MONGODB_URI` and `MONGODB_DB_NAME` in `.env`; see [Database](#database).

Once the owner publishes the default branch, ask your agent to implement an issue, for example **Implement SPA-14**. This includes push, draft PR and Linear updates. See [permissions](AGENTS.md).

## Local development

```bash
pnpm dev:local
```

Open <http://localhost:5175> and choose **Continue as local developer**. This starts the API (3005) and the web app (5175), or the next free ports, and prints the address. Use `localhost`, not `127.0.0.1`, or passkeys will not work.

- It cannot reach the shared database: it does not read `.env` and loads no database driver. Projects, chats, experiment files and the local account live in the git-ignored `.local/` folder and survive a restart. Delete the folder to start over.
- Without credentials a scripted demo agent answers. For real answers, put `ANTHROPIC_API_KEY` into `.env.local` yourself.
- The CAD compiler runs as a child process without Docker, so it is not isolated. Use this mode only for your own designs.
- The one-click sign-in exists only here. `src/main.ts`, which production runs, does not contain it.

`LOCAL_API_PORT` and `LOCAL_WEB_PORT` change the first ports to try.

## Database

The server requires MongoDB and refuses to start, naming the missing variables, without `MONGODB_URI` and `MONGODB_DB_NAME`. Copy the real `MONGODB_URI` yourself from Railway (project spacexai-hackathon → MongoDB service → Variables), using the scoped development login, never the admin URI. Set `MONGODB_DB_NAME=spacexai`. The public TCP proxy is unencrypted, so store only synthetic data and use throwaway passwords.

Bun reads `.env` from its working directory, so point it at the root file explicitly.

```bash
cd apps/server && bun --env-file=../../.env --watch src/main.ts
```

Tests never use that database. Database tests run only with `MONGODB_TEST_URI` set to an isolated standalone MongoDB, each in a throwaway database that is dropped afterwards. They are skipped without it and refused when it matches `MONGODB_URI` or a Railway host.

```bash
pnpm --filter @repo/server test
MONGODB_TEST_URI='mongodb://127.0.0.1:27017' pnpm --filter @repo/server test
```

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
- `pnpm verify` checks formatting and runs lint, check-types, test and build through Turbo. Empty workspaces execute zero tasks. Each package must declare its own scripts.
- `pnpm lint`, `pnpm check-types` and `pnpm build` run individually. `pnpm format` rewrites files across the repository.
- If hooks or binaries are missing, rerun setup. If login fails, check `gh auth status` or `railway whoami`. For failed deployments follow [Railway diagnostics](.agents/skills/deployment/SKILL.md) with the [CLI or MCP](https://docs.railway.com/ai/mcp-server).
