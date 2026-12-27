# syntax=docker/dockerfile:1.7
# Production image for one TanStack Start console (T-OPS-010, ADR-0021):
#   docker build -f infrastructure/docker/web/Dockerfile --build-arg APP=admin-web    -t wassel-admin-web .
#   docker build -f infrastructure/docker/web/Dockerfile --build-arg APP=merchant-web -t wassel-merchant-web .
# Build context = repository root. The image runs the built app with srvx (serve.mjs), never the
# Vite development server. Configuration (API_BASE_URL, SESSION_SECRET, …) comes from the
# environment at run time; nothing secret is baked in.

ARG NODE_IMAGE=node:24.22.3-bookworm-slim

FROM ${NODE_IMAGE} AS base
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    CI=true
RUN npm install --global pnpm@12.30.1 && npm cache clean --force
WORKDIR /repo

# ── Dependencies (cached unless manifests/lockfile change) ──────────────────
FROM base AS deps
ARG APP=admin-web
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/${APP}/package.json apps/${APP}/
COPY packages/api-client-ts/package.json packages/api-client-ts/
COPY packages/design-system/package.json packages/design-system/
COPY packages/map-web/package.json packages/map-web/
RUN pnpm install --frozen-lockfile --filter "@dp/${APP}..."

# ── Build: typed API client from the committed contract, then the app ────────
FROM deps AS build
ARG APP=admin-web
COPY tsconfig.base.json ./
COPY packages/api-spec/openapi.json packages/api-spec/
COPY packages/api-client-ts packages/api-client-ts
COPY packages/design-system packages/design-system
COPY packages/map-web packages/map-web
COPY apps/${APP} apps/${APP}
COPY infrastructure/docker/web/check-assets.mjs /tmp/check-assets.mjs
RUN pnpm --filter @dp/api-client build \
 && pnpm --filter "@dp/${APP}" build \
 && node /tmp/check-assets.mjs "apps/${APP}/dist" \
 && pnpm --filter "@dp/${APP}" deploy --prod --legacy /out \
 && rm -rf /out/src /out/tests /out/public \
 && cp -r "apps/${APP}/dist" /out/dist
COPY infrastructure/docker/web/serve.mjs /out/serve.mjs

# ── Runtime: production dependencies + built app only, non-root ─────────────
# A clean stage (no CI=true): srvx's graceful shutdown must stay on (it is also forced in
# serve.mjs).
FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production \
    PORT=3000
WORKDIR /app
COPY --from=build --chown=node:node /out /app
USER node
EXPOSE 3000
STOPSIGNAL SIGTERM
HEALTHCHECK --interval=15s --timeout=4s --start-period=15s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "serve.mjs"]
