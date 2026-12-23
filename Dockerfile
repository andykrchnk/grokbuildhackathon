# Single-service deployment (Railway): the Bun server serves the API and the built web app.
# The CAD compiler runs behind a kernel filter, which setpriv can load since Debian 13 (trixie).
FROM node:24-trixie-slim
RUN setpriv --help | grep -q -- --seccomp-filter

ENV HUSKY=0 PNPM_HOME=/pnpm PATH=/pnpm:$PATH
RUN npm install -g bun@1.3.2 && corepack enable

# Optional: Grok Build, so that users can sign in with their own Grok account. It lies outside
# any home folder, because every user of the app runs it as a system user of their own. The
# image also works without it: build with INSTALL_GROK=0 to leave it out, and a download that
# fails only leaves out this choice. Only the version TendonAI was tested with is installed, by
# its public number: `grok --version` calls it "2.0.21 (..., public 1.0.112)".
ARG INSTALL_GROK=1
ARG GROK_VERSION=1.0.112
RUN if [ "$INSTALL_GROK" = 1 ]; then \
        { apt-get update \
            && apt-get install -y --no-install-recommends ca-certificates curl \
            && mkdir -p /opt/grok /tmp/grok \
            && curl -fsSL --max-time 60 https://x.ai/cli/install.sh -o /tmp/grok/install.sh \
            && HOME=/opt/grok timeout 300 bash /tmp/grok/install.sh "$GROK_VERSION" \
            && chmod -R a+rX /opt/grok \
            && HOME=/tmp/grok GROK_DISABLE_AUTOUPDATER=1 timeout 60 /opt/grok/.grok/bin/grok --version > /tmp/grok/version \
            && cat /tmp/grok/version \
            && grep -qwF "$GROK_VERSION" /tmp/grok/version; } \
        || { rm -rf /opt/grok; echo 'Grok Build was not installed. The image works without it.'; }; \
        rm -rf /tmp/grok /var/lib/apt/lists/*; \
    fi
ENV GROK_BIN=/opt/grok/.grok/bin/grok

WORKDIR /app
COPY . .
RUN corepack pnpm@9.0.2 install --frozen-lockfile && corepack pnpm@9.0.2 --filter @repo/web build

# No Docker inside the platform container, so the CAD compiler runs as a child process behind Node's
# permission model, a kernel filter without network and a system user of its own: CAD_UID and the three
# numbers after it, one for each build that runs at the same time. Without them no design builds.
# The server brings no AI of its own. Everybody connects theirs, and AGENT_PROVIDER can still set one.
ENV NODE_ENV=production REQUIRE_AUTH=1 HOST=0.0.0.0 CAD_RUNTIME=process AGENT_PROVIDER=disabled \
    WEB_DIST=/app/apps/web/dist/client EXPERIMENTS_ROOT=/data/experiments CAD_UID=1000 CAD_GID=1000
RUN mkdir -p /data/experiments

CMD ["bun", "apps/server/src/main.ts"]
