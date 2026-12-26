#!/bin/sh
# Starts Redis and object storage from compose.data.yaml with throwaway passwords, then proves
# what the application's logins can and cannot do (ASVS 13.2.2). Needs Docker; run from anywhere:
#   sh deploy/check-data-services.sh
# At the end it stops its containers and names what it leaves behind; it deletes nothing.
set -eu
cd "$(dirname "$0")"
work=$(mktemp -d)
project="data-check-$$"
secret() { od -An -N24 -tx1 /dev/urandom | tr -d ' \n'; }
redis_pw=$(secret) app_key=$(secret) app_secret=$(secret) setup_key=$(secret) setup_secret=$(secret)

mkdir -p "$work/env"
cp compose.data.yaml "$work/"
sed -e "s/^REDIS_PASSWORD=.*/REDIS_PASSWORD=$redis_pw/" \
  -e "s/^STORAGE_ACCESS_KEY=.*/STORAGE_ACCESS_KEY=$app_key/" \
  -e "s/^STORAGE_SECRET_KEY=.*/STORAGE_SECRET_KEY=$app_secret/" \
  -e "s/^STORAGE_SETUP_ACCESS_KEY=.*/STORAGE_SETUP_ACCESS_KEY=$setup_key/" \
  -e "s/^STORAGE_SETUP_SECRET_KEY=.*/STORAGE_SETUP_SECRET_KEY=$setup_secret/" \
  env/data.env.example >"$work/env/data.env"
dc() { docker compose -p "$project" -f "$work/compose.data.yaml" "$@"; }
finish() {
  dc stop >/dev/null 2>&1 || true
  echo "stopped; left behind: Compose project $project and $work"
}
trap finish EXIT

failed=0
expect() { # expect <ok|refused> <what> <command...>
  want=$1 what=$2
  shift 2
  if "$@" >"$work/out" 2>&1; then got=ok; else got=refused; fi
  if [ "$got" = "$want" ]; then
    echo "pass: $what ($got)"
  else
    echo "FAIL: $what: expected $want, got $got" >&2
    head -c 400 "$work/out" >&2
    failed=1
  fi
}

dc up -d --wait redis storage >/dev/null

# -e: an error reply gives a non-zero exit status.
r() { dc exec -T -e "REDISCLI_AUTH=$redis_pw" redis redis-cli -e "$@"; }
expect ok 'redis: write a key' r SET check 1
expect ok 'redis: run a script' r EVAL "return redis.call('GET', KEYS[1])" 1 check
expect ok 'redis: INFO, which BullMQ reads' r INFO server
expect refused 'redis: no password' dc exec -T redis redis-cli -e GET check
expect refused 'redis: empty the database' r FLUSHALL
expect refused 'redis: change settings' r CONFIG SET maxmemory-policy allkeys-lru
expect refused 'redis: read the logins' r ACL LIST
expect refused 'redis: copy the data elsewhere' r REPLICAOF 127.0.0.1 6380
expect refused 'redis: stop the server' r SHUTDOWN NOSAVE
expect ok 'redis: still up' r GET check

s3() { # s3 <key> <secret> <method> <path> [curl args]
  key=$1 pass=$2 method=$3 path=$4
  shift 4
  docker run --rm --network "${project}_backend" curlimages/curl:8.17.0 -sS --fail-with-body \
    --aws-sigv4 aws:amz:us-east-1:s3 --user "$key:$pass" -X "$method" "$@" "http://storage:8333$path"
}
app() { s3 "$app_key" "$app_secret" "$@"; }
setup() { s3 "$setup_key" "$setup_secret" "$@"; }
expect refused 'storage: app creates its bucket' app PUT /wassel-private
expect ok 'storage: setup creates the bucket' setup PUT /wassel-private
expect ok 'storage: setup creates another bucket' setup PUT /other
expect ok 'storage: app writes a file' app PUT /wassel-private/check.txt -d hello
expect ok 'storage: app reads it' app GET /wassel-private/check.txt
expect ok 'storage: app lists its bucket' app GET '/wassel-private?list-type=2'
expect refused 'storage: app writes to another bucket' app PUT /other/check.txt -d hello
expect refused 'storage: app lists another bucket' app GET '/other?list-type=2'
expect refused 'storage: app changes who may read a bucket' app PUT '/wassel-private?policy' \
  -d '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":"*","Action":["s3:GetObject"],"Resource":["arn:aws:s3:::wassel-private/*"]}]}'
expect refused 'storage: anonymous read of a private file' \
  docker run --rm --network "${project}_backend" curlimages/curl:8.17.0 -sS --fail-with-body \
  http://storage:8333/wassel-private/check.txt
expect ok 'storage: app deletes a file' app DELETE /wassel-private/check.txt
expect refused 'storage: app deletes a bucket' app DELETE /wassel-private

[ "$failed" = 0 ] || exit 1
echo 'data services: all checks passed'
