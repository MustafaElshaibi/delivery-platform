# ADR-0052: A small monitoring stack on the server, with alerts by email

- **Status:** Accepted, T-OPS-002 (the owner chose monitoring with email alerts, 2026-12-26). Extends [ADR-0030](0030-observability.md). Answers the alert channel of D-061e.
- **Date:** 2026-12-27

## Context

Alert rules, their tests and a dashboard existed as files (session 54), but nothing ran them and nobody was told. The staging server has 2 vCPU and 7.6 GB, shared with other projects. No hosted monitoring service is chosen (D-026).

## Decision

`deploy/compose.monitoring.yaml`, optional: OpenTelemetry Collector, Prometheus, Alertmanager, and four exporters (public addresses, server, PostgreSQL, Redis). It works with the existing rules, costs no money and sends nothing to a new company: the emails go through the provider the owner already uses.

- **Private:** no published port. The emails carry an alert name, a site address or a queue name, never personal data.
- **Least privilege:** a PostgreSQL login with `pg_monitor` only, and a Redis login that may run `INFO` and `PING` only, which exists only when its password is set. No Linux capabilities. One secrets file per container. A separate SMTP key.
- **Templates:** Prometheus and Alertmanager read no environment variables, so a short start script fills in the domains and addresses, checks the result with `promtool` or `amtool`, and refuses to start on a missing value. The SMTP password goes to a separate file.
- **Muting by name** (`ALERT_MUTED`), because staging always holds outgoing money (ADR-0043). A muted alert stays visible in Alertmanager.
- **No Grafana.** Emails were asked for, and it would be one more login and about 200 MB. The dashboard file stays for later.

## Limits

- It runs on the server it watches, so it cannot report that server's death: D-170.
- Logs are still not collected or searched centrally (rest of D-061e).
- The exporter of the server's disk and memory mounts the root file system read-only.
- Topology A only.
