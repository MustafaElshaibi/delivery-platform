#!/bin/sh
# Host entry point for backups (cron). Run from anywhere:
#   backup/run.sh init       once: create the pgBackRest stanza
#   backup/run.sh db         full base backup (daily)
#   backup/run.sh storage    copy uploaded files (every 15 minutes)
#   backup/run.sh config     copy the deployment settings (daily and after changes)
#   backup/run.sh check      exit non-zero when a backup is missing or stale (monitoring)
#                            BACKUP_METRICS_DIR=<dir>: also record a passing check there
# COMPOSE_ARGS selects the Compose files (default: topology A).
set -eu
cd "$(dirname "$0")/.."
args=${COMPOSE_ARGS:--f compose.yaml -f compose.data.yaml -f compose.backup.yaml -f compose.backup-files.yaml}

# shellcheck disable=SC2086 # the arguments are meant to split
dc() { docker compose $args "$@"; }
db() { dc exec -T --user postgres postgres "$@"; }
files() { dc run --rm -T --no-deps backup-files "$@"; }

case "${1:-}" in
  init) db pgbackrest stanza-create ;;
  db) db pgbackrest backup --type=full ;;
  storage) files storage ;;
  config) files config ;;
  check)
    status=0
    db wassel-backup-check || status=1
    files storage-check || status=1
    # For monitoring (deploy/monitoring): the time of the last passing check, in the node
    # exporter's textfile format. Written only when BACKUP_METRICS_DIR is set.
    if [ "$status" = 0 ] && [ -n "${BACKUP_METRICS_DIR:-}" ]; then
      out="$BACKUP_METRICS_DIR/wassel_backup.prom"
      echo "wassel_backup_last_successful_check_timestamp_seconds $(date +%s)" >"$out.tmp"
      mv "$out.tmp" "$out"
    fi
    exit $status
    ;;
  *)
    echo "usage: run.sh init|db|storage|config|check" >&2
    exit 2
    ;;
esac
