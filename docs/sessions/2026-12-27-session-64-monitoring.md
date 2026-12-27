# Session 64: monitoring with email alerts (2026-12-27)

The owner asked for monitoring with alerts by email. Built: `deploy/compose.monitoring.yaml`, its templates and start scripts, a database login and a Redis login that read statistics only, three new rules, the [runbook](../runbooks/monitoring.md) and [ADR-0052](../adr/0052-monitoring-stack.md).

## Checked

- `pnpm monitoring:check`: 48 rules, their cases, 31 dashboard queries, both start-up settings.
- A local trial: PostgreSQL, Redis and storage from `compose.data.yaml`, all seven containers, the real API and worker sending telemetry, and a test mailbox. All nine targets were up; every metric name the rules use was present, except counters that appear with their first event, certificates, and money cases and backups, of which there were none. Emails for a down API and console arrived about two minutes after the failure; a muted alert sent none. The monitoring login of Redis was refused `GET`, `SET`, `CONFIG` and `FLUSHALL`; the one of PostgreSQL could not create a table.

## Not checked

- A real email provider (port 465), real certificates and real public addresses: on staging.
- The server disk mount with `rslave`: this environment does not allow it, so the trial mounted the disk without it.
- The thresholds under real use.
