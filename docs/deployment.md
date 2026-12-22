# Deployment, environments, and observability

> Sources: plan §22 and §23, D-026 (VPS topologies, approved in session 28) and D-024 (RPO 15 min, RTO 4 h). The VPS provider, location and budget are still the owner's decision. This file also covers the prompt's `observability.md`. **How to deploy:** [`runbooks/deploy-vps.md`](runbooks/deploy-vps.md); design: [ADR-0021](adr/0021-vps-deployment.md).

## Environments (plan §22.2)

| Env | Purpose | Data | Providers | Status |
|---|---|---|---|---|
| local | Development | Synthetic | Fakes and sandboxes | **[Implemented]** with `compose.yaml` |
| test / CI | Automated tests | Synthetic, recreated per run | Fakes | **[Implemented]** (GitHub Actions service containers, on every push to `main`) |
| staging | Pre-production verification | Synthetic or anonymised | Sandboxes | Same `deploy/` files with their own `.env` and secrets [server not chosen, T-OPS-003] |
| production | Pilot | Real | Approved providers only | `deploy/` files ready (session 28) [server not chosen] |

Each environment has separate secrets, databases, buckets and keys. Production data never flows into lower environments without anonymisation.

## Topologies (D-026, session 28, [ADR-0021](adr/0021-vps-deployment.md)) **[Implemented: files and a local trial]**

```text
Internet → Caddy (80/443, Let's Encrypt, HTTP→HTTPS, security headers, 1 MB bodies, WebSocket)
            ├─ api.<domain>       → api (NestJS + Socket.IO)
            ├─ admin.<domain>     → admin-web (TanStack Start build on srvx)
            └─ merchant.<domain>  → merchant-web (same)
Private:    worker (same image as the API, no inbound ports)
            PostgreSQL 18 + PostGIS, Redis 8 (AOF, noeviction, password): never published publicly
```

| Topology | Command | Data |
|---|---|---|
| **A** (one VPS, first) | `compose.yaml` + `compose.data.yaml` | Same host, private Docker network, no published ports |
| **B** (apps + data) | App VPS: `compose.yaml`. Data VPS: `compose.data.yaml` + `compose.data.expose.yaml` | Published only on the data VPS's private address (`DATA_BIND_IP`); `DOCKER-USER` firewall; private network or WireGuard |
| **C** (later) | The same files split further | Configuration only |

- **Secrets:** one env file per service; only the migrate one-off holds the schema owner's URL.
- **Client addresses:** Caddy sets `X-Forwarded-For`, the consoles pass it on, and the API trusts it from the proxy network range only (`TRUST_PROXY_SUBNETS`).
- **Still to come:** object storage (T-STORAGE-001), a backup drill against a real off-site store (T-OPS-004), monitoring (T-OPS-001/002), a first real run of image publishing (T-OPS-003).

## Release procedure (T-OPS-003)

Image publishing is written (`.github/workflows/release-images.yml`) but has never run; how to deploy and roll back: [runbook §6](runbooks/deploy-vps.md#6-release-and-rollback). Scanning and an automated roll-out are still planned.

1. CI passes on `main`: lint, typecheck, tests, build, contract check and image build.
2. **[Written, never run]** Build and tag the images with the git SHA and version and push them to the registry, with provenance and an SBOM. Scanning is not set up.
3. **Migrations:** run the `migrate` target image (`prisma migrate deploy`) as a separate step before rolling out code. Migrations must be backward compatible (expand, then contract) so that old and new versions can run side by side (plan §22.4).
4. Roll out the worker and then the API. Readiness gates traffic. Graceful shutdown drains in-flight requests and BullMQ jobs: Nest shutdown hooks, `worker.close()`, and the relay stop.
5. **Rollback:** redeploy the previous image tag. Because migrations are expand-only, rollback requires no down-migration. A destructive "contract" migration ships only in a later release.

## Docker

- One image serves both processes; see `apps/api/Dockerfile`. It is multi-stage, uses a pinned `node:24.22.3-bookworm-slim` base, and runs as the non-root user `node`.
- **Health check:** `HEALTHCHECK` runs `dist/healthcheck.js`. Worker containers have no HTTP server, so the outbox relay loop touches `WORKER_HEARTBEAT_FILE` (`/tmp/worker-heartbeat`) on every iteration, and the container is healthy while that file is less than 30 s old. API containers never create the file, so the check falls back to HTTP `/api/v1/health/live`. Verified on 2026-11-24: both containers reported `healthy`.
- **Graceful stop:** `docker stop` sends SIGTERM. Verified: both the API and worker exited with code 0, and the worker logged "Outbox relay stopped".
- **Migrations:** the `migrate` target runs `./node_modules/.bin/prisma migrate deploy` directly. `pnpm exec` was tried first and failed: as the non-root user it tried to modify root-owned files. Verified against a scratch database: the first run applied the migration including triggers, and the second run was a no-op.
- **Session 3 verification:** the rebuilt image (identity module, native argon2) ran in `NODE_ENV=production` with generated secrets. The API and worker were both healthy, readiness was 200, a register/login round-trip worked, Swagger returned 404, and an OTP send failed visibly with `OTP_PROVIDER=disabled`.
- **Image size (T-FOUND-012, session 9): 448 MB** (was 908 MB; the Node base is 333 MB). pnpm auto-installs `@prisma/client`'s optional peer `prisma` (the CLI with Studio, React, TypeScript) into production dependencies. A `prune` stage runs `apps/api/scripts/prune-runtime-deps.mjs`, which keeps only packages reachable from production dependencies (following pnpm's own symlinks, skipping those two optional peers), removes the Prisma query compilers for other databases, and drops type declarations, source maps and markdown. The `migrate` target is built from the unpruned stage and keeps the full CLI.
- **When dependencies change:** the prune is reachability-based, so new runtime dependencies are kept automatically. If code starts loading something only through an optional peer, or Prisma changes how the client loads its compiler, re-run the production smoke test below.
- **Session 9 verification:** `NODE_ENV=production`, fresh secrets, a temporary least-privilege database role and a throwaway Redis. API healthy, readiness 200, Swagger 404, register, login, `/me`, a Prisma write and a 403 permission check; worker healthy and draining the outbox; zero error-level logs; `migrate status` from the migrate image.

## Rate limiting behind a proxy

- The API rate-limits per client IP (`req.ip`). Behind the reverse proxy, either set **`TRUST_PROXY_SUBNETS`** (the deployment does: the proxy and console network) or a **`TRUST_PROXY_HOPS`** equal to the number of proxies. Otherwise every user appears as the proxy's IP and they share one budget. Ranges are needed when requests pass different numbers of proxies (mobile: one; web consoles: two).
- Mobile carriers often use CGNAT, so many customers share an IP even with a correct proxy configuration. Treat `AUTH_RATE_LIMIT_PER_MINUTE` (default 10) as a pilot value to tune; see risk R-16.
- When Redis is unavailable, general rate limiting is skipped without delaying requests (fail-open), but **auth routes fall back to a bounded in-process limiter** (per instance, memory-capped; session 10). Account brute-force protection also lives in PostgreSQL.

## Observability (plan §23.1)

| Signal | Status | Notes |
|---|---|---|
| Structured JSON logs (Pino) with `reqId` and `service` | **[Implemented]** | Pretty output only in development, when `pino-pretty` is installed |
| Request ID propagation (HTTP header, response meta, outbox headers) | **[Implemented]** | |
| Health and readiness | **[Implemented]** | |
| Traces (OpenTelemetry: HTTP, Prisma, BullMQ) | [Planned, T-OPS-001] | The exporter target depends on hosting (D-026) |
| Metrics | [Planned] | RED per route (rate, errors, p50/p95/p99), order creation/acceptance/assignment failures, BullMQ depth and oldest-job age, oldest pending outbox row, failed outbox count, webhook errors and duplicates, notification failure rate, DB connections, disk, backup age, expired offers and reassignment count |
| Error tracking (Sentry or an equivalent, with PII scrubbing) | [Planned] | The choice may involve cost, so it needs approval |
| Alerts | [Planned, T-OPS-002] | 5xx rate, readiness failing, outbox age > 2 min, any `FAILED` outbox row, queue age, disk > 80%, backup older than 26 h, webhook signature failures |

## Backups and disaster recovery (plan §23.2)

Targets approved (D-024, session 28). The tooling exists (session 31, [ADR-0024](adr/0024-backups-and-recovery.md), [runbook](runbooks/backup-and-restore.md)) and passed a local drill. The targets are **not yet claimed**: no off-site provider or server exists. Design:

- PostgreSQL point-in-time recovery: continuous WAL archiving plus a daily base backup, stored off-site in a separate account.
- RPO ≤ 15 min and RTO ≤ 4 h.
- A monthly restore drill into a fresh environment, with checksum and row-count verification, documented in `runbooks/` (T-OPS-004).
- Redis is not backed up as a source of truth. After a Redis loss, the outbox and database sweepers rebuild the job state.
