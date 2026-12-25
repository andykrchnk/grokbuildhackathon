# Single-service deployment (Railway): the Bun server serves the API and the built web app.
# The CAD compiler runs behind a kernel filter, which setpriv can load since Debian 13 (trixie).
FROM node:24-trixie-slim
RUN setpriv --help | grep -q -- --seccomp-filter

# With a Bun before 1.3.11 a stranger can stop the whole server: it hangs for ever when an upload that is sent in
# pieces is cut in the middle of a line end.
ENV HUSKY=0 PNPM_HOME=/pnpm PATH=/pnpm:$PATH
RUN npm install -g bun@1.3.14 && corepack enable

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

# Optional: Claude Code and Codex, for users who sign in with an account of their own. Nothing is installed until
# USER_TOOLS names them, which is the setting the server reads too. Railway passes its variables on to this build;
# elsewhere use --build-arg. The versions are the ones TendonAI was tested with. A download that fails stops the build,
# because the operator asked for these tools.
ARG USER_TOOLS=
ARG CLAUDE_VERSION=2.1.337
ARG CODEX_VERSION=0.180.0
RUN set -e; tools=; names=; \
    case ",$(echo "$USER_TOOLS" | tr 'A-Z' 'a-z' | tr -d '[:space:]')," in *,claude-code,*) names=claude; tools="@anthropic-ai/claude-code@$CLAUDE_VERSION";; esac; \
    case ",$(echo "$USER_TOOLS" | tr 'A-Z' 'a-z' | tr -d '[:space:]')," in *,codex,*) names="$names codex"; tools="$tools @openai/codex@$CODEX_VERSION";; esac; \
    if [ -n "$tools" ]; then \
        if [ ! -e /etc/ssl/certs/ca-certificates.crt ]; then apt-get update; apt-get install -y --no-install-recommends ca-certificates; rm -rf /var/lib/apt/lists/*; fi; \
        mkdir -p /opt/tools /tmp/tools; \
        npm install --prefix /opt/tools --no-audit --no-fund $tools; \
        find /opt/tools/node_modules -type d -name voice -path '*codex-resources*' -exec rm -rf {} +; \
        for name in $names; do \
            ln -s "$(find /opt/tools/node_modules -type f -name "$name" -size +20M | head -n 1)" "/opt/tools/$name"; \
            HOME=/tmp/tools "/opt/tools/$name" --version; \
        done; \
        chmod -R a+rX /opt/tools; \
        rm -rf /tmp/tools /root/.npm; \
    fi
ENV CLAUDE_BIN=/opt/tools/claude CODEX_BIN=/opt/tools/codex

WORKDIR /app
COPY . .
RUN corepack pnpm@9.0.2 install --frozen-lockfile

# Tries what depends on Linux, on root and on this version of Bun: the connections of strangers, the switch to other
# system users, a design folder that two of them share, a calculation in a process of its own, time limits, and the real
# Grok Build and tools of USER_TOOLS with a stand-in for the model.
# When one of them fails, there is no new image and the old server keeps running. It takes well under a minute and needs
# no network, no database and no settings.
RUN mkdir /tmp/try && export HOME=/tmp/try TMPDIR=/tmp/try \
    && chmod 711 /tmp/try \
    && (cd packages/agent && bun test --timeout 60000 src/grok-runtime.test.ts src/grok-access.test.ts src/cli-memory.test.ts src/cli-lend.test.ts src/hosted-tools.test.ts) \
    && (cd apps/server && bun test --timeout 30000 src/http.test.ts src/time-limit.test.ts) \
    && (cd apps/server && bun test --timeout 30000 src/stress.test.ts -t 'is proposed, calculated') \
    && rm -rf /tmp/try

RUN corepack pnpm@9.0.2 --filter @repo/web build

# No Docker inside the platform container, so the CAD compiler runs as a child process behind Node's
# permission model, a kernel filter without network and a system user of its own: CAD_UID and the three
# numbers after it, one for each build that runs at the same time. A server with less than 3 GB of memory
# runs two at once and uses only the first two numbers. Without them no design builds.
# The server brings no AI of its own. Everybody connects theirs, and AGENT_PROVIDER can still set one.
ENV NODE_ENV=production REQUIRE_AUTH=1 HOST=0.0.0.0 CAD_RUNTIME=process AGENT_PROVIDER=disabled \
    WEB_DIST=/app/apps/web/dist/client EXPERIMENTS_ROOT=/data/experiments CAD_UID=1000 CAD_GID=1000
RUN mkdir -p /data/experiments

CMD ["bun", "apps/server/src/main.ts"]
