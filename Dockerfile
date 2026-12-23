# syntax=docker/dockerfile:1.7
#
# getconnected release image (Phase 24, P24.01).
#
# One image carries the whole same-origin stack built in Phase 01:
#   gateway (public port: PORT or GATEWAY_PORT or 8080)
#     -> /api/* and /socket.io/* (HTTP + WebSocket upgrade) -> API on 127.0.0.1:4000
#     -> everything else                                  -> Next.js on 127.0.0.1:3000
# PostgreSQL and Redis are external (Compose, Render, or any managed service).
# The container runs as the unprivileged `node` user and needs no writable
# volume: uploads do not exist and all durable data lives in PostgreSQL.
#
# Build:  docker build -t getconnected:release .
# Run:    see docs/OPERATIONS.md or compose.release.yaml.

FROM node:26-bookworm-slim AS base
# Node 26 no longer bundles Corepack, so pnpm is installed from npm at the
# exact version pinned in package.json ("packageManager": "pnpm@12.30.1").
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    NEXT_TELEMETRY_DISABLED=1
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates openssl \
    && rm -rf /var/lib/apt/lists/* \
    && npm install -g pnpm@12.30.1 \
    && npm cache clean --force
WORKDIR /app

# 1. Dependencies: only the manifests and the lockfile, so this layer is cached
#    until a dependency changes. `--frozen-lockfile` fails on any drift.
FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/package.json
COPY apps/gateway/package.json apps/gateway/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/contracts/package.json packages/contracts/package.json
COPY packages/db/package.json packages/db/package.json
RUN pnpm install --frozen-lockfile

# 2. Build the whole workspace (contracts -> db -> api -> gateway -> web).
FROM deps AS build
COPY . .
RUN pnpm db:generate && pnpm build

# 3. Runtime: the built workspace, no design kit, no tests, no docs, no secrets.
FROM base AS runtime
ENV NODE_ENV=production \
    GATEWAY_HOST=0.0.0.0 \
    WEB_PORT=3000 \
    API_PORT=4000 \
    API_INTERNAL_URL=http://127.0.0.1:4000
WORKDIR /app
COPY --from=build --chown=node:node /app /app
USER node
# Port the platform routes to (Render sets PORT, default 10000). Override with
# GATEWAY_PORT if the platform does not assign one.
EXPOSE 10000
HEALTHCHECK --interval=30s --timeout=5s --start-period=90s --retries=3 \
  CMD ["node", "docker/healthcheck.mjs"]
CMD ["bash", "docker/entrypoint.sh"]
