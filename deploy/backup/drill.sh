#!/usr/bin/env bash
# Local restore drill (T-OPS-004). Run from the repository root:
#   bash deploy/backup/drill.sh
# Needs the images:
#   docker build -t wassel-postgres-backup:drill infrastructure/docker/backup
#   docker build -t wassel-api:drill -f apps/api/Dockerfile .
# Everything runs in throwaway Compose projects (drill-src, drill-dst) with fresh volumes and no
# published ports. A separate SeaweedFS over HTTPS stands in for the off-site store. It is on the
# same machine, so this proves the procedure, NOT disaster recovery or the production RPO/RTO.
set -euo pipefail
export MSYS_NO_PATHCONV=1

root=$(pwd)
work="$root/.drill"
rm -rf "$work" && mkdir -p "$work/certs" "$work/env" "$work/postgres" "$work/backup"
if command -v cygpath >/dev/null; then root=$(cygpath -m "$root"); work=$(cygpath -m "$work"); fi

offsite=drill-offsite
api_image=${DRILL_API_IMAGE:-wassel-api:drill}
rclone_image=rclone/rclone:1.76.0
files_override="-f compose.data.yaml -f compose.backup.yaml -f compose.backup-files.yaml -f drill.yaml"

say() { printf '\n== %s\n' "$*"; }
die() { echo "DRILL FAILED: $*" >&2; exit 1; }
src() { (cd "$work" && docker compose -p drill-src $files_override "$@"); }
dst() { (cd "$work" && docker compose -p drill-dst $files_override "$@"); }
run_sh() { COMPOSE_ARGS="-p drill-src $files_override" sh "$work/backup/run.sh" "$@"; }

cleanup() {
  code=$?
  set +e
  if [ "$code" -ne 0 ]; then
    dst logs --tail 30 postgres 2>/dev/null
    docker inspect -f 'off-site: {{.State.Status}} exit={{.State.ExitCode}} oom={{.State.OOMKilled}}' $offsite
    docker logs --tail 20 $offsite 2>&1
  fi
  docker rm -fv drill-api $offsite >/dev/null 2>&1
  src down -v >/dev/null 2>&1
  dst down -v >/dev/null 2>&1
  docker network rm $offsite >/dev/null 2>&1
  rm -rf "$work"
  exit "$code"
}
trap cleanup EXIT

say "Prepare configuration (generated secrets, discarded afterwards)"
secret() { openssl rand -hex 24; }
db_owner_pw=$(secret) db_app_pw=$(secret) redis_pw=$(secret)
s_key=$(secret) s_secret=$(secret) o_key=$(secret) o_secret=$(secret)
cipher=$(secret) passphrase=$(secret)
setup_key=$(secret) setup_secret=$(secret)

cp deploy/compose.data.yaml deploy/compose.backup.yaml deploy/compose.backup-files.yaml "$work/"
cp deploy/postgres -r "$work/"
cp deploy/backup/run.sh deploy/backup/files.sh "$work/backup/"
printf 'BACKUP_POSTGRES_IMAGE=wassel-postgres-backup:drill\n' >"$work/.env"
cat >"$work/drill.yaml" <<YAML
services:
  postgres: { networks: [backend, offsite] }
  backup-files: { networks: [backend, offsite] }
networks:
  offsite: { external: true, name: $offsite }
YAML
sed -e "s/^POSTGRES_PASSWORD=.*/POSTGRES_PASSWORD=$db_owner_pw/" \
  -e "s/^POSTGRES_APP_PASSWORD=.*/POSTGRES_APP_PASSWORD=$db_app_pw/" \
  -e "s/^REDIS_PASSWORD=.*/REDIS_PASSWORD=$redis_pw/" \
  -e "s/^STORAGE_ACCESS_KEY=.*/STORAGE_ACCESS_KEY=$s_key/" \
  -e "s/^STORAGE_SECRET_KEY=.*/STORAGE_SECRET_KEY=$s_secret/" \
  -e "s/^STORAGE_SETUP_ACCESS_KEY=.*/STORAGE_SETUP_ACCESS_KEY=$setup_key/" \
  -e "s/^STORAGE_SETUP_SECRET_KEY=.*/STORAGE_SETUP_SECRET_KEY=$setup_secret/" \
  deploy/env/data.env.example >"$work/env/data.env"
{
  sed -e "s#^PGBACKREST_REPO1_S3_ENDPOINT=.*#PGBACKREST_REPO1_S3_ENDPOINT=offsite:8334#" \
    -e "s/^PGBACKREST_REPO1_S3_BUCKET=.*/PGBACKREST_REPO1_S3_BUCKET=db-backups/" \
    -e "s/^PGBACKREST_REPO1_S3_KEY=.*/PGBACKREST_REPO1_S3_KEY=$o_key/" \
    -e "s/^PGBACKREST_REPO1_S3_KEY_SECRET=.*/PGBACKREST_REPO1_S3_KEY_SECRET=$o_secret/" \
    -e "s/^PGBACKREST_REPO1_CIPHER_PASS=.*/PGBACKREST_REPO1_CIPHER_PASS=$cipher/" \
    deploy/env/backup-db.env.example
  # Self-signed certificate: drill only.
  echo 'PGBACKREST_REPO1_STORAGE_VERIFY_TLS=n'
} >"$work/env/backup-db.env"
{
  sed -e "s/^RCLONE_CONFIG_SRC_ACCESS_KEY_ID=.*/RCLONE_CONFIG_SRC_ACCESS_KEY_ID=$s_key/" \
    -e "s/^RCLONE_CONFIG_SRC_SECRET_ACCESS_KEY=.*/RCLONE_CONFIG_SRC_SECRET_ACCESS_KEY=$s_secret/" \
    -e "s#^RCLONE_CONFIG_OFF_ENDPOINT=.*#RCLONE_CONFIG_OFF_ENDPOINT=https://offsite:8334#" \
    -e "s/^RCLONE_CONFIG_OFF_ACCESS_KEY_ID=.*/RCLONE_CONFIG_OFF_ACCESS_KEY_ID=$o_key/" \
    -e "s/^RCLONE_CONFIG_OFF_SECRET_ACCESS_KEY=.*/RCLONE_CONFIG_OFF_SECRET_ACCESS_KEY=$o_secret/" \
    -e "s/^BACKUP_FILES_BUCKET=.*/BACKUP_FILES_BUCKET=file-backups/" \
    -e "s/^BACKUP_FILES_PASSPHRASE=.*/BACKUP_FILES_PASSPHRASE=$passphrase/" \
    deploy/env/backup-files.env.example
  echo 'RCLONE_NO_CHECK_CERTIFICATE=true'
} >"$work/env/backup-files.env"
{
  echo "DATABASE_URL=postgresql://dp_app:$db_app_pw@postgres:5432/wassel?schema=public"
  echo "REDIS_URL=redis://:$redis_pw@redis:6379/0"
  docker run --rm "$api_image" node dist/cli/generate-secrets.js | grep -E '^[A-Z_]+='
  cat <<ENV
NODE_ENV=production
APP_PORT=3000
OTP_PROVIDER=disabled
ADMIN_MFA_REQUIRED=true
MERCHANT_OWNER_MFA_REQUIRED=true
SWAGGER_ENABLED=false
DEFAULT_PHONE_REGION=YE
CORS_ORIGINS=https://admin.example.test
STORAGE_ENDPOINT=http://storage:8333
STORAGE_PUBLIC_URL=https://files.example.test
STORAGE_ACCESS_KEY=$s_key
STORAGE_SECRET_KEY=$s_secret
STORAGE_PUBLIC_BUCKET=wassel-public
STORAGE_PRIVATE_BUCKET=wassel-private
ENV
} >"$work/env/api.env"

say "Start the off-site stand-in (HTTPS S3)"
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=offsite \
  -addext subjectAltName=DNS:offsite -keyout "$work/certs/key.pem" -out "$work/certs/cert.pem" 2>/dev/null
printf '{"identities":[{"name":"b","credentials":[{"accessKey":"%s","secretKey":"%s"}],"actions":["Admin"]}]}' \
  "$o_key" "$o_secret" >"$work/certs/s3.json"
docker network create $offsite >/dev/null
docker run -d --name $offsite --network $offsite --network-alias offsite -v "$work/certs:/certs:ro" \
  --entrypoint weed chrislusf/seaweedfs:4.55 server -dir=/data -s3 -s3.port=8333 -s3.port.https=8334 \
  -s3.cert.file=/certs/cert.pem -s3.key.file=/certs/key.pem -s3.config=/certs/s3.json \
  -ip=127.0.0.1 -ip.bind=0.0.0.0 -master.volumeSizeLimitMB=64 -volume.max=0 >/dev/null
off_rclone() {
  docker run --rm --network $offsite --env-file "$work/env/backup-files.env" "$rclone_image" "$@"
}
for i in $(seq 1 30); do
  off_rclone mkdir off:db-backups >/dev/null 2>&1 && off_rclone mkdir off:file-backups >/dev/null 2>&1 && break
  [ "$i" = 30 ] && die "off-site store did not start"
  sleep 2
done

say "Start the source deployment and apply the migrations"
src up -d --wait postgres redis storage >/dev/null
psql_in() { # psql_in <src|dst> [psql args]; SQL on standard input
  side=$1; shift
  "$side" exec -T postgres psql -X -q -v ON_ERROR_STOP=1 -U wassel_owner -d wassel "$@"
}
for migration in apps/api/prisma/migrations/*/migration.sql; do
  psql_in src <"$migration" >/dev/null || die "migration $migration"
done

api_run() { # api_run <project> <command...>
  project=$1; shift
  docker run --rm --network "${project}_backend" --env-file "$work/env/api.env" "$api_image" "$@"
}
storage_setup() { # storage_setup <project>; the storage administration login, as env/storage-setup.env
  docker run --rm --network "$1_backend" --env-file "$work/env/api.env" \
    -e "STORAGE_ACCESS_KEY=$setup_key" -e "STORAGE_SECRET_KEY=$setup_secret" \
    "$api_image" node dist/cli/storage-setup.js
}
storage_setup drill-src >/dev/null

say "Seed marker data: rows, an outbox row and two stored files"
src_rclone() {
  docker run --rm -i --network drill-src_backend --env-file "$work/env/backup-files.env" "$rclone_image" "$@"
}
add_file() { # add_file <purpose> <public true|false> <bucket> <id>
  key="drill/$4.png"
  body="drill object $4"
  printf '%s' "$body" | src_rclone rcat "src:$3/$key"
  sha=$(printf '%s' "$body" | sha256sum | cut -d' ' -f1)
  psql_in src <<SQL
INSERT INTO stored_files (id, purpose, is_public, status, object_key, content_type, size_bytes, sha256,
  owner_id, created_by_id, upload_expires_at, completed_at, updated_at)
VALUES ('$4', '$1', $2, 'READY', '$key', 'image/png', ${#body}, '$sha',
  '$4', '$4', now() + interval '1 hour', now(), now());
SQL
}
add_file BRANDING_ASSET true wassel-public 11111111-1111-4111-8111-111111111111
add_file COURIER_DOCUMENT false wassel-private 22222222-2222-4222-8222-222222222222
psql_in src <<'SQL'
CREATE TABLE drill_rows (id int PRIMARY KEY, label text NOT NULL, filler text NOT NULL);
INSERT INTO drill_rows SELECT g, 'base', repeat(md5(g::text), 20) FROM generate_series(1, 100000) g;
INSERT INTO outbox_messages (id, event_type, aggregate_type, aggregate_id, payload)
VALUES (gen_random_uuid(), 'drill.event', 'drill', gen_random_uuid(), '{}');
SQL

say "Back up: stanza, base backup, files, settings"
run_sh init >/dev/null
run_sh db >/dev/null
run_sh storage
run_sh config
run_sh check

say "The checks must fail when a backup is stale"
if src exec -T --user postgres -e MAX_BACKUP_AGE_HOURS=0 postgres wassel-backup-check >/dev/null 2>&1; then
  die "database check passed with a stale backup"
fi
if src run --rm -T --no-deps -e MAX_STORAGE_AGE_MINUTES=0 backup-files storage-check >/dev/null 2>&1; then
  die "storage check passed with a stale copy"
fi
echo "both failed as expected"

# Per-table row count and content hash of every table in the public schema.
fingerprint() { # fingerprint <src|dst>
  psql_in "$1" -tA <<'SQL'
SELECT format('SELECT %L, count(*), md5(coalesce(string_agg(t::text, %L ORDER BY t::text), %L)) FROM %I.%I t;',
  tablename, '|', '', schemaname, tablename)
FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename \gexec
SQL
}

say "Write after the base backup, pick the target time, then write more"
echo "INSERT INTO drill_rows VALUES (200001, 'before-target', 'x');" | psql_in src
fingerprint src >"$work/expected.txt"
sleep 2
target=$(echo "SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS.US') || '+00';" |
  psql_in src -tA | tr -d '\r')
sleep 2
echo "INSERT INTO drill_rows VALUES (200002, 'after-target', 'x');" | psql_in src
echo "SELECT pg_switch_wal();" | psql_in src >/dev/null
# `check` waits until WAL up to now is in the repository.
src exec -T --user postgres postgres pgbackrest --log-level-console=warn check
size=$(echo "SELECT pg_size_pretty(pg_database_size('wassel'));" | psql_in src -tA | tr -d '\r')
echo "target $target, database size $size"

say "Disaster: destroy the source server and all its volumes"
src down -v >/dev/null

started=$(date +%s)
say "Restore the settings archive"
# The runbook's command: plain docker, because Compose cannot load before the settings exist.
docker run --rm -i --network $offsite --env-file "$work/env/backup-files.env" \
  -v "$work/backup/files.sh:/files.sh:ro" --entrypoint /bin/sh "$rclone_image" /files.sh config-fetch >"$work/config.tar"
tar -tf - <"$work/config.tar" | grep -x 'env/api.env' >/dev/null || die "settings archive lacks env/api.env"

say "Restore PostgreSQL to the target time into a fresh volume"
dst run --rm -T --no-deps --user root --entrypoint sh -e "TARGET=$target" postgres -ec '
  install -d -o postgres -g postgres -m 700 "$PGBACKREST_PG1_PATH"
  gosu postgres pgbackrest restore --type=time "--target=$TARGET" --target-action=promote
' >/dev/null
dst up -d --wait postgres redis storage >/dev/null
for i in $(seq 1 60); do
  [ "$(echo 'SELECT pg_is_in_recovery();' | psql_in dst -tA 2>/dev/null | tr -d '\r')" = f ] && break
  [ "$i" = 60 ] && die "recovery did not finish"
  sleep 2
done

say "Restore files"
storage_setup drill-dst >/dev/null
dst run --rm -T --no-deps backup-files storage-restore

say "Start the API only (the worker stays stopped) and wait for readiness"
docker run -d --name drill-api --network drill-dst_backend --env-file "$work/env/api.env" "$api_image" >/dev/null
for i in $(seq 1 60); do
  docker exec drill-api node -e \
    "fetch('http://127.0.0.1:3000/api/v1/health/ready').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))" && break
  [ "$i" = 60 ] && { docker logs --tail 30 drill-api; die "API never became ready"; }
  sleep 2
done
elapsed=$(($(date +%s) - started))

say "Verify"
fingerprint dst >"$work/actual.txt"
diff "$work/expected.txt" "$work/actual.txt" || die "restored tables differ from the target time"
echo "tables identical: $(grep -c . "$work/actual.txt")"
markers=$(echo "SELECT string_agg(label, ',' ORDER BY id) FROM drill_rows WHERE id > 200000;" |
  psql_in dst -tA | tr -d '\r')
[ "$markers" = before-target ] || die "unexpected markers: $markers"
echo "marker before the target present, marker after it absent"

dst_rclone() {
  docker run --rm --network drill-dst_backend --env-file "$work/env/backup-files.env" "$rclone_image" "$@"
}
files=$(echo "SELECT CASE WHEN is_public THEN 'wassel-public' ELSE 'wassel-private' END, object_key, sha256,
  content_type FROM stored_files WHERE status = 'READY' ORDER BY object_key;" | psql_in dst -tA | tr -d '\r')
checked=0
while IFS='|' read -r bucket key sha type; do
  actual=$(dst_rclone cat "src:$bucket/$key" </dev/null | sha256sum | cut -d' ' -f1)
  [ "$actual" = "$sha" ] || die "object $bucket/$key is missing or differs"
  mime=$(dst_rclone lsf --format m "src:$bucket/$key" </dev/null | tr -d '\r')
  [ "$mime" = "$type" ] || die "object $bucket/$key has content type $mime, expected $type"
  checked=$((checked + 1))
done <<<"$files"
[ "$checked" = 2 ] || die "expected 2 stored files, checked $checked"
echo "READY files present with matching SHA-256 and content type: $checked"

# The runbook's own statement, run before any worker exists: nothing unconfirmed may stay sendable.
sed -n '/UPDATE outbox_messages/,/;/p' docs/runbooks/backup-and-restore.md | psql_in dst
sendable=$(echo "SELECT count(*) FROM outbox_messages WHERE processed_at IS NULL AND status <> 'FAILED';" |
  psql_in dst -tA | tr -d '\r')
parked=$(echo "SELECT count(*) FROM outbox_messages WHERE last_error = 'parked after restore';" |
  psql_in dst -tA | tr -d '\r')
[ "$sendable" = 0 ] && [ "$parked" = 1 ] || die "outbox: $sendable sendable, $parked parked"
echo "runbook outbox statement parked the unsent event"

printf '\nDRILL PASSED: restore start to API ready %ss, database %s\n' "$elapsed" "$size"
