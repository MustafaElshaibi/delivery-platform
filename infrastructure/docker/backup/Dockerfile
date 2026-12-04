# PostgreSQL/PostGIS with pgBackRest, for the data server (T-OPS-004, ADR-0024).
# Build context: this folder.
#   docker build -t wassel-postgres-backup:<sha> infrastructure/docker/backup
# pgBackRest runs inside the database container because archive_command runs there.
FROM postgis/postgis:18-3.6

ARG PGBACKREST_VERSION=2.60.1-1.pgdg13+1
RUN apt-get update \
 && apt-get install -y --no-install-recommends "pgbackrest=${PGBACKREST_VERSION}" ca-certificates \
 && rm -rf /var/lib/apt/lists/*

COPY --chmod=755 db-check.sh /usr/local/bin/wassel-backup-check
