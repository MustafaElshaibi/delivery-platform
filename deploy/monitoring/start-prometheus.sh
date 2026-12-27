#!/bin/sh
# Entry point of the prometheus container: fills prometheus.yml with the domains and starts.
set -eu
for name in API_DOMAIN ADMIN_DOMAIN MERCHANT_DOMAIN FILES_DOMAIN MONITORING_ENVIRONMENT; do
  eval "value=\${$name:-}"
  case $value in
    '' | *[!A-Za-z0-9.:-]*) echo "$name is missing or not a plain name" >&2; exit 1 ;;
  esac
done
sed -e "s|__API_DOMAIN__|$API_DOMAIN|g" -e "s|__ADMIN_DOMAIN__|$ADMIN_DOMAIN|g" \
  -e "s|__MERCHANT_DOMAIN__|$MERCHANT_DOMAIN|g" -e "s|__FILES_DOMAIN__|$FILES_DOMAIN|g" \
  -e "s|__ENVIRONMENT__|$MONITORING_ENVIRONMENT|g" \
  /etc/wassel/prometheus.yml >/tmp/prometheus.yml
promtool check config /tmp/prometheus.yml
[ -z "${CHECK_ONLY:-}" ] || exit 0 # scripts/monitoring-check.mjs
exec prometheus --config.file=/tmp/prometheus.yml --storage.tsdb.path=/prometheus \
  --storage.tsdb.retention.time=15d --storage.tsdb.retention.size=2GB
