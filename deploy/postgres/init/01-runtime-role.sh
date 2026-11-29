#!/bin/sh
# Production data VPS, first start of an empty volume only (T-OPS-010, ADR-0007).
# Creates the NOLOGIN group role that migrations grant table privileges to, and the restricted
# login the API and worker use. Migrations run as the owner ($POSTGRES_USER). Unlike the local
# development script, it creates no test database.
set -eu
: "${POSTGRES_APP_USER:?POSTGRES_APP_USER must be set in env/data.env}"
: "${POSTGRES_APP_PASSWORD:?POSTGRES_APP_PASSWORD must be set in env/data.env}"
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  -v app_user="$POSTGRES_APP_USER" -v app_password="$POSTGRES_APP_PASSWORD" <<'SQL'
SELECT 'CREATE ROLE app_runtime NOLOGIN'
 WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_runtime') \gexec
SELECT format('CREATE ROLE %I LOGIN PASSWORD %L IN ROLE app_runtime', :'app_user', :'app_password')
 WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'app_user') \gexec
SQL
