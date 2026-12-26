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
   docker compose -f compose.yaml -f compose.data.yaml -f compose.backup.yaml up -d --wait postgres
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

   A failing `check` must reach a person. Alert delivery is not chosen (D-061e). With monitoring ([deploy/monitoring](../../deploy/monitoring/README.md)), add `BACKUP_METRICS_DIR=<node exporter textfile directory>` before `sh backup/run.sh check` in the cron line.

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
   docker compose $F --profile storage-setup run --rm storage-setup
   docker compose $F run --rm -T --no-deps backup-files storage-restore
   ```

   Files can be newer or older than the database by up to the copy interval. A `READY` row in `stored_files` without its object is a lost upload: list them and tell the owners.
5. **Do not start the worker yet.** Start the API and proxy only if reads are needed, and keep users out until step 6 is done:

   ```sh
   docker compose $F up -d api
   ```

6. **Reconcile before the worker starts.** Refunds and payouts through a provider are now held by the system itself after a restore that changed the database identity ([ADR-0043](../adr/0043-outgoing-money-hold.md)). **It does not notice** a snapshot of the data directory started without recovery, or tables restored into the same database: after those, place a hold yourself first (`/finance/outgoing-money`, or `POST /admin/outgoing-money/holds`). The comparison below is still required. The restored database does not know what happened after the target time. Rows that look unsent may already have been sent, and the relay would send them again.

   ```sql
   -- Park every event that is not confirmed as processed.
   UPDATE outbox_messages
      SET status = 'FAILED', last_error = 'parked after restore', locked_until = NULL, lease_token = NULL
    WHERE processed_at IS NULL AND status IN ('PENDING', 'DISPATCHED');
   SELECT id, event_type, aggregate_type, aggregate_id, created_at
     FROM outbox_messages WHERE last_error = 'parked after restore' ORDER BY created_at;
   ```

   Requeue only events that must still happen ([`outbox-and-queues.md`](outbox-and-queues.md)).

   **A restore never re-executes a payment or a payout.** Never requeue a parked `refund.requested` or `payout.execute_requested` event before the comparison below.

   **Cash:** compare courier cash handovers, deliveries and orders between the target time and the failure with what couriers and merchants report, because those records are lost. The ledger rejects a repeated source id.

   **Payment or payout provider** (`PAYMENT_PROVIDER` or `PAYOUT_PROVIDER` other than `disabled`): parking the outbox is **not enough**. By its own sweeps the worker queues every `REQUESTED` provider refund again (and so calls the provider), closes unpaid online orders past their deadline and expires old proposals and payouts. So do 6a **before** the worker starts.

   **What the system does alone.** Before it sends a refund older than the provider's key window, or any provider payout, the worker asks the provider and records what it finds there instead of sending again. So a surviving row that was put back to an earlier state is not repeated. **The comparison below is still required** for rows the restore removed (the same money could be asked for again under a new id), for restored payouts that a person or a rule would close and replace instead of sending, and for manual and cash payments ([ADR-0043](../adr/0043-outgoing-money-hold.md)).

   6a. **Compare with the provider.** Open `/finance/outgoing-money`: it must say **held** (if it says open, place a hold now). In the provider's dashboard or reports, list everything from at least one day before the target time until now. List the restored rows:

   ```sql
   SELECT id, order_id, status, amount_minor, captured_minor, provider_payment_ref, updated_at
     FROM payment_attempts
    WHERE updated_at > :'since' OR status IN ('CREATED', 'REQUIRES_ACTION', 'PENDING', 'AUTHORIZED', 'UNKNOWN');
   SELECT id, order_id, status, amount_minor, provider_refund_ref, updated_at
     FROM refunds
    WHERE method = 'PROVIDER' AND (updated_at > :'since' OR status IN ('REQUESTED', 'PROCESSING', 'UNKNOWN'));
   SELECT id, party_type, party_id, method, status, amount_minor, provider_ref, external_reference, provider_call_at
     FROM settlement_payouts
    WHERE created_at > :'since' OR status IN ('PREPARED', 'APPROVED', 'PROCESSING', 'UNKNOWN');
   ```

   Run them in `psql` with `\set since '2026-01-01 00:00:00+00'`. Manual payouts are compared with the bank statement and office receipts instead of a provider.

   | What the provider or bank shows | What the restored database may show | Why it matters |
   |---|---|---|
   | A capture | No capture, or no such attempt or order | The customer paid. The order may be closed by the deadline sweep, or not exist |
   | A refund (match our refund id in the provider's metadata, or the key `refund:<id>`) | `REQUESTED`, or no row | It could be sent, proposed or approved a second time |
   | A payout (key `payout:<id>`, or the bank reference) | `APPROVED`, `PROCESSING`, or no row | It could be sent again, or the amount put on a new statement |

   **If anything differs, do not start the worker, and do not open the finance screens or refund routes to users.** The system has no tool that records an action the provider already took without the restored row behind it. A provider's protection against a repeated key is time-limited, so do not rely on it. The technical contact, Finance and the accountant decide how each difference is booked (reversing entries, never edits). Write down every difference in the incident record.

   Where nothing differs, the worker may start: provider reads by the reconciliation jobs do not send money. Then two Finance users release the hold: one proposes with what was compared, the date range and the result, another approves. Held refunds, and payouts whose send the hold stopped, are then queued by the worker. A payout whose execute event you parked in step 6 is not: requeue it, or use cancel-unsent. **Where anything differs, do not release.** This step has **not** been drilled: the drill uses no provider.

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
