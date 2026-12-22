# Monitoring files (T-OPS-002)

Optional and portable. **Nothing in the default deployment starts them**, no monitoring product or alert channel is chosen (D-026, D-061e), and they have **not been run against a live system**: no Prometheus server, Grafana, collector or exporter has loaded them. `pnpm monitoring:check` (needs Docker; also in CI) runs `promtool` on the rules, on the cases of `alerts.test.yml` with made-up series, and on every dashboard query. A unit test checks that they parse and that every metric they use exists (`apps/api/src/platform/observability/monitoring-files.spec.ts`).

| File | Content |
|---|---|
| `alerts.yml` | Alert rules, `warning` and `critical`. **The one place for thresholds; all are proposals** |
| `alerts.test.yml` | `promtool test rules` cases: each rule firing, and what stays silent |
| `grafana/wassel-overview.json` | Dashboard: API, worker, money, dispatch |
| `collector.yaml` | OpenTelemetry Collector: receives the applications' OTLP and offers `/metrics` |
| `prometheus.example.yml` | Scrape jobs and rule file |

Each rule names its runbook and first step ([`docs/runbooks/alerts.md`](../../docs/runbooks/alerts.md)).

## What the rules need

1. **The applications:** `OTEL_ENABLED=true` and `OTEL_EXPORTER_OTLP_ENDPOINT=http://<collector>:4318` for the API and the worker ([observability.md](../../docs/observability.md)). Metric names are the Prometheus form of the OpenTelemetry names (dots become underscores, `_seconds` and `_total` are added), as the collector's Prometheus exporter does by default. `job` is `delivery-platform/delivery-api` or `.../delivery-worker`.
2. **Exporters**, each only for its rules: blackbox exporter (up, ready, certificates), node exporter (disk, backup age), postgres exporter, redis exporter. Without one, its rules stay silent, except `PublicProbesMissing` and `BackupTooOld`, which report the gap.
3. **Backup age:** set `BACKUP_METRICS_DIR` to the node exporter's textfile directory in the cron line of `backup/run.sh check` ([backup-and-restore.md](../../docs/runbooks/backup-and-restore.md)).

Keep every port private: metrics show business volumes.

## Gaps

- Alert delivery (who is told, and how) is not chosen.
- Email, SMS and push failure rates have no metric; failed jobs and unexpected errors cover them only in part.
- Failures to create or accept an order are seen only as 4xx/5xx by route; expired offers and reassignments have no counter.
- Rate-limit hits (429) and ownership refusals made inside a query are not counted ([observability.md](../../docs/observability.md)).
