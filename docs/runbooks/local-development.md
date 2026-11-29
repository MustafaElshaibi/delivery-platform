# Runbook: local development environment

## Start from scratch

```powershell
pnpm install --frozen-lockfile
```

```powershell
Copy-Item .env.example .env
```

```powershell
Copy-Item .env.test.example .env.test
```

```powershell
pnpm infra:up
```

```powershell
pnpm db:migrate
```

```powershell
pnpm db:migrate:test
```

Expected result: `docker compose ps` shows `postgres`, `redis` and `storage` (SeaweedFS, S3 on port 8333) as **healthy** on `127.0.0.1`.

Then create the storage buckets for development and for tests (idempotent; session 28, ADR-0022):

```powershell
pnpm --filter @dp/api build
```

```powershell
pnpm --filter @dp/api storage:setup
```

```powershell
pnpm --filter @dp/api storage:setup:test
```

## Upgrading an existing local volume (sessions 1–2 → 3)

The init script runs only when the Docker volume is first created. Volumes created before session 2 lack the restricted runtime role (ADR-0007). Create it once, then copy the new `.env.example` and `.env.test.example` values (`DATABASE_URL` now uses `dp_app`, `MIGRATION_DATABASE_URL` uses `dp`, and there are new identity variables):

```powershell
docker compose exec -T postgres psql -U dp -d delivery -c "CREATE ROLE app_runtime NOLOGIN; CREATE ROLE dp_app LOGIN PASSWORD 'change-me-local-app-only' IN ROLE app_runtime;"
```

## First administrator (local)

```powershell
$env:BOOTSTRAP_ADMIN_PASSWORD='choose a long passphrase'; pnpm --filter @dp/api build; pnpm --filter @dp/api admin:bootstrap -- --email you@example.test --name "Local Admin"; Remove-Item Env:BOOTSTRAP_ADMIN_PASSWORD
```

Then log in with `clientType=ADMIN_WEB` and enroll TOTP (`/me/mfa/totp/enroll`, then `/activate`). Development OTP codes (`OTP_PROVIDER=dev`) are readable from Redis key `dev:otp:<challengeId>` while `pnpm dev:worker` is running.

## Daily commands

| Goal | Command |
|---|---|
| API with watch | `pnpm dev` |
| Worker with watch | `pnpm dev:worker` |
| All tests | `pnpm test`, which needs the infrastructure running |
| Stop infrastructure (keeps data) | `pnpm infra:down` |

## Reset local data (destructive, local only)

`pnpm infra:reset` removes the Docker volumes, which deletes **all local PostgreSQL and Redis data**. After a reset, run `pnpm infra:up`, `pnpm db:migrate` and `pnpm db:migrate:test` again. Never run this against a shared environment.

## Inspect the database

```powershell
docker compose exec postgres psql -U dp -d delivery
```

Useful queries:

- `SELECT status, count(*) FROM outbox_messages GROUP BY 1;`
- `SELECT * FROM audit_logs ORDER BY occurred_at DESC LIMIT 20;`

## Common problems

| Symptom | Fix |
|---|---|
| `Invalid environment configuration` at startup | Compare `.env` with `.env.example`. The error lists each invalid variable. |
| `ERR_PNPM_IGNORED_BUILDS` | Decide whether the package's install script is needed, then set it to `true` or `false` under `allowBuilds` in `pnpm-workspace.yaml` |
| `delivery_test` database missing | The init script only runs on the first volume creation. Run `docker compose exec postgres createdb -U dp delivery_test`. |
| Prisma client import errors | `pnpm --filter @dp/api prisma:generate` |
