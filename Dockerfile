# Single-service deployment (Railway): the Bun server serves the API and the built web app.
FROM node:24-bookworm-slim

ENV HUSKY=0 PNPM_HOME=/pnpm PATH=/pnpm:$PATH
RUN npm install -g bun@1.3.2 && corepack enable

WORKDIR /app
COPY . .
RUN corepack pnpm@9.0.2 install --frozen-lockfile && corepack pnpm@9.0.2 --filter @repo/web build

# No Docker inside the platform container, so the CAD compiler runs as a child process,
# sandboxed by Node's permission model and switched to the image's unprivileged node user.
ENV NODE_ENV=production REQUIRE_AUTH=1 HOST=0.0.0.0 CAD_RUNTIME=process AGENT_PROVIDER=claude \
    WEB_DIST=/app/apps/web/dist/client EXPERIMENTS_ROOT=/data/experiments CAD_UID=1000 CAD_GID=1000
RUN mkdir -p /data/experiments

CMD ["bun", "apps/server/src/main.ts"]
