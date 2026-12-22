# Runbook: local development environment

Everything here runs on one Windows PC. To try the customer and courier apps on a phone, follow
[`mobile-apps-on-phone.md`](mobile-apps-on-phone.md) after this runbook.

## What runs where

| Piece | Command (repository root unless noted) | Address |
|---|---|---|
| PostgreSQL, Redis, file storage (SeaweedFS), Mailpit | `pnpm infra:up` (Docker) | `127.0.0.1:5432`, Redis port from `.env`, `127.0.0.1:8333`, `127.0.0.1:1025` and `:8025` |
| API (HTTP, WebSocket) | `pnpm dev` | `http://localhost:3000/api/v1` |
| Worker (outbox, jobs, verification codes, notifications) | `pnpm dev:worker` | no port |
| Admin console | `pnpm --filter @dp/admin-web dev` | `http://localhost:3002` |
| Merchant portal | `pnpm --filter @dp/merchant-web dev` | `http://localhost:3001` |
| Customer and courier apps | see [`mobile-apps-on-phone.md`](mobile-apps-on-phone.md) | on a phone |

The API, worker and consoles each run in their own terminal and keep running until you stop
them (Ctrl+C). The worker is needed for anything sent in the background: verification codes,
notifications, order events.

## Prerequisites on the PC

- **Node.js** (the version in `.node-version`) and **pnpm 12** (`corepack enable`).
- **Docker Desktop**, running.
- For the phone apps only: **Flutter** (stable 3.50 or newer), the **Android SDK** and a
  **JDK 21**. Details are in the phone runbook.

## Start from scratch (once)

```powershell
pnpm install --frozen-lockfile
```

```powershell
Copy-Item .env.example .env
```

```powershell
Copy-Item .env.test.example .env.test
```

Set your own local values where `.env` says so (passwords, `STORAGE_ACCESS_KEY` and
`STORAGE_SECRET_KEY`). `pnpm --filter @dp/api secrets:generate` prints the JWT key, OTP secret and
MFA key for one environment (run `pnpm --filter @dp/api build` first).

Each console needs its own `.env` (server-side only):

```powershell
Copy-Item apps\admin-web\.env.example apps\admin-web\.env
```

```powershell
Copy-Item apps\merchant-web\.env.example apps\merchant-web\.env
```

Start the infrastructure and create the databases:

```powershell
pnpm infra:up
```

```powershell
pnpm db:migrate
```

```powershell
pnpm db:migrate:test
```

Expected result: `docker compose ps` shows `postgres`, `redis` and `storage` (SeaweedFS, S3 on
port 8333) as **healthy** on `127.0.0.1`.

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

## Demo data (once)

All of these are idempotent and refuse to run in production.

1. **Reference data:** the Aden development market, city and delivery zone, with marked fixture
   prices (no accounts are created):

   ```powershell
   pnpm db:seed
   ```

2. **First administrator:** see [First administrator](#first-administrator-local) below.

3. **Demo restaurant:** a merchant with one branch open all day and a few dishes, so the customer
   app has something to order from. Needs the administrator:

   ```powershell
   pnpm --filter @dp/api build
   ```

   ```powershell
   pnpm --filter @dp/api demo:store
   ```

4. **Demo courier:** makes an existing account an approved courier. Register the account in the
   customer app first (with a verified phone), then use its phone number:

   ```powershell
   pnpm --filter @dp/api demo:courier -- --phone 771234567
   ```

   The account can then sign in to the courier app with the same phone and password.

## First administrator (local)

```powershell
$env:BOOTSTRAP_ADMIN_PASSWORD='choose a long passphrase'; pnpm --filter @dp/api build; pnpm --filter @dp/api admin:bootstrap -- --email you@example.test --name "Local Admin"; Remove-Item Env:BOOTSTRAP_ADMIN_PASSWORD
```

Then sign in to the admin console at `http://localhost:3002`. It asks you to set up two-factor
authentication with an authenticator app (Google Authenticator, Microsoft Authenticator…) the
first time.

## Start everything (every day)

Open five terminals in the repository root, one command each:

```powershell
pnpm infra:up
```

```powershell
pnpm dev
```

```powershell
pnpm dev:worker
```

```powershell
pnpm --filter @dp/admin-web dev
```

```powershell
pnpm --filter @dp/merchant-web dev
```

Check that it all answers:

| Check | Expected |
|---|---|
| `http://localhost:3000/api/v1/health/live` in a browser | `{"success":true,"data":{"status":"ok"},…}` |
| `http://localhost:3000/api/v1/branding` | the Wassel names and colours |
| `http://localhost:3002/login` | the admin sign-in page, titled "إدارة وصّل" |
| `http://localhost:3001/login` | the merchant sign-in page, titled "وصّل للتجار" |

The API docs (Swagger) are at `http://localhost:3000/api/docs` when `SWAGGER_ENABLED=true` in
`.env`.

## Verification codes in development

To receive emails (codes, invitations, notices), set `SMTP_URL=smtp://127.0.0.1:1025` and
`EMAIL_FROM=no-reply@wassel.localhost` in `.env`, restart the worker and open the Mailpit inbox at
<http://127.0.0.1:8025>. Without them:

There is no SMS or email provider in development (`OTP_PROVIDER=dev`). The worker stores each code
in Redis for 10 minutes instead; codes never appear in logs. To see the codes waiting now (newest
challenges included), run this in PowerShell from the repository root while the worker runs:

```powershell
$pw = (Select-String -Path .env -Pattern '^REDIS_PASSWORD=(.*)$').Matches[0].Groups[1].Value; foreach ($k in (docker compose exec -T -e REDISCLI_AUTH=$pw redis redis-cli --scan --pattern 'dev:otp:*' | Where-Object { $_ })) { "$k  code=$(docker compose exec -T -e REDISCLI_AUTH=$pw redis redis-cli get $k)  seconds left=$(docker compose exec -T -e REDISCLI_AUTH=$pw redis redis-cli ttl $k)" }
```

The password is read from `.env` and passed to the container only; it is not printed. If several
codes are listed, use the one with the most seconds left (the newest).

## Stop

| Goal | How |
|---|---|
| Stop the API, worker or a console | Ctrl+C in its terminal |
| Stop the infrastructure (keeps data) | `pnpm infra:down` |

## Tests and checks

| Goal | Command |
|---|---|
| Lint, format, types | `pnpm lint`, `pnpm format:check`, `pnpm typecheck` |
| `schema.prisma` matches the migrations | `pnpm --filter @dp/api db:drift` (see [Schema drift](#schema-drift)) |
| API unit and HTTP tests | `pnpm test:unit`, `pnpm test:e2e` |
| API integration tests (real PostgreSQL, Redis, storage) | `pnpm test:integration` |
| Console unit tests | `pnpm --filter @dp/admin-web test`, `pnpm --filter @dp/merchant-web test` |
| Console browser tests (Playwright; builds the API first) | `pnpm --filter @dp/admin-web test:e2e`, `pnpm --filter @dp/merchant-web test:e2e` |
| Mobile analyzer and tests | `pnpm mobile:analyze`, `pnpm mobile:test` |
| After an API change | `pnpm openapi:export`, then `pnpm mobile:generate` for the Dart client |

Integration and browser tests share the test database and hold a lock: run one suite at a time.

## Reset the test database (destructive, test databases only)

Integration and browser runs leave rows behind (markets, accounts, orders, audit and ledger rows),
so the test database only grows and whole-table work such as the retention report gets slower.

```powershell
pnpm --filter @dp/api db:test:reset
```

It drops the database named in `.env.test`, creates it again with the same owner and applies every
migration (`ENV_FILE` selects another env file). Rows in append-only tables cannot be deleted, so
recreating is the only way to clear them. It refuses when `NODE_ENV` is `production`, when a
database name does not contain `_test`, when the two URLs name different databases, and while an
integration run is using that database. Redis and file storage are not touched.

An integration run prints a warning with this command once the database passes 200 MB
(`TEST_DB_WARN_MB` changes the threshold). Nothing is ever deleted automatically.

## Schema drift

`pnpm --filter @dp/api db:drift` replays every migration into a throwaway shadow database
(`<database>_drift_shadow_<pid>`, created and dropped by the script) and compares the result with
`schema.prisma`. It never reads or changes the database in `.env`; it only needs that server and a
role with `CREATEDB` (`MIGRATION_DATABASE_URL`). CI runs it on every change.

Run it after editing the schema or writing a migration. A failure prints the SQL that
`prisma migrate dev` would generate next. The migrations are what production has, so normally fix
`schema.prisma` (a missing relation, a `map:` name, a `dbgenerated(…)` default) until the output is
empty. There is no ignore list: Prisma already leaves out what it cannot express (CHECK
constraints, triggers, partial and expression indexes).

## Upgrading an existing local volume (sessions 1–2 → 3)

The init script runs only when the Docker volume is first created. Volumes created before session 2 lack the restricted runtime role (ADR-0007). Create it once, then copy the new `.env.example` and `.env.test.example` values (`DATABASE_URL` now uses `dp_app`, `MIGRATION_DATABASE_URL` uses `dp`, and there are new identity variables):

```powershell
docker compose exec -T postgres psql -U dp -d delivery -c "CREATE ROLE app_runtime NOLOGIN; CREATE ROLE dp_app LOGIN PASSWORD 'change-me-local-app-only' IN ROLE app_runtime;"
```

## Reset local data (destructive, local only)

`pnpm infra:reset` removes the Docker volumes, which deletes **all local PostgreSQL, Redis and file storage data**. After a reset, run `pnpm infra:up`, `pnpm db:migrate`, `pnpm db:migrate:test`, the storage setup and the demo data again. Never run this against a shared environment.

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
| A console page shows an error right after starting | The API is not up yet; wait until `http://localhost:3000/api/v1/health/live` answers, then reload. |
| No verification code arrives | The worker is not running (`pnpm dev:worker`). Codes are in Redis, not SMS: see [Verification codes](#verification-codes-in-development). |
| Uploads fail in a console | Run `pnpm --filter @dp/api storage:setup` (buckets and browser upload rules). `CORS_ORIGINS` in `.env` must list the console's address. |
| Ports 3000–3002 already in use | An earlier API or console is still running. Stop it (Ctrl+C), or find it with `Get-NetTCPConnection -LocalPort 3000`. |
