# Changelog

All notable changes are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Versions will follow SemVer once the API is consumed by released clients.

## [Unreleased]

### Added (2026-11-24, session 1)

- **Planning:**
  - Technical and business review of the approved plan (`docs/technical-review.md`, 42 findings).
  - Decision register (`docs/open-decisions.md`, D-001 to D-026).
  - `IMPLEMENTATION_PLAN.md` and `TASKS.md` (122 tasks).
  - Full documentation set under `docs/`, plus ADRs 0001–0005.
- **Monorepo:**
  - pnpm 12 workspace with pinned versions.
  - Shared TypeScript, ESLint and Prettier configuration.
  - `.gitattributes` forcing LF line endings.
- **Backend foundation (`apps/api`):** NestJS 12 (ESM) with two entrypoints, the HTTP API and the worker.
  - Zod environment validation that fails fast.
  - Pino logging with redaction and request-ID correlation.
  - Standard success and error envelopes with stable error codes.
  - Strict DTO validation.
  - Helmet, CORS allow-list and a 100 kB body limit.
  - OpenAPI generation, exported in preview mode to `packages/api-spec/openapi.json`.
  - Health endpoints: `GET /api/v1/health/live` and `/health/ready`.
- **Data platform (Prisma 7.10 + PostgreSQL 18/PostGIS):**
  - Migration `platform_foundation` creating `outbox_messages`, `processed_messages`, `idempotency_records` and `audit_logs`.
  - Hand-written constraints, including an append-only trigger on the audit log.
- **Reliable messaging:**
  - Transactional outbox writer.
  - Relay using `FOR UPDATE SKIP LOCKED` with leases and backoff.
  - BullMQ publisher with job-ID de-duplication.
  - Consumer with per-handler exactly-once database effects.
- **Idempotency service:** replay, key-reuse 422, in-progress 409, and lease takeover.
- **Infrastructure:**
  - Docker Compose for local PostGIS and Redis, bound to localhost, with Redis AOF and `noeviction`.
  - Multi-stage non-root Dockerfile with a `migrate` target.
  - GitHub Actions CI workflow (not yet executed).
- **Tests:** 20 unit, 12 e2e and 19 integration tests, run against real PostgreSQL and Redis.
