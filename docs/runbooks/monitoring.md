# Runbook: monitoring with email alerts (T-OPS-002)

Design: [ADR-0052](../adr/0052-monitoring-stack.md). What each alert means and what to do first: [alerts.md](alerts.md). Commands run in `deploy/` on the server.

Seven small containers watch the platform and send an email when something is wrong, and another when it is solved. Together they used about 100 MB of memory in a trial; their limits add up to about 1.1 GB. They publish no port and never change data.

**What it cannot see:** its own server being down. Then no email arrives at all. Add a check from outside ([below](#a-check-from-outside)).

## Before you start

The owner prepares, and types directly into the file on the server (never into a chat or git):

- the address that receives the alerts;
- a sender address the email provider has verified;
- **a new SMTP key at the email provider, for alerts only.** It can then be revoked without stopping the application's own email.

## Set up

1. Copy the three templates and restrict them:

   ```sh
   for f in alertmanager postgres-exporter redis-exporter; do cp env/$f.env.example env/$f.env; done
   chmod 600 env/*.env
   mkdir -p monitoring-textfile
   ```

2. `env/postgres-exporter.env`: a random password of letters and digits (`openssl rand -hex 24`), and the database name in `DATA_SOURCE_URI` if it is not `wassel`.
3. `env/redis-exporter.env`: another random password. Put the same value in `env/data.env` as `REDIS_MONITOR_PASSWORD`.
4. `env/alertmanager.env`: the addresses and the SMTP key. Port 465 uses TLS from the start; 587 upgrades to TLS. On **staging** set `ALERT_MUTED=OutgoingMoneyHeld,BackupTooOld`: the first is always on there ([ADR-0043](../adr/0043-outgoing-money-hold.md)), the second until backups run. Remove `BackupTooOld` when they do. On production mute nothing.
5. `env/api.env`: `OTEL_ENABLED=true` and `OTEL_EXPORTER_OTLP_ENDPOINT=http://otel-collector:4318`.
6. Add `compose.monitoring.yaml` to `COMPOSE_FILE` in `.env` (or `-f compose.monitoring.yaml` to every command), then:

   ```sh
   docker compose config -q
   docker compose up -d --wait redis            # restarts once, for the new login
   sh monitoring/create-db-login.sh             # the login that reads database statistics
   docker compose up -d                         # monitoring, and the API and worker with telemetry
   ```

   Redis, the API and the worker restart once: do it when no order is active.

## Check

1. `docker compose ps`: all running. `docker compose logs alertmanager prometheus` shows no error.
2. Every target answers (`up` for each):

   ```sh
   docker compose exec prometheus promtool query instant http://127.0.0.1:9090 up
   ```

3. Active alerts. After 15 minutes there should be none you cannot explain:

   ```sh
   docker compose exec alertmanager amtool --alertmanager.url=http://127.0.0.1:9093 alert query
   ```

4. **Send a test email**, and ask the receiver whether it arrived (look in spam too):

   ```sh
   docker compose exec alertmanager amtool --alertmanager.url=http://127.0.0.1:9093 alert add \
     alertname=MonitoringTest severity=critical environment=staging \
     --annotation='summary="Test of the email alerts"' --annotation='first_step="Nothing to do"' \
     --annotation='runbook="docs/runbooks/monitoring.md"'
   ```

   It arrives within a minute. A "Solved" email follows about 5 to 10 minutes later.

An email that does not arrive is in `docker compose logs alertmanager`, with the provider's answer.

## Living with it

- A `CRITICAL` alert repeats every 4 hours while it lasts, a `WARNING` once a day. The thresholds are in `monitoring/alerts.yml` and are proposals until the pilot.
- **A release or planned restart** can raise alerts. Silence them first, for example for one hour:

  ```sh
  docker compose exec alertmanager amtool --alertmanager.url=http://127.0.0.1:9093 silence add 'alertname=~".+"' --duration=1h --comment='release' --author=ops
  ```

- **Graphs:** no dashboard server is started. `monitoring/grafana/wassel-overview.json` can be imported into a Grafana that reaches `prometheus:9090`.
- History: 15 days or 2 GB, whichever comes first. It is not backed up.
- **After changing** a file in `monitoring/` or `env/alertmanager.env`: `docker compose up -d --force-recreate prometheus alertmanager`.

## Switch it off

`docker compose stop otel-collector prometheus alertmanager blackbox-exporter node-exporter postgres-exporter redis-exporter`, and set `OTEL_ENABLED=false` in `env/api.env` and run `up -d api worker`. The application does not depend on any of them.

## A check from outside

Something that does not run on this server must notice when the server stops. On AWS the smallest choice is a CloudWatch alarm on the instance's `StatusCheckFailed` metric that sends an email through an SNS topic; it needs no new company. It sees a dead machine, not a broken website. An uptime service that opens the API's address every few minutes sees both. The choice is the owner's (D-170).

## Topology B

The exporters for the database, Redis and disk belong on the data server. The files are written for topology A; splitting them is not done.
