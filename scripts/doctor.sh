#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")/.."

report() { printf '%-20s %s\n' "$1" "$2"; }
has() { command -v "$1" >/dev/null 2>&1; }
failed=0
required() { report "$@"; failed=1; }

for tool in git node pnpm; do
    if ! has "$tool"; then required Missing "$tool"; fi
done
if (( failed )); then exit 1; fi
if git rev-parse --git-dir >/dev/null 2>&1; then
    report Ready "$(git --version)"
else
    required Misconfigured "Use a Git checkout"
fi
if node -e 'const [major, minor] = process.versions.node.split(".").map(Number); process.exit(major > 20 || major === 20 && minor >= 17 ? 0 : 1)'; then
    report Ready "Node $(node -v)"
else
    required Misconfigured "Use Node >=20.17 (CI uses 24)"
fi
manager=$(node -p "require('./package.json').packageManager")
if [[ "pnpm@$(pnpm --version)" == "$manager" ]]; then
    report Ready "$manager"
else
    required Misconfigured "Use $manager"
fi
if [[ ${1:-} == --preflight ]] || (( failed )); then exit "$failed"; fi

if pnpm list -r --depth -1 --json | node -e '
    const fs = require("node:fs");
    const workspaces = JSON.parse(fs.readFileSync(0, "utf8"));
    for (const { path } of workspaces) {
        const pkg = JSON.parse(fs.readFileSync(path + "/package.json", "utf8"));
        for (const dep of Object.keys({ ...pkg.dependencies, ...pkg.devDependencies })) {
            if (!fs.existsSync(path + "/node_modules/" + dep)) process.exit(1);
        }
    }
'; then
    report Ready "Workspace dependencies"
else
    required Missing "Workspace dependencies (run pnpm setup:dev)"
fi
for tool in turbo tsc eslint prettier husky lint-staged; do
    if [[ -x node_modules/.bin/$tool ]]; then report Ready "$tool"
    else required Missing "$tool (run pnpm setup:dev)"; fi
done
if [[ $(git config --get core.hooksPath) == .husky/_ && -x .husky/_/pre-commit && -x .husky/_/commit-msg && -s .husky/pre-commit && -s .husky/commit-msg ]]; then
    report Ready "Git hooks"
else
    required Misconfigured "Git hooks (run pnpm prepare)"
fi
if [[ -f .env ]]; then report Ready ".env present"; else report Optional ".env absent"; fi

for tool in codex claude grok wt; do
    if has "$tool"; then report Ready "$tool CLI installed"
    else report Optional "$tool CLI missing"; fi
done
if ! has agent-browser; then
    report Missing "agent-browser (UI tasks)"
elif agent-browser doctor --json 2>/dev/null | node -e '
    const checks = JSON.parse(require("fs").readFileSync(0, "utf8")).checks;
    process.exit(checks.some(c => c.id === "launch.elapsed" && c.status === "pass") ? 0 : 1);
' 2>/dev/null; then
    report Ready "agent-browser launch"
else
    report Unavailable "Check agent-browser doctor"
fi

check_login() {
    if ! has "$1"; then report Missing "$1 CLI"; return; fi
    if result=$("$@" 2>&1); then report Ready "$1 authenticated"
    elif grep -Eqi 'unauthorized|not logged|login required|invalid token|not authenticated' <<<"$result"; then
        report "Auth required" "$1 (see README.md)"
    else report Unavailable "$1 account check failed"; fi
}
check_login gh auth status --hostname github.com
check_login railway whoami

# Inspect names only. A CLI cannot establish what an editor session can call.
for service in linear context7 railway; do
    if grep -Eiq "(mcp_servers[.]$service|mcp[.]$service[.]|\"$service\"[[:space:]]*:)" \
        "$HOME/.codex/config.toml" "$HOME/.grok/config.toml" "$HOME/.claude.json" .mcp.json 2>/dev/null; then
        report "Config hint only" "$service MCP (verify in your agent)"
    else
        report Unavailable "$service MCP not detected here (check your agent)"
    fi
done
exit "$failed"
