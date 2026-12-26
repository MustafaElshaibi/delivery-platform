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

## 2. Get the images (all from one git commit)

### Published images

The **Release images** workflow (`.github/workflows/release-images.yml`) runs on a tag `vX.Y.Z` or by hand. It pushes `api`, `api-migrate`, `admin-web` and `merchant-web` to `ghcr.io/<owner>/<repository>/`, tagged with the full commit id and the version, with provenance and an SBOM. The worker uses the `api` image. It does not run the tests: release a commit whose CI passed.

A version tag never moves. A manual run accepts a version only when the git tag of that name points at the commit being built. If the registry already has the version from this commit, nothing is pushed; from another commit, the run fails: publish a new version. (A commit tag alone can be pushed again by a later run, so deploy by digest.)

> The workflow has never run (GitHub Actions is blocked by billing on this repository).

- Each job's summary lists the image's digest. Put `…@sha256:…` in `.env`: a tag can be pushed again, a digest cannot change.
- The packages start private. The server needs `docker login ghcr.io` with a token that only reads packages; the owner creates it.

### Built by hand

From the repository root, tag with the commit:

```sh
SHA=$(git rev-parse --short HEAD)
docker build -f apps/api/Dockerfile -t wassel-api:$SHA .
docker build -f apps/api/Dockerfile --target migrate -t wassel-api-migrate:$SHA .
docker build -f infrastructure/docker/web/Dockerfile --build-arg APP=admin-web -t wassel-admin-web:$SHA .
docker build -f infrastructure/docker/web/Dockerfile --build-arg APP=merchant-web -t wassel-merchant-web:$SHA .
```

Move them to the server with `docker save | ssh … docker load`.

## 3. Configure

On the application VPS (and the data VPS for topology B), in `deploy/`:

1. `cp .env.example .env`, then set the domains, `TLS` (an email address), and the four images (tag or digest).
2. For each `env/<service>.env.example`, copy it to `env/<service>.env` and fill it in:
   - **secrets:** `docker run --rm wassel-api:$SHA node dist/cli/generate-secrets.js` for the JWT, OTP and MFA keys; `openssl rand -base64 32` for each console's `SESSION_SECRET` (different values); long random passwords for the database and Redis;
   - **addresses:** topology A uses the hosts `postgres` and `redis`; topology B uses the data VPS's private address in `DATABASE_URL`, `REDIS_URL` and `MIGRATION_DATABASE_URL`.
3. `chmod 600 env/*.env`. These files are git-ignored. Keep a copy in the secret store, and set up [backups](backup-and-restore.md).

## 4. Start

**Topology A (one VPS):**

```sh
docker compose -f compose.yaml -f compose.data.yaml up -d --wait postgres redis
docker compose -f compose.yaml -f compose.data.yaml --profile migrate run --rm migrate
docker compose -f compose.yaml -f compose.data.yaml up -d
```

**Topology B:**
1. On the data VPS: `DATA_BIND_IP` in `.env`, then

   ```sh
   docker compose -f compose.data.yaml -f compose.data.expose.yaml up -d --wait
   ```

2. On the application VPS, once the command above has returned:

   ```sh
   docker compose -f compose.yaml --profile migrate run --rm migrate
   docker compose -f compose.yaml up -d
   ```

`--wait` returns when the data services are healthy; do not run `migrate` before that. A first start of PostgreSQL runs its init scripts and takes longer. If `--wait` fails, read `docker compose … logs postgres` and run it again.

**Storage buckets** (first start, and after changing `CORS_ORIGINS`; idempotent):

```sh
docker compose -f compose.yaml [-f compose.data.yaml] --profile storage-setup run --rm storage-setup
```

It uses its own storage login, in `env/storage-setup.env`. The application's login can only read, write and list the two buckets, and the application's Redis login has no administration commands. `sh deploy/check-data-services.sh` proves both on throwaway containers.

**A server set up before 2026-12-26** needs this once, after copying the new files:

1. In `env/data.env`, add `STORAGE_SETUP_ACCESS_KEY` and `STORAGE_SETUP_SECRET_KEY` (two new random values), and `STORAGE_PUBLIC_BUCKET` / `STORAGE_PRIVATE_BUCKET` if the buckets are not named `wassel-public` and `wassel-private`.
2. Copy `env/storage-setup.env.example` to `env/storage-setup.env`, put the same two values in it, and `chmod 600` it.
3. Start again with the usual `up -d` command. Redis and storage restart, so uploads and background work stop for some seconds. Stored files and queued work stay.
4. Check `GET /api/v1/admin/system/storage` and upload a picture.

If step 1 is left out, the applications keep working and only the bucket command is refused. A Redis password must not contain spaces. To administer Redis itself, for example to empty it after restoring a backup, stop it and work on its volume.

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

**Map tiles** (optional; the app works without a map): run `deploy/maps/build.sh` on the server, or elsewhere and copy the result into `deploy/map-tiles/`, then switch the tiles on in the admin Maps page: [maps.md](../maps.md). Routes and place search are two more optional containers (`compose.maps.yaml`, section 8 there).

## 5. Check

- **Containers:** `docker compose ps` shows every service healthy.
- **API:** `curl https://$API_DOMAIN/api/v1/health/ready` answers 200.
- **Consoles:** both sign-in pages load over HTTPS, and HTTP redirects to HTTPS. The API domain answers 403 over plain HTTP.
- **Data ports:** from another machine, 5432, 6379 and 8333 are unreachable on the public address.
- **Storage:** `GET https://$API_DOMAIN/api/v1/admin/system/storage` (staff with `audit.read`) reports `reachable: true`.

## 6. Release and rollback

> Rehearsed once on a development machine with `deploy/compose.yaml` and `compose.data.yaml`, locally built images, API and worker only (no proxy or consoles): previous release, then `migrate` and the new image, then the previous image again on the migrated database. Both came up healthy and ready. No encrypted value existed in that database.

**Release:**

1. Note the four image values now in `.env`: they are the way back.
2. Set the new values, then `docker compose … pull` (published images).
3. Run `migrate` first. Migrations are expand-only (plan §22.4), so the old version still runs.
4. Run `docker compose … up -d`. SIGTERM drains requests and jobs (30 s grace).

**Rollback:** put back the previous values of `API_IMAGE`, `ADMIN_WEB_IMAGE` and `MERCHANT_WEB_IMAGE`, and run `up -d` again. Keep the images on the server until the release is accepted.

- **A migration already applied stays applied.** Do not look for a down-migration and do not run an older `migrate` image to undo one: it only reports nothing to do. The old code runs on the new schema because a release only **expands** (new tables, new nullable or defaulted columns, wider constraints). Removing or narrowing anything (**contract**) ships in a later release, after no version you might return to uses it.
- **Data written by the new version must be readable by the old one.** A release that changes a stored format breaks this and says so in its notes. The first release with encryption key ids is one: see [key-rotation](key-rotation.md#upgrading-to-and-rolling-back-from-key-ids).
- If the old version cannot run safely, fix forward instead. A restore from backup loses everything written since and is a last resort ([backup-and-restore](backup-and-restore.md)).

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
- **Publishing** (T-OPS-003): the workflow exists but has never run; the backup database image is not published.
- **Capacity:** 4 vCPU / 8 GB is an evaluation point until load tests (T-OPS-007).
