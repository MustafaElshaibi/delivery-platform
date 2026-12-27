#!/bin/sh
# Entry point of the alertmanager container: fills alertmanager.yml from env/alertmanager.env and
# starts. The password goes to a file of its own that only this container's user can read.
set -eu
ALERT_MUTED=${ALERT_MUTED:-none}
ALERT_SMTP_REQUIRE_TLS=${ALERT_SMTP_REQUIRE_TLS:-true}
for name in ALERT_EMAIL_TO ALERT_EMAIL_FROM ALERT_SMTP_HOST ALERT_SMTP_PORT ALERT_SMTP_USERNAME \
  ALERT_SMTP_REQUIRE_TLS; do
  eval "value=\${$name:-}"
  case $value in
    '' | REPLACE | *[!A-Za-z0-9.@_+,-]*) echo "$name is missing or has a character not allowed here" >&2; exit 1 ;;
  esac
done
case $ALERT_MUTED in
  *[!A-Za-z,]*) echo 'ALERT_MUTED takes alert names separated by commas' >&2; exit 1 ;;
esac
case ${ALERT_SMTP_PASSWORD:-} in
  '' | REPLACE) echo 'ALERT_SMTP_PASSWORD is missing' >&2; exit 1 ;;
esac
umask 077
printf '%s' "$ALERT_SMTP_PASSWORD" >/tmp/smtp-password
unset ALERT_SMTP_PASSWORD
sed -e "s|__SMTP_HOST__|$ALERT_SMTP_HOST|g" -e "s|__SMTP_PORT__|$ALERT_SMTP_PORT|g" \
  -e "s|__SMTP_USERNAME__|$ALERT_SMTP_USERNAME|g" -e "s|__FROM__|$ALERT_EMAIL_FROM|g" \
  -e "s|__TO__|$ALERT_EMAIL_TO|g" -e "s|__REQUIRE_TLS__|$ALERT_SMTP_REQUIRE_TLS|g" \
  -e "s/__MUTED__/$(printf '%s' "$ALERT_MUTED" | tr ',' '|')/g" \
  /etc/wassel/alertmanager.yml >/tmp/alertmanager.yml
amtool check-config /tmp/alertmanager.yml
[ -z "${CHECK_ONLY:-}" ] || exit 0 # scripts/monitoring-check.mjs
exec alertmanager --config.file=/tmp/alertmanager.yml --storage.path=/alertmanager \
  --cluster.listen-address= --web.listen-address=:9093
