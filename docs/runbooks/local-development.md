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

Expected result: `docker compose ps` shows `postgres` and `redis` as **healthy** on `127.0.0.1`.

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
