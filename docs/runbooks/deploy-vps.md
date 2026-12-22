# Runbook: deploy Wassel on a VPS (topologies A and B)

Design and reasons: [ADR-0021](../adr/0021-vps-deployment.md). Files: [`deploy/`](../../deploy).

> Nothing here has been run on a purchased server yet. The VPS provider, location and budget are an owner decision (D-026). Topology A was run end to end on a development machine (session 28); topology B was simulated on one machine with two Compose projects.

## 1. Server preparation (each VPS)

- Ubuntu LTS or Debian stable with security updates; Docker Engine and the Compose plugin from Docker's repository.
- **Firewall:** allow SSH, and 80/443 (TCP, and UDP 443) on the application VPS only.
- **Published Docker ports bypass ufw.** The data VPS must also filter in the `DOCKER-USER` chain. Example, allowing only the application VPS's private address:

  ```sh
  iptables -I DOCKER-USER -p tcp -m multiport --dports 5432,6379 ! -s 10.0.0.1 -j DROP
  ```

- **Topology B:** the two servers talk over a provider private network or a WireGuard tunnel. PostgreSQL and Redis traffic is not encrypted by this configuration.
- DNS: `API_DOMAIN`, `ADMIN_DOMAIN`, `MERCHANT_DOMAIN` and `FILES_DOMAIN` point at the application VPS before the first start, so Let's Encrypt can issue certificates.

## 2. Build the images (from one git commit)

From the repository root, tag with the commit:

```sh
SHA=$(git rev-parse --short HEAD)
docker build -f apps/api/Dockerfile -t wassel-api:$SHA .
docker build -f apps/api/Dockerfile --target migrate -t wassel-api-migrate:$SHA .
docker build -f infrastructure/docker/web/Dockerfile --build-arg APP=admin-web -t wassel-admin-web:$SHA .
docker build -f infrastructure/docker/web/Dockerfile --build-arg APP=merchant-web -t wassel-merchant-web:$SHA .
```

Move them to the server (`docker save | ssh … docker load`) or a private registry. CI publishing is T-OPS-003.

## 3. Configure

On the application VPS (and the data VPS for topology B), in `deploy/`:

1. `cp .env.example .env`, then set the domains, `TLS` (an email address), and the four image tags.
2. For each `env/<service>.env.example`, copy it to `env/<service>.env` and fill it in:
   - **secrets:** `docker run --rm wassel-api:$SHA node dist/cli/generate-secrets.js` for the JWT, OTP and MFA keys; `openssl rand -base64 32` for each console's `SESSION_SECRET` (different values); long random passwords for the database and Redis;
   - **addresses:** topology A uses the hosts `postgres` and `redis`; topology B uses the data VPS's private address in `DATABASE_URL`, `REDIS_URL` and `MIGRATION_DATABASE_URL`.
3. `chmod 600 env/*.env`. These files are git-ignored. Keep a copy in the secret store, and set up [backups](backup-and-restore.md).

## 4. Start

**Topology A (one VPS):**

```sh
docker compose -f compose.yaml -f compose.data.yaml up -d postgres redis
docker compose -f compose.yaml -f compose.data.yaml --profile migrate run --rm migrate
docker compose -f compose.yaml -f compose.data.yaml up -d
```

**Topology B:**
1. On the data VPS: `DATA_BIND_IP` in `.env`, then

   ```sh
   docker compose -f compose.data.yaml -f compose.data.expose.yaml up -d
   ```

2. On the application VPS:

   ```sh
   docker compose -f compose.yaml --profile migrate run --rm migrate
   docker compose -f compose.yaml up -d
   ```

**Storage buckets** (first start, and after changing `CORS_ORIGINS`; idempotent):

```sh
docker compose -f compose.yaml [-f compose.data.yaml] run --rm api node dist/cli/storage-setup.js
```

Topology B: the application VPS's `.env` also sets `STORAGE_UPSTREAM` to the data VPS's private address and port (`10.0.0.2:8333`), so Caddy can serve `files.<domain>`.

**First administrator** (once):

```sh
docker compose -f compose.yaml run --rm -e BOOTSTRAP_ADMIN_PASSWORD='<long passphrase>' api node dist/cli/bootstrap-admin.js --email <email> --name '<name>'
```

**Settlement schedule** (once, after the Aden market and its city exist). D-037's approved schedule: merchants and couriers weekly, cutoff Saturday 00:00 Asia/Aden, built 60 minutes later, no minimum. Nothing else sets it: without it a market has manual statement runs only.

```sh
# dry run: says what it would write
docker compose -f compose.yaml run --rm api node dist/cli/set-settlement-schedule.js --market aden-yer
docker compose -f compose.yaml run --rm api node dist/cli/set-settlement-schedule.js --market aden-yer --apply
```

It refuses a market that is not in YER or has a city outside Asia/Aden, and reports `kept` (changing nothing) for a schedule somebody already set for that market or the platform. The first statements cover up to the first Saturday 00:00 after it is applied. Payout methods (`settlement.payouts`) are a separate setting.

## 5. Check

- **Containers:** `docker compose ps` shows every service healthy.
- **API:** `curl https://$API_DOMAIN/api/v1/health/ready` answers 200.
- **Consoles:** both sign-in pages load over HTTPS, and HTTP redirects to HTTPS.
- **Data ports:** from another machine, 5432, 6379 and 8333 are unreachable on the public address.
- **Storage:** `GET https://$API_DOMAIN/api/v1/admin/system/storage` (staff with `audit.read`) reports `reachable: true`.

## 6. Release and rollback

1. Build images for the new commit and set the new tags in `.env`.
2. Run `migrate` first. Migrations are expand-only (plan §22.4), so the old version still runs.
3. Run `docker compose … up -d`. Containers are replaced one by one; SIGTERM drains requests and jobs (30 s grace).
4. **Rollback:** put back the previous tags and run `up -d` again. No down-migration is needed.

### If a `CREATE INDEX CONCURRENTLY` migration fails

A migration that builds an index concurrently (one statement, so that writes are not blocked) can be stopped by a lock timeout, a lost connection or a full disk. It then leaves an **invalid** index behind, and `migrate` refuses to continue (`P3009`, naming the failed migration). Running `migrate` again is not enough. The running application is unaffected.

Run the `docker compose` commands with the same `-f` files as in section 4 (topology B: `psql` on the data VPS with `-f compose.data.yaml`, `migrate` on the application VPS).

1. Fix the cause first: free disk space, or end the long-running transaction the build was waiting for.
2. Find the invalid index:

   ```sh
   docker compose -f compose.yaml -f compose.data.yaml exec postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SELECT n.nspname, c.relname FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE NOT i.indisvalid"'
   ```

   An index that is still being built is also listed as invalid: check that no `CREATE INDEX` is running (`SELECT pid, query FROM pg_stat_activity WHERE query ILIKE 'CREATE INDEX%'`). The name must be the one in the failed migration's `migration.sql`.

3. Drop it (replace `INDEX_NAME`):

   ```sh
   docker compose -f compose.yaml -f compose.data.yaml exec postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "DROP INDEX CONCURRENTLY IF EXISTS public.INDEX_NAME"'
   ```

4. Mark the migration rolled back (replace `MIGRATION_NAME` with the name `migrate` reported):

   ```sh
   docker compose -f compose.yaml -f compose.data.yaml --profile migrate run --rm migrate ./node_modules/.bin/prisma migrate resolve --rolled-back MIGRATION_NAME
   ```

5. Run `migrate` again, then repeat step 2: it must list nothing.

The retention indexes: `20270120100200_retention_notifications_index` (`notifications_retention_idx`), `20270120100300_retention_challenges_index` (`verification_challenges_retention_idx`), `20270120100400_retention_audit_index` (`audit_logs_retention_idx`).

## 7. Not covered yet

- **Backups** are set up separately: [`backup-and-restore.md`](backup-and-restore.md). With them on, add `-f compose.backup.yaml` to every `docker compose` command here that includes `compose.data.yaml`.
- **Monitoring and alerts:** optional files in [`deploy/monitoring/`](../../deploy/monitoring/README.md), not started by this deployment and not yet run; alert delivery is not chosen.
- **CI image publishing** (T-OPS-003).
- **Capacity:** 4 vCPU / 8 GB is an evaluation point until load tests (T-OPS-007).
