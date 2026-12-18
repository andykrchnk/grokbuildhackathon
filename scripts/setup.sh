#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

bash scripts/doctor.sh --preflight
pnpm install --frozen-lockfile
if [[ ! -e .env && ! -L .env ]]; then
    cp -n .env.example .env
fi
echo "See README.md for personal CLI installs, sign-in and MCP setup."
bash scripts/doctor.sh
