# Runbook: backups and restore (T-OPS-004)

Design: [ADR-0024](../adr/0024-backups-and-recovery.md). Targets (D-024): RPO 15 min, RTO 4 h. **They are not yet proven for production:** only a local drill has run.

All commands run in `deploy/` on the server.

## What is backed up

| Data | How | How often |
|---|---|---|
| PostgreSQL | pgBackRest: WAL as it fills (at most every 5 min) and a full base backup | Continuous; daily |
| Uploaded files (both buckets) | Encrypted rclone copy | Every 15 min |
| `.env` and `env/*.env` | Encrypted archive | Daily and after any change |
| Redis | Not backed up; rebuilt from PostgreSQL | – |

## Keep outside the servers

In the owner's secret store. Without them nothing can be restored:

- `PGBACKREST_REPO1_CIPHER_PASS` and `BACKUP_FILES_PASSPHRASE`;
- the off-site endpoint, bucket names and access keys;
- the git commit or image tags in use.

The off-site store must be on another server and account, with HTTPS. A copy on the same VPS is not disaster recovery.

## Set up (data server)

1. Build the image and set `BACKUP_POSTGRES_IMAGE` in `.env`:

   ```sh
   docker build -t wassel-postgres-backup:$SHA infrastructure/docker/backup   # repository root
   ```

2. Copy `env/backup-db.env.example` and `env/backup-files.env.example` without `.example`, fill them in, and `chmod 600 env/*.env`. Create the off-site buckets.
3. Restart PostgreSQL with archiving, create the stanza and take the first backups:

   ```sh
   docker compose -f compose.yaml -f compose.data.yaml -f compose.backup.yaml up -d postgres
   sh backup/run.sh init
   sh backup/run.sh db
   sh backup/run.sh storage
   sh backup/run.sh config
   sh backup/run.sh check
   ```

   Set `COMPOSE_FILE=compose.yaml:compose.data.yaml:compose.backup.yaml` in `.env`, so a plain `docker compose` command keeps the overlay.

   **From now on every `docker compose` command that touches PostgreSQL includes `-f compose.backup.yaml`.** Without it the container is recreated without archiving. `check` then fails.
4. Cron (the deploy user):

   ```cron
   */15 * * * * cd /srv/wassel/deploy && flock -n /tmp/wassel-storage.lock sh backup/run.sh storage >>/var/log/wassel-backup.log 2>&1
   10 1 * * *   cd /srv/wassel/deploy && sh backup/run.sh db      >>/var/log/wassel-backup.log 2>&1
   40 1 * * *   cd /srv/wassel/deploy && sh backup/run.sh config  >>/var/log/wassel-backup.log 2>&1
   */30 * * * * cd /srv/wassel/deploy && sh backup/run.sh check   >>/var/log/wassel-backup.log 2>&1
   ```

   A failing `check` must reach a person. Alert delivery is not built (T-OPS-002).

**Topology B:** on the data server set `COMPOSE_ARGS="-f compose.data.yaml -f compose.data.expose.yaml -f compose.backup.yaml -f compose.backup-files.yaml"` for `run.sh`. On the application server run `config` with `COMPOSE_ARGS="-f compose.yaml -f compose.backup-files.yaml"` and its own `BACKUP_HOST_LABEL`.

## Before any restore: stop the old database

If the old server still runs (a bad migration, deleted data), stop the worker, the API and then PostgreSQL there before restoring anything, and keep it stopped. **Two clusters must never archive into the same stanza.**

```sh
docker compose -f compose.yaml -f compose.data.yaml -f compose.backup.yaml stop worker api postgres
```

To restore on that same server, keep a copy of the volume if space allows, then use step 3 below with `--delta` added to `pgbackrest restore` (it reuses the existing files). This in-place variant has not been drilled.

## Restore to a new server

Note the start time. Choose the target time in UTC: just before the damage, or leave out `--type=time` and `--target` to recover everything archived.

1. Prepare the server as in [`deploy-vps.md`](deploy-vps.md), and load or build the same images.
2. Recreate `env/backup-files.env` from the secret store (with the lost server’s `BACKUP_HOST_LABEL`), then fetch the settings. Plain `docker run` is used because Compose cannot load before the settings exist:

   ```sh
   docker run --rm -i --env-file env/backup-files.env -v "$PWD/backup/files.sh:/files.sh:ro" --entrypoint /bin/sh rclone/rclone:1.76.0 /files.sh config-fetch > config.tar
   tar -xf config.tar
   ```

3. Restore PostgreSQL into an **empty** volume:

   ```sh
   F="-f compose.yaml -f compose.data.yaml -f compose.backup.yaml -f compose.backup-files.yaml"
   docker compose $F run --rm --no-deps --user root --entrypoint sh postgres -ec 'install -d -o postgres -g postgres -m 700 "$PGBACKREST_PG1_PATH"; gosu postgres pgbackrest restore --type=time "--target=2026-01-01 12:00:00+00" --target-action=promote'
   docker compose $F up -d postgres redis storage
   ```

   Wait until `SELECT pg_is_in_recovery();` returns `f`. Redis must start **empty**.
4. Restore files:

   ```sh
   docker compose $F run --rm api node dist/cli/storage-setup.js
   docker compose $F run --rm -T --no-deps backup-files storage-restore
   ```

   Files can be newer or older than the database by up to the copy interval. A `READY` row in `stored_files` without its object is a lost upload: list them and tell the owners.
5. **Do not start the worker yet.** Start the API and proxy only if reads are needed, and keep users out until step 6 is done:

   ```sh
   docker compose $F up -d api
   ```

6. **Reconcile before the worker starts.** The restored database does not know what happened after the target time. Rows that look unsent may already have been sent, and the relay would send them again.

   ```sql
   -- Park every event that is not confirmed as processed.
   UPDATE outbox_messages
      SET status = 'FAILED', last_error = 'parked after restore', locked_until = NULL, lease_token = NULL
    WHERE processed_at IS NULL AND status IN ('PENDING', 'DISPATCHED');
   SELECT id, event_type, aggregate_type, aggregate_id, created_at
     FROM outbox_messages WHERE last_error = 'parked after restore' ORDER BY created_at;
   ```

   Requeue only events that must still happen ([`outbox-and-queues.md`](outbox-and-queues.md)).

   **Money:** the platform is cash-first (D-018a) and calls no payment or payout provider today. The ledger rejects a repeated source id. Still compare courier cash handovers, deliveries and orders between the target time and the failure with what couriers and merchants report, because those records are lost. Before online payments go live, this step must add reconciliation with the provider.
7. Start everything, take a new base backup and run the checks:

   ```sh
   docker compose $F up -d
   sh backup/run.sh db
   sh backup/run.sh check
   ```

8. Record the duration, the target time, what was lost and who verified it. Rotate any secret that the incident may have exposed.

## Drill

Monthly, and after changing the backup setup:

```sh
docker build -t wassel-postgres-backup:drill infrastructure/docker/backup
docker build -t wassel-api:drill -f apps/api/Dockerfile .
bash deploy/backup/drill.sh
```

It uses throwaway projects with no published ports, and a stand-in off-site store on the same machine. It proves the procedure, not disaster recovery. A production drill restores from the real off-site store onto a new server.
