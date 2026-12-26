# syntax=docker/dockerfile:1.7
# Builds ONE image for both backend processes (plan §7):
#   API:    docker run <image>                                   (default CMD)
#   Worker: docker run <image> node --enable-source-maps dist/worker.main.js
# Migrations run as a separate, deliberate deploy step using the `migrate` target (plan §22.4):
#   docker build --target migrate -t dp-api-migrate -f apps/api/Dockerfile .
# Build context = repository root.

ARG NODE_IMAGE=node:24.22.3-bookworm-slim

FROM ${NODE_IMAGE} AS base
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    CI=true
RUN npm install --global pnpm@12.30.1 && npm cache clean --force
WORKDIR /repo

# ── Dependencies (cached unless manifests/lockfile change) ──────────────────
FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
# Every workspace importer in the lockfile must be present for --frozen-lockfile.
COPY packages/api-client-ts/package.json packages/api-client-ts/
RUN pnpm install --frozen-lockfile --filter @dp/api...

# ── Build ───────────────────────────────────────────────────────────────────
FROM deps AS build
COPY tsconfig.base.json ./
COPY apps/api apps/api
RUN pnpm --filter @dp/api build \
 && pnpm --filter @dp/api deploy --prod --legacy /out \
 && rm -rf /out/src /out/test \
 && cp -r apps/api/dist /out/dist

# ── One-off migration runner (contains the Prisma CLI) ─────────────────────
FROM build AS migrate
WORKDIR /repo/apps/api
USER node
# Call the Prisma binary directly: `pnpm exec` would re-verify the install and try to modify
# root-owned files as the non-root user.
CMD ["./node_modules/.bin/prisma", "migrate", "deploy"]

# ── Prune: drop what production code never loads (T-FOUND-012) ─────────────
# The Prisma CLI (an optional peer of @prisma/client that pnpm auto-installs), compilers for
# other databases, type declarations, source maps. See scripts/prune-runtime-deps.mjs.
FROM build AS prune
RUN node apps/api/scripts/prune-runtime-deps.mjs /out \
 && rm -rf /out/scripts

# ── Runtime: production dependencies + compiled code only, non-root ─────────
FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production \
    WORKER_HEARTBEAT_FILE=/tmp/worker-heartbeat
WORKDIR /app
COPY --from=prune --chown=node:node /out /app
USER node
EXPOSE 3000
STOPSIGNAL SIGTERM
# Worker: heartbeat file freshness. API: HTTP /health/live. See src/healthcheck.ts.
HEALTHCHECK --interval=15s --timeout=4s --start-period=20s --retries=3 \
  CMD ["node", "dist/healthcheck.js"]
CMD ["node", "--enable-source-maps", "dist/main.js"]
