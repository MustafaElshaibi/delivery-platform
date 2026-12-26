# Wassel (وصّل)

The product name is **Wassel** (Arabic **وصّل**), approved in session 28. Display branding is configuration (T-BRAND-001); repository and package names are unchanged.

A multi-service delivery platform for **restaurants and groceries**, launching in a single city. It serves customers and couriers through Flutter apps, merchants and administrators through React (TanStack Start) web dashboards, and runs on a NestJS modular-monolith backend backed by PostgreSQL.

- **Approved plan:** [`delivery_platform_final_technical_plan.md`](delivery_platform_final_technical_plan.md) (Arabic, v2.0). It is not modified.
- **Review of the plan:** [`docs/technical-review.md`](docs/technical-review.md). **Decisions awaiting approval:** [`docs/open-decisions.md`](docs/open-decisions.md)
- **Roadmap:** [`IMPLEMENTATION_PLAN.md`](IMPLEMENTATION_PLAN.md). **Task tracker:** [`TASKS.md`](TASKS.md). **Status:** [`PROGRESS.md`](PROGRESS.md)
- **Documentation index:** [`docs/README.md`](docs/README.md). **Rules for AI assistants:** [`AGENTS.md`](AGENTS.md)

> **Current state (session 3).** The platform foundation and the **identity & access API** (Phase 2) are implemented and tested. Business modules from Phase 3 onwards (stores, catalog, orders, delivery, payments) are not built yet; several wait on owner decisions in `docs/open-decisions.md`. Web and mobile apps do not exist yet; the typed TypeScript client `@dp/api-client` is ready for them.

## Repository layout

```text
apps/
  api/                 NestJS 12 backend: HTTP API (src/main.ts) + worker (src/worker.main.ts)
    prisma/            schema.prisma, migrations, seed
    src/platform/      cross-cutting infrastructure (http, logging, database, redis, messaging, …)
    src/modules/       business modules (added per phase)
    test/              e2e (HTTP), integration (real PostgreSQL + Redis), helpers
packages/
  api-spec/            generated OpenAPI contract (openapi.json) → source for TS/Dart clients
infrastructure/        docker init scripts (later: nginx, monitoring)
docs/                  architecture, contracts, lifecycles, ADRs, runbooks, session notes
compose.yaml           local PostgreSQL/PostGIS + Redis
```

`apps/admin-web` (TanStack Start admin console, `pnpm --filter @dp/admin-web dev` → http://localhost:3002; e2e: `pnpm --filter @dp/admin-web test:e2e`) and `packages/api-client-ts` exist. `apps/merchant-web`, the Flutter apps `apps/customer-mobile` and `apps/courier-mobile` (shells, ADR-0013), `packages/api-client-dart` and `packages/mobile-core` exist too (see `IMPLEMENTATION_PLAN.md`).

## Prerequisites

| Tool | Version | Notes |
|---|---|---|
| Node.js | 24 LTS (`.node-version` = 24.22.3; ≥ 24.13 works) | CI and Docker use 24.22.3 |
| pnpm | 12.30.1 (pinned in `package.json` → `packageManager`) | `npm i -g pnpm@12.30.1` or Corepack |
| Docker | Docker Engine with Compose v2 | Runs PostgreSQL 18 + PostGIS 3.6 and Redis 8.10 |
| Flutter | 3.50.1 stable (Dart 3.14) | Mobile apps; `pnpm mobile:get` then `pnpm mobile:generate`. An Android SDK is needed only for device builds |

## First-time setup

```powershell
pnpm install
```

Copy the environment templates. The local values are placeholders and are not secret, but change them anyway:

```powershell
Copy-Item .env.example .env
```

```powershell
Copy-Item .env.test.example .env.test
```

Start PostgreSQL and Redis. Both are bound to `127.0.0.1` only. The first start also creates the `delivery_test` database.

```powershell
pnpm infra:up
```

Apply migrations to the development database and to the test database:

```powershell
pnpm db:migrate
```

```powershell
pnpm db:migrate:test
```

## Running

```powershell
pnpm dev
```

The API listens on <http://localhost:3000/api/v1/health/live>. Swagger UI is at <http://localhost:3000/api/docs>, and is available only when `SWAGGER_ENABLED=true`, never in production.

```powershell
pnpm dev:worker
```

The worker runs the outbox relay and the BullMQ consumer. It has no HTTP port.

Run the two dev commands in separate terminals. They can run at the same time because the worker compiles into its own `dist-worker/` folder. On a fresh clone, start `pnpm dev` first so that it generates the Prisma client once.

Useful endpoints:

- `GET /api/v1/health/live` checks process liveness.
- `GET /api/v1/health/ready` checks PostgreSQL and Redis. It returns 503 with details when either is down.

## Testing

| Command | What it runs | Needs infra |
|---|---|---|
| `pnpm test:unit` | Pure logic tests (`src/**/*.spec.ts`) | No |
| `pnpm test:e2e` | Real HTTP pipeline via Supertest (`test/e2e`) | No |
| `pnpm test:integration` | Real PostgreSQL + Redis (`test/integration`), run serially | Yes: `infra:up` and `db:migrate:test` |
| `pnpm test` | All of the above | Yes |

Tests use `.env.test`, which points at the `delivery_test` database and Redis DB 1, so they never touch development data.

## Quality gates

```powershell
pnpm lint
```

```powershell
pnpm format:check
```

```powershell
pnpm typecheck
```

```powershell
pnpm build
```

```powershell
pnpm openapi:export
```

`pnpm openapi:lint` validates the contract (Redocly). `pnpm openapi:export` regenerates `packages/api-spec/openapi.json`. CI fails if the committed copy is stale.

CI (`.github/workflows/ci.yml`) runs lint, format, typecheck, unit tests, migrations, e2e and integration tests against PostgreSQL and Redis service containers, then the build, the OpenAPI drift check, a dependency audit and the Docker image build.

## Database migrations and seeds

- `pnpm db:migrate` runs `prisma migrate dev`, which creates and applies migrations in development. Review the generated SQL. Hand-written SQL (constraints, triggers, PostGIS) is appended in the same migration.
- Production uses `prisma migrate deploy` from the image's `migrate` target as an explicit deploy step. See [`docs/deployment.md`](docs/deployment.md).
- `pnpm db:seed` loads idempotent development reference data. Phase 1 has none yet. Real business values are not seeded until they are approved.

## Environment variables

These are validated at startup (`apps/api/src/config/env.ts`), and the process exits with a readable error if any is invalid.

| Variable | Purpose |
|---|---|
| `NODE_ENV` | `development` \| `test` \| `staging` \| `production` |
| `APP_PORT` | HTTP port (default 3000) |
| `LOG_LEVEL` | Pino level (`info` by default; `silent` in tests) |
| `CORS_ORIGINS` | Comma-separated allowed browser origins |
| `TRUST_PROXY_HOPS` | Number of trusted reverse proxies |
| `DATABASE_URL` | PostgreSQL connection string |
| `REDIS_URL` | Redis URL (`redis://` or `rediss://`) |
| `OUTBOX_POLL_INTERVAL_MS`, `OUTBOX_BATCH_SIZE` | Outbox relay tuning |
| `SWAGGER_ENABLED` | Swagger UI. Rejected in production. |
| `MIGRATION_DATABASE_URL` | Schema-owner connection used only by migrations (ADR-0007) |
| `RATE_LIMIT_PER_MINUTE`, `AUTH_RATE_LIMIT_PER_MINUTE` | Per-IP limits (Redis, fail-open) |
| `JWT_PRIVATE_KEY`, `JWT_KEY_ID`, `JWT_PREVIOUS_PUBLIC_KEYS` | Ed25519 signing key (required outside dev/test; generate with `secrets:generate`) |
| `ACCESS_TOKEN_TTL_SECONDS`, `SESSION_*_MINUTES` | Token and session lifetimes (D-002c) |
| `OTP_HMAC_SECRET`, `OTP_PROVIDER` | OTP hashing key; `dev` provider is used only when no provider route is configured, and is refused in production |
| `MFA_ENCRYPTION_KEY`, `ADMIN_MFA_REQUIRED` | TOTP secret encryption; staff MFA (cannot be disabled outside dev/test) |
| `DEFAULT_PHONE_REGION` | Region for national phone numbers (`YE`) |
| `POSTGRES_*`, `REDIS_PASSWORD`, `*_PORT` | Used only by `compose.yaml` |

## Docker image

```powershell
docker build -f apps/api/Dockerfile -t delivery-platform/api .
```

One non-root image serves both processes. The default command starts the API. To run the worker, override the command with `node --enable-source-maps dist/worker.main.js`. The `--target migrate` build produces the migration runner.

## Troubleshooting

- **`ERR_PNPM_IGNORED_BUILDS` on install.** A new dependency needs a build script. Add it to `allowBuilds` in `pnpm-workspace.yaml` with `true` or `false`, after checking what the script does.
- **Integration tests fail to connect.** Run `pnpm infra:up` and `pnpm db:migrate:test`, and check that `.env.test` exists.
- **Port 5432 or 6379 is already in use.** Change `POSTGRES_PORT` or `REDIS_PORT` in `.env`, and the matching URLs in `.env` and `.env.test`.
