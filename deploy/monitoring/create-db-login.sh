#!/bin/sh
# Creates or updates the login of the postgres exporter: `wassel_monitor` reads the server's
# statistics (pg_monitor) and none of the application's tables. Run in deploy/ on the data server,
# with the Compose files in COMPOSE_FILE or .env. The password comes from
# env/postgres-exporter.env and is passed through standard input, never on a command line.
set -eu
cd "$(dirname "$0")/.."
password=$(sed -n 's/^DATA_SOURCE_PASS=//p' env/postgres-exporter.env)
case $password in
  '' | REPLACE | *[!A-Za-z0-9]*) echo 'DATA_SOURCE_PASS must be set, letters and digits only' >&2; exit 1 ;;
esac
docker compose exec -T postgres sh -c 'psql -v ON_ERROR_STOP=1 -q -U "$POSTGRES_USER" -d "$POSTGRES_DB"' <<SQL
SET log_statement = 'none';
SET log_min_error_statement = 'panic';
DO \$\$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'wassel_monitor') THEN
    CREATE ROLE wassel_monitor LOGIN;
  END IF;
END \$\$;
ALTER ROLE wassel_monitor WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE CONNECTION LIMIT 5 PASSWORD '$password';
GRANT pg_monitor TO wassel_monitor;
SQL
echo 'wassel_monitor is ready.'
