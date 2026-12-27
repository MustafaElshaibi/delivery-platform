# Runbook: alerts (T-OPS-002)

One section per alert family in [`deploy/monitoring/alerts.yml`](../../deploy/monitoring/alerts.yml). Every threshold there is a **proposal**. With [monitoring](monitoring.md) set up they arrive by email; without it nothing reaches a person by itself. Commands run in `deploy/` on the server, with the Compose files of [deploy-vps.md](deploy-vps.md).

Severity: `critical` is acted on now; `warning` in working hours. Never paste tokens, phone numbers or addresses into a ticket.

## API down or not ready

First: `docker compose ps`, then `docker compose logs --since 15m api proxy`.

- `/api/v1/health/live` fails: the process or the proxy is down. Restart the failed container; if it loops, read its first error (often a setting refused at start).
- Live passes, `/api/v1/health/ready` fails: the response names `database` or `redis`. Go to [PostgreSQL](#postgresql) or [Redis](#redis).
- `PublicProbesMissing`: the monitoring itself is broken; the API may be fine.

## Console down

First: `docker compose ps`, then the log of `admin-web` or `merchant-web` (the `instance` label names the site) and of `proxy`. If the API is down too, start there. If only one console fails, restart that container.

## API 5xx ratio

First: group `http_server_request_duration_seconds_count` with a 5xx status by `http_route`, then search the API log for `Unhandled error` (it carries `requestId`). If it began with a release, roll back ([deploy-vps §6](deploy-vps.md)).

## API latency

First: find the slow `http_route` on the dashboard. Then check the database pool (waiting requests) and query latency; a slow trace shows the slow span. The 300 ms and 600 ms limits come from NFR-11, which is not yet confirmed.

## Unexpected errors

First: the `source` label says where (`http`, `job`, `worker-loop`, `process`). Search that process's log at level `error`.

## Refused access spike

First: break `security_access_refused_total` down by `code` and `actor`, then read the `Access refused` log lines (`securityEvent: "access_refused"`).

- `anonymous` and `UNAUTHENTICATED` after a release: a broken client is likely.
- One signed-in `userId` with many 403 or 404 ownership refusals: probing. Suspend the account and keep the log lines.
- A flood from few addresses (proxy log): block them at the firewall.

## Refused webhooks

First: read the `reason` label. A signature reason usually means a wrong or rotated webhook secret; compare the provider's endpoint settings. Refused events are not stored, so ask the provider to send them again after the fix.

## Worker not reporting

First: `docker compose ps worker` and its log. Orders are still saved while it is down; notifications, dispatch and deadlines wait. If the worker is healthy, check `OTEL_ENABLED` and the collector. This alert also fires when telemetry is off.

## Queue age

First: read the worker log for that `queue`. Check Redis. Restarting the worker is safe: consumers de-duplicate ([outbox-and-queues.md](outbox-and-queues.md)).

## Failed jobs

First: list them with `GET /api/v1/admin/failed-jobs`, fix the cause, then retry one with `POST /api/v1/admin/failed-jobs/{jobId}/retry`. The alert stays while failed jobs remain.

## Outgoing money held

First: find the `cause`. Follow [procedure 14](support-procedures.md#14-outgoing-money-is-held). Never release a hold you do not understand; after a restore follow [backup-and-restore.md](backup-and-restore.md).

## Provider lookup inconclusive

First: the worker log has `REFUND_LOOKUP_INCONCLUSIVE` or `PAYOUT_LOOKUP_INCONCLUSIVE` with the id (once per process). Look it up in the provider's dashboard. The money stays held until the provider answers; do not send it outside the system ([ADR-0043](../adr/0043-outgoing-money-hold.md)).

## Payout cases

First: open the payout in the console and read its case, then follow [procedure 13](support-procedures.md#13-a-payout-in-doubt). Never execute a payout again because it looks stuck.

## Unassigned deliveries

First: `GET /api/v1/admin/deliveries/escalated` (or the console). Each shows why: `PAYOUT_NOT_CONFIGURED` needs a courier pay rule from Finance; otherwise assign a courier or cancel the order. `DispatchNotProgressing` means the search neither assigns nor escalates: check the `delivery-dispatch` queue.

## Monitoring itself

`MonitoringTargetDown`: one part does not answer, so its alerts are silent. The `job` label names it: `wassel` is `otel-collector`, the others are the exporters. Read its log. A refused login after a password change is the usual cause ([monitoring.md](monitoring.md)).

## Memory

First: `docker stats --no-stream` and `free -m`. Every container of ours has a limit; on a shared server another project may be the one that grew. Restart the container that grew, then find out why.

## Disk space

First: `df -h` and `docker system df`. Container logs are rotated; images of old releases can be pruned. Never delete PostgreSQL, WAL or Redis files by hand. A growing WAL directory usually means archiving fails ([backup age](#backup-age)).

What it looks like (`pnpm disk-full:drill`): with the data volume full, orders fail with server errors while readiness can stay healthy, because reads still work; with the WAL volume full PostgreSQL stops and readiness answers 503. Free or extend the volume; no order is left half written.

## PostgreSQL

First: `docker compose logs --since 15m postgres` and the disk. For connections, group `pg_stat_activity` by `application_name` and `state`; end a long transaction only when you know what it is.

## Redis

First: `docker compose logs --since 15m redis`. PostgreSQL stays the source of truth; the outbox drains when Redis returns. Memory is `noeviction`: a full Redis refuses writes, so look for large queues and failed sets.

## Backup age

First: `sh backup/run.sh check` in `deploy/`, and `/var/log/wassel-backup.log`. It says whether the database backup, WAL archive or file copy is stale; run `sh backup/run.sh db` or `storage` after fixing the cause ([backup-and-restore.md](backup-and-restore.md)). The metric is the time of the last **passing** check.

## Certificate expiry

First: `docker compose logs proxy` for ACME errors. Check that DNS points at the server and ports 80 and 443 are open. `docker compose restart proxy` retries renewal.
