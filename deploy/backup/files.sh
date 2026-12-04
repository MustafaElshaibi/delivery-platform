#!/bin/sh
# Runs inside the backup-files container (rclone). Everything written off-site goes through an
# encrypted ("crypt") remote, so names and contents are unreadable without the passphrase.
#   storage         copy both buckets; replaced and deleted objects are kept under history/
#   storage-check   fail when the last successful storage copy is too old
#   storage-restore copy the current files back (create the buckets first: storage-setup)
#   config          archive deploy/.env and deploy/env/
#   config-fetch    write the newest settings archive (tar) to standard output
set -eu
: "${BACKUP_FILES_BUCKET:?}" "${BACKUP_FILES_PASSPHRASE:?}"
export RCLONE_CONFIG_VAULT_TYPE=crypt
export RCLONE_CONFIG_VAULT_REMOTE="off:${BACKUP_FILES_BUCKET}/${BACKUP_FILES_PREFIX:-wassel}"
RCLONE_CONFIG_VAULT_PASSWORD=$(rclone obscure "$BACKUP_FILES_PASSPHRASE")
export RCLONE_CONFIG_VAULT_PASSWORD

public=${STORAGE_PUBLIC_BUCKET:-wassel-public}
private=${STORAGE_PRIVATE_BUCKET:-wassel-private}
stamp=$(date -u +%Y%m%dT%H%M%SZ)
host=${BACKUP_HOST_LABEL:-server}

case "${1:-}" in
  storage)
    for bucket in "$public" "$private"; do
      # pending/ holds unfinished uploads, which the worker deletes anyway (ADR-0022).
      rclone sync "src:$bucket" "vault:files/$bucket/current" --exclude 'pending/**' \
        --backup-dir "vault:files/$bucket/history/$stamp"
    done
    date +%s | rclone rcat vault:status/storage
    echo "storage backup done $stamp"
    ;;
  storage-check)
    last=$(rclone cat vault:status/storage) || { echo 'BACKUP CHECK FAILED: no storage copy' >&2; exit 1; }
    age=$((($(date +%s) - last) / 60))
    if [ "$age" -ge "${MAX_STORAGE_AGE_MINUTES:-60}" ]; then
      echo "BACKUP CHECK FAILED: the last storage copy is ${age} min old" >&2
      exit 1
    fi
    echo "storage backup OK: ${age} min old"
    ;;
  storage-restore)
    for bucket in "$public" "$private"; do
      rclone copy "vault:files/$bucket/current" "src:$bucket"
    done
    echo 'storage restore done'
    ;;
  config)
    tar -C /config -cf /tmp/config.tar .env env
    rclone copyto /tmp/config.tar "vault:config/$host/$stamp.tar"
    echo "settings backup done $stamp"
    ;;
  config-fetch)
    newest=$(rclone lsf "vault:config/$host" | sort | tail -n 1)
    [ -n "$newest" ] || { echo 'no settings archive found' >&2; exit 1; }
    rclone cat "vault:config/$host/$newest"
    ;;
  *)
    echo "usage: files.sh storage|storage-check|storage-restore|config|config-fetch" >&2
    exit 2
    ;;
esac
