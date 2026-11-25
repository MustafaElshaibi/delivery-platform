# Deployment, environments, and observability

> Sources: plan §22 and §23. Hosting provider and budget are pending D-026, and RPO/RTO are pending D-024. This file also covers the prompt's `observability.md`.

## Environments (plan §22.2)

| Env | Purpose | Data | Providers | Status |
|---|---|---|---|---|
| local | Development | Synthetic | Fakes and sandboxes | **[Implemented]** with `compose.yaml` |
| test / CI | Automated tests | Synthetic, recreated per run | Fakes | **[Implemented]** (GitHub Actions service containers; not yet run on GitHub because there is no remote) |
| staging | Pre-production verification | Synthetic or anonymised | Sandboxes | [Planned, T-OPS-003] |
| production | Pilot | Real | Approved providers only | [Planned] |

Each environment has separate secrets, databases, buckets and keys. Production data never flows into lower environments without anonymisation.

## Target topology (initial, single region)

```text
Internet → HTTPS reverse proxy (Nginx or managed LB; TLS, request size/time limits, WebSocket upgrade)
            ├─ merchant-web / admin-web (TanStack Start, Node)
            └─ api (NestJS, ≥1 instance; Socket.IO; /api/v1/health/ready behind the proxy)
Private network:
            ├─ worker (same image, worker command; ≥1 instance; no inbound ports)
            ├─ PostgreSQL 18 + PostGIS (managed or VM with WAL archiving)
            ├─ Redis 8 (AOF, noeviction, password/ACL, private only)
            └─ monitoring / error tracking
External: payment, SMS, email, push (FCM), maps, S3-compatible object storage, off-site backups
```

## Release procedure (planned, T-OPS-003)

1. CI passes on `main`: lint, typecheck, tests, build, contract check and image build.
2. Build and tag the image with the git SHA, scan it, and push it to the registry.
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

- The API rate-limits per client IP (`req.ip`). Behind the reverse proxy, **`TRUST_PROXY_HOPS` must equal the number of trusted proxies**. Otherwise every user appears as the proxy's IP and they share one budget.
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

These are pending D-024. Proposed:

- PostgreSQL point-in-time recovery: continuous WAL archiving plus a daily base backup, stored off-site in a separate account.
- RPO ≤ 15 min and RTO ≤ 4 h.
- A monthly restore drill into a fresh environment, with checksum and row-count verification, documented in `runbooks/` (T-OPS-004).
- Redis is not backed up as a source of truth. After a Redis loss, the outbox and database sweepers rebuild the job state.
