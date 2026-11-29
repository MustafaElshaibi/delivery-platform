# ADR-0021: VPS deployment with Docker Compose, and the production web runtime

- **Status:** Accepted (session 28, T-OPS-010)
- **Decision source:** D-026 as approved with the owner's modifications in session 28:
  - a simple, low-cost VPS deployment with Docker Compose;
  - topology A (one VPS) first, B (applications and data on two VPS) and C (separate servers) later;
  - moving a service needs configuration only;
  - private data services;
  - no development servers in production.

## Context

- **Web consoles:** they ran only on the Vite development server. TanStack Start's documented production route is its Nitro adapter, which is still a release candidate (`nitro` 3.0.261103-rc on 2026-11-29).
- **Containers:** there was a production image for the API and worker (ADR-0005, T-FOUND-012), but nothing to run the whole platform together.
- **Client address:** the consoles called the API without the browser's address. In production every console user would have shared one rate-limit budget, and audit logs would have shown the console as the client.

## Decision

1. **Web runtime:**
   - `vite build` emits `dist/server/server.js` (a standard `{ fetch }` handler) and hashed assets in `dist/client`.
   - `infrastructure/docker/web/serve.mjs` serves both with **srvx 1.0.8**: stable, MIT-licensed, from the same maintainers as Nitro, and already in the lockfile as a TanStack dependency (now pinned directly in both apps). This is the custom-server route TanStack Start's hosting guide allows.
   - It adds `/healthz`, a 1 MiB body limit, one-year immutable caching for hashed assets, and graceful shutdown on SIGTERM. Graceful shutdown is forced on, because srvx disables it when `CI` is set.
   - Nitro can replace it once it is stable.
2. **Images:**
   - `infrastructure/docker/web/Dockerfile` (`--build-arg APP=admin-web|merchant-web`): builds the typed client from the committed contract, then the app; non-root runtime with production dependencies only.
   - The API image and its `migrate` target are unchanged.
3. **Compose, one base and overlays** (`deploy/`):
   - **`compose.yaml`:**
     - the applications: proxy, API, worker, both consoles;
     - a `migrate` one-off behind a profile.
   - **`compose.data.yaml`:** PostgreSQL with PostGIS, and Redis (AOF, noeviction, password).
   - **`compose.data.expose.yaml`:** topology B's data server only. It publishes PostgreSQL and Redis on `DATA_BIND_IP`, a required private address, never `0.0.0.0`.
   - **Topology A:** `compose.yaml` + `compose.data.yaml` on one host. Only the proxy publishes ports (80, 443).
   - **Topology B:** `compose.yaml` on the application VPS, with `DATABASE_URL`/`REDIS_URL` pointing at the data VPS.
   - **Topology C:** the same files split further.
   - No business code differs between topologies.
4. **Secrets:**
   - Non-secret settings go in `deploy/.env`; secrets in `deploy/env/<service>.env`, one file per service.
   - Only the migrate container receives the schema owner's URL. The API and worker hold the restricted runtime login (ADR-0007).
   - The data server's init script creates only the runtime roles: no test database.
5. **Reverse proxy:**
   - Caddy 2.11.9 with automatic Let's Encrypt certificates (`TLS=internal` for trials).
   - HTTP redirects to HTTPS; HSTS and basic security headers; 1 MB body limit; WebSocket upgrades pass through for Socket.IO.
6. **Client address:**
   - Caddy overwrites `X-Forwarded-For` with the real client.
   - The consoles forward that header to the API (`forwardedFor` in `@dp/api-client`).
   - The API trusts it by network range (`TRUST_PROXY_SUBNETS`, the fixed `edge` network range) instead of a hop count. Mobile requests pass one proxy and web requests two, and both resolve to the client. Unit tests cover one hop, two hops, a forged address and no trusted proxies.
7. **Operations defaults:** restart `unless-stopped`, a 30 s stop grace period, CPU and memory limits per container, and rotated JSON logs (10 MB × 5).

## Consequences

- **Production builds:** the consoles have a production build that runs without Vite, and the platform starts with two Compose commands on one VPS.
- **Topology B traffic:** traffic between the two servers is not encrypted by PostgreSQL or Redis in this setup. The runbook requires a trusted private network or WireGuard, plus `DOCKER-USER` firewall rules (published Docker ports bypass ufw).
- **Not in this task:**
  - backups and restore drills (T-OPS-004, D-024);
  - monitoring and alerting (T-OPS-001/002);
  - object storage (T-STORAGE-001 joins `compose.data.yaml`);
  - the CI/CD pipeline that builds and pushes tagged images (T-OPS-003).
- **Capacity:** 4 vCPU / 8 GB stays an evaluation point until load tests (T-OPS-007). The container limits add up to 6 CPU (oversubscribed on purpose: limits are ceilings, not reservations) and 5.5 GB of memory.
