#!/bin/sh
# Runs once, when the local Docker volume is first created (see docs/runbooks/local-development.md
# for existing volumes).
#  - creates a separate database for automated tests so tests never touch development data;
#  - creates the restricted runtime login used by the API/worker (ADR-0007). Migrations keep using
#    the owner role ($POSTGRES_USER). Table privileges are granted by the migrations to the
#    NOLOGIN group role `app_runtime`; this login only becomes a member of it.
set -eu
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<SQL
CREATE DATABASE ${POSTGRES_DB}_test OWNER ${POSTGRES_USER};
DO \$\$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_runtime') THEN
    CREATE ROLE app_runtime NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${POSTGRES_APP_USER:-dp_app}') THEN
    CREATE ROLE ${POSTGRES_APP_USER:-dp_app} LOGIN PASSWORD '${POSTGRES_APP_PASSWORD}' IN ROLE app_runtime;
  END IF;
END
\$\$;
SQL
