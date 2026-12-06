-- Scheduled (future-dated) policy changes (T-CONFIG-004, ADR-0012). The table stays append-only:
-- a scheduled change is a revision with effective_from, a cancellation is a later revision that
-- names the one it cancels. Existing and immediate revisions keep effective_from NULL.
ALTER TABLE "policy_revisions"
    ADD COLUMN "effective_from" TIMESTAMPTZ(3),
    ADD COLUMN "cancels_revision" INTEGER;

CREATE UNIQUE INDEX "policy_revisions_key_scope_subject_id_cancels_revision_key"
    ON "policy_revisions"("key", "scope", "subject_id", "cancels_revision");

ALTER TABLE "policy_revisions"
    -- created_at is the database clock: nothing can be backdated.
    ADD CONSTRAINT "policy_revisions_effective_from_check" CHECK ("effective_from" > "created_at"),
    ADD CONSTRAINT "policy_revisions_cancellation_check" CHECK (
        "cancels_revision" IS NULL
        OR ("value" IS NULL AND "effective_from" IS NULL AND "cancels_revision" < "revision"));

-- Only a change that has not taken effect yet can be cancelled.
CREATE FUNCTION "policy_revisions_check_cancellation"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM "policy_revisions" t
         WHERE t."key" = NEW."key" AND t."scope" = NEW."scope" AND t."subject_id" = NEW."subject_id"
           AND t."revision" = NEW."cancels_revision" AND t."effective_from" > clock_timestamp()
    ) THEN
        RAISE EXCEPTION 'policy_revisions_cancel_pending_only' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "policy_revisions_check_cancellation" BEFORE INSERT ON "policy_revisions"
    FOR EACH ROW WHEN (NEW."cancels_revision" IS NOT NULL)
    EXECUTE FUNCTION "policy_revisions_check_cancellation"();
