# Progress

_Last updated: 2026-11-24, end of session 1. Latest handover: [`docs/sessions/2026-11-24-session-01.md`](docs/sessions/2026-11-24-session-01.md)_

## Current phase

- **Phase 0 (requirements and contracts):** review and documentation are complete. **Waiting on owner decisions** (see below).
- **Phase 1 (foundation):** 14 of 20 tasks done and 3 in review. The platform layer works and is tested.
- **Business features implemented:** none yet. Phase 2 and beyond are blocked on D-002 (identity) and the lifecycle and finance decisions.

## Implemented and verified

| Area | Evidence |
|---|---|
| pnpm monorepo, pinned toolchain (Node 24, pnpm 12, TS 6, NestJS 12 ESM, Prisma 7.10) | `pnpm install --frozen-lockfile`, lint, typecheck, format all clean |
| HTTP pipeline: `/api/v1`, envelopes, error codes, validation, request IDs, helmet, CORS, body limit | 12 e2e tests |
| Config validation that fails fast (with production guards) | 6 unit tests plus manual run |
| Structured logging with redaction | Redaction unit test |
| Health and readiness (PostgreSQL and Redis) | Integration tests plus container smoke test |
| Transactional outbox, relay (`SKIP LOCKED`, lease, backoff), BullMQ publish/consume, consumer de-duplication | 9 integration tests plus a live API/worker smoke test |
| Idempotency service (replay, 409, 422, concurrency, takeover) | 6 integration tests |
| Append-only audit log (DB trigger) | 2 integration tests |
| Docker Compose infrastructure (PostGIS 18-3.6, Redis 8.10 with AOF) | Containers healthy |
| Production Dockerfile (non-root, one image for API and worker, migrate target) | Built and run in dev and prod modes |
| OpenAPI export | `packages/api-spec/openapi.json` |

**Test totals:** unit 20/20, e2e 12/12, integration 19/19. All 51 pass locally against real PostgreSQL and Redis.

## Not done or not verified

- **CI:** the workflow is written but has **never run**, because the repository has no remote.
- **Docker image size:** about 900 MB. pnpm auto-installs the Prisma CLI as a peer of `@prisma/client` (T-FOUND-012).
- **OpenAPI validation:** no formal validation or lint step in CI yet (T-FOUND-007).
- **TypeScript client:** generation not started (T-FOUND-017). Rate limiting not started (T-FOUND-019).
- **Flutter:** the SDK is not installed, so mobile work is blocked (T-FOUND-018, T-MOBILE-*).
- **Flaky run:** one integration run had 3 failures that did not reproduce in 18 consecutive runs. The cause is unconfirmed; see the session note.
- **Verified since the first draft of this file:**
  - Graceful shutdown under a real SIGTERM in Docker (exit 0).
  - Worker container health check.
  - The `migrate` image.
  - A fresh-clone setup following the README.

## Decisions needed from the owner (priority order)

1. **D-002:** identity architecture. Recommended: in-app NestJS auth with Argon2id, short JWTs and rotating refresh sessions. This unblocks Phase 2 and every UI.
2. **D-004 and D-003:** launch city and currency regime, and the money representation (recommended: BIGINT minor units, ISO exponent).
3. **D-005, D-006, D-007:** revised order states, acceptance timeout, and cancellation matrix.
4. **D-011, D-012, D-013:** commission, fees, discount funding, cash custody, and a double-entry ledger. This needs accountant input.
5. **D-014 and D-008:** store-courier model and dispatch policy.
6. **D-001:** confirm moving the outbox and worker foundation into Phase 1 (already built, and reversible).
7. **D-010 and D-015:** inventory policy, and grocery partial availability.

The full list is in [`docs/open-decisions.md`](docs/open-decisions.md).

## Next recommended tasks (no decision needed)

1. T-FOUND-012 follow-up: shrink the Docker image (prune the peer-installed Prisma CLI) and re-verify runtime.
2. T-FOUND-017: generate the TypeScript API client package from `openapi.json`, and add a drift check.
3. T-FOUND-019: `@nestjs/throttler` with Redis storage and a 429 envelope.
4. T-FOUND-007: add an OpenAPI validation and lint step to CI.
5. Push to a GitHub remote, once the owner authorizes it, so CI (T-FOUND-013) can run.
6. Once D-002 is approved: start T-AUTH-001 (users, sessions, OTP schema).
