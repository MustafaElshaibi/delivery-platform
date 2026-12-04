#!/bin/sh
# Database backup health (T-OPS-004). Run as the postgres user; exits non-zero on any problem.
#   - `pgbackrest check` forces a WAL switch and waits until it reaches the repository.
#   - No WAL segment may wait longer than MAX_WAL_WAIT_SECONDS to be archived.
#   - The newest base backup must be younger than MAX_BACKUP_AGE_HOURS.
set -eu
: "${PGBACKREST_STANZA:?}" "${PGBACKREST_PG1_USER:?}" "${PGBACKREST_PG1_DATABASE:?}"
max_age=${MAX_BACKUP_AGE_HOURS:-26}
max_wait=${MAX_WAL_WAIT_SECONDS:-600}

sql() {
  psql -XtA -v ON_ERROR_STOP=1 -U "$PGBACKREST_PG1_USER" -d "$PGBACKREST_PG1_DATABASE" "$@"
}
fail() {
  echo "BACKUP CHECK FAILED: $1" >&2
  exit 1
}

pgbackrest --log-level-console=warn check || fail "WAL cannot reach the repository"

waiting=$(echo "SELECT coalesce(extract(epoch FROM now() - min(modification))::bigint, 0)
  FROM pg_ls_archive_statusdir() WHERE name LIKE '%.ready'" | sql)
[ "$waiting" -le "$max_wait" ] || fail "a WAL segment has waited ${waiting}s to be archived"

info=$(pgbackrest info --output=json)
age=$(echo "SELECT coalesce((extract(epoch FROM now())::bigint
    - max((b -> 'timestamp' ->> 'stop')::bigint)) / 3600, -1)
  FROM json_array_elements(:'info'::json -> 0 -> 'backup') AS b" | sql -v info="$info")
[ "$age" -ge 0 ] || fail "no base backup exists"
[ "$age" -lt "$max_age" ] || fail "the newest base backup is ${age}h old"

echo "database backup OK: newest base backup ${age}h old, longest WAL wait ${waiting}s"
