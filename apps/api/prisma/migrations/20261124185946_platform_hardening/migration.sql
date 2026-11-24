-- AlterTable
ALTER TABLE "idempotency_records" ADD COLUMN     "lease_token" UUID NOT NULL DEFAULT gen_random_uuid();

-- AlterTable
ALTER TABLE "outbox_messages" ADD COLUMN     "aggregate_version" BIGINT,
ADD COLUMN     "lease_token" UUID,
ADD COLUMN     "processed_at" TIMESTAMPTZ(3),
ADD COLUMN     "redispatch_count" INTEGER NOT NULL DEFAULT 0;

-- ─── Hand-written SQL (ADR-0005 revision, ADR-0007) ─────────────────────────

-- Lost-job sweeper: dispatched rows whose consumer never confirmed processing.
CREATE INDEX "outbox_messages_unconfirmed_idx"
    ON "outbox_messages" ("dispatched_at")
    WHERE "status" = 'DISPATCHED' AND "processed_at" IS NULL;

ALTER TABLE "outbox_messages"
    ADD CONSTRAINT "outbox_messages_redispatch_count_check" CHECK ("redispatch_count" >= 0);

-- ── Audit log protection ────────────────────────────────────────────────────
-- Session 1 allowed DELETE whenever a session set `app.audit_retention_purge = 'on'`, which any
-- connection could do. Now:
--   * the runtime role (app_runtime) has only SELECT/INSERT on audit_logs (no UPDATE/DELETE/
--     TRUNCATE, cannot ALTER/DISABLE TRIGGER because it does not own the table);
--   * deletion is possible only through purge_audit_logs(), a SECURITY DEFINER function owned by
--     the migration role, which enforces a minimum retention floor.
CREATE OR REPLACE FUNCTION "audit_logs_guard"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'DELETE' AND current_setting('app.audit_purge_in_progress', true) = 'on' THEN
        RETURN OLD;
    END IF;
    RAISE EXCEPTION 'audit_logs is append-only (% not allowed)', TG_OP
        USING ERRCODE = 'insufficient_privilege';
END;
$$;

-- Safety floor only; the retention policy itself is decision D-023.
CREATE FUNCTION "purge_audit_logs"(cutoff timestamptz) RETURNS bigint
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = public, pg_temp
AS $$
DECLARE
    deleted bigint;
BEGIN
    IF cutoff > now() - interval '365 days' THEN
        RAISE EXCEPTION 'audit log retention floor is 365 days (cutoff %)', cutoff
            USING ERRCODE = 'insufficient_privilege';
    END IF;
    PERFORM set_config('app.audit_purge_in_progress', 'on', true);
    DELETE FROM audit_logs WHERE occurred_at < cutoff;
    GET DIAGNOSTICS deleted = ROW_COUNT;
    PERFORM set_config('app.audit_purge_in_progress', 'off', true);
    RETURN deleted;
END;
$$;

-- ── Runtime role ────────────────────────────────────────────────────────────
-- Migrations run as the owner/migration role. The API and worker connect with a separate LOGIN
-- role that is a member of app_runtime (created by provisioning, see docs/runbooks). Requires the
-- migration role to have CREATEROLE the first time (true for the local/CI superuser and the
-- managed-PostgreSQL admin user); otherwise provision app_runtime beforehand.
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_runtime') THEN
        CREATE ROLE app_runtime NOLOGIN;
    END IF;
END;
$$;

GRANT USAGE ON SCHEMA public TO app_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON "outbox_messages", "processed_messages", "idempotency_records" TO app_runtime;
GRANT SELECT, INSERT ON "audit_logs" TO app_runtime;
REVOKE ALL ON FUNCTION "purge_audit_logs"(timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION "purge_audit_logs"(timestamptz) TO app_runtime;

-- Future tables created by the migration role are readable/writable by the runtime role by
-- default. Append-only tables must REVOKE UPDATE/DELETE explicitly in their own migration.
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO app_runtime;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO app_runtime;
