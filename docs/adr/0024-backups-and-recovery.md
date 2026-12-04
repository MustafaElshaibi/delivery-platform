# ADR-0024: Backups with pgBackRest and encrypted rclone copies

- **Status:** Accepted for the tooling (session 31, T-OPS-004). The off-site provider is not chosen.
- **Decision source:** D-024 (RPO 15 min, RTO 4 h; PITR, encrypted off-site storage, object-storage and configuration backup, monitoring, drills). The decision text says "MinIO"; the platform's store is SeaweedFS (ADR-0022).

## Decision

1. **PostgreSQL: pgBackRest 2.60.1** (PGDG package, MIT), added to the PostGIS 18 image (`infrastructure/docker/backup`).
   - It runs inside the database container, so `archive_command` pushes each WAL segment straight off-site, with no staging copy on the same disk.
   - `archive_timeout=300` bounds the loss window in quiet periods.
   - Daily full backup, 14 kept. Any S3-compatible repository with path-style addressing, encrypted with AES-256.
   - **Maintenance risk:** the project was reported archived in April 2026 and revived in May. On 2026-12-04 the repository was not archived and had releases 2.59.3 to 2.60.1 since October. Review before upgrading PostgreSQL.
   - Not chosen: `pg_basebackup` with a hand-written archive script (retention, encryption, verification and S3 would be ours to write).
2. **Uploaded files and settings: rclone 1.76.0** through a `crypt` remote.
   - Both buckets are copied every 15 minutes. A replaced or deleted object moves to `history/<time>/`, so a wiped source does not wipe the copy.
   - `deploy/.env` and `deploy/env/` are archived to the same target.
3. **Redis is not backed up** (D-024, ADR-0005): the outbox and the sweepers rebuild job state.
4. **Passphrases** (`PGBACKREST_REPO1_CIPHER_PASS`, `BACKUP_FILES_PASSPHRASE`) and the off-site keys are kept outside the servers by the owner. The settings archive cannot hold the only copy of the key that opens it.
5. **Monitoring:** `backup/run.sh check` exits non-zero. Wiring it to alerts is T-OPS-002.

## Consequences

- The data server runs a locally built image (`BACKUP_POSTGRES_IMAGE`).
- When the off-site store is unreachable, PostgreSQL keeps WAL until it can archive it, and the disk fills. The check reports a segment waiting more than 10 minutes.
- Not done: automatic pruning of `history/` and old settings archives; a second repository; alert delivery; a drill against a real off-site provider.
