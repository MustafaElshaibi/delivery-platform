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
RUN npm install --global pnpm@12.4.2 && npm cache clean --force
WORKDIR /repo

# ── Dependencies (cached unless manifests/lockfile change) ──────────────────
FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY packages/api-spec/package.json packages/api-spec/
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
CMD ["pnpm", "exec", "prisma", "migrate", "deploy"]

# ── Runtime: production dependencies + compiled code only, non-root ─────────
FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /out /app
USER node
EXPOSE 3000
STOPSIGNAL SIGTERM
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.APP_PORT||3000)+'/api/v1/health/live').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node", "--enable-source-maps", "dist/main.js"]
