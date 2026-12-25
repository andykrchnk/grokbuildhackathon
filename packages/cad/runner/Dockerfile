FROM node:24-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8
WORKDIR /app
COPY pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/types/package.json packages/types/
COPY packages/cad/package.json packages/cad/
RUN corepack pnpm@9.0.2 --filter @repo/cad... install --ignore-scripts --prod --frozen-lockfile
WORKDIR /app/packages/cad
COPY packages/cad/runner/run.mjs packages/cad/runner/booleans.mjs packages/cad/runner/extent.mjs ./
USER node
ENTRYPOINT ["timeout", "-s", "KILL", "25", "node", "--max-old-space-size=320", "run.mjs"]
