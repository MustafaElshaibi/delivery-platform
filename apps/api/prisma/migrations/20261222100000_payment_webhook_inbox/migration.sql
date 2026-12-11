-- T-PAYMENT-003 (S3), docs/payment-lifecycle.md §3.6: the verified, durable webhook inbox.

-- CreateTable
CREATE TABLE "payment_webhook_events" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "provider_config_id" UUID NOT NULL,
    "provider_key" TEXT NOT NULL,
    "provider_event_id" TEXT NOT NULL,
    "event_type" TEXT NOT NULL,
    "livemode" BOOLEAN NOT NULL,
    "provider_account_ref" TEXT,
    "provider_created_at" TIMESTAMPTZ(3),
    "payload" JSONB,
    "payload_sha256" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'RECEIVED',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "locked_until" TIMESTAMPTZ(3),
    "lease_token" TEXT,
    "processed_at" TIMESTAMPTZ(3),
    "outcome_code" TEXT,
    "last_error" TEXT,
    "related_attempt_id" UUID,
    "related_refund_id" UUID,
    "received_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payment_webhook_events_pkey" PRIMARY KEY ("id")
);

-- The de-duplication barrier: one row per provider event, forever.
CREATE UNIQUE INDEX "payment_webhook_events_provider_config_id_provider_event_id_key"
    ON "payment_webhook_events"("provider_config_id", "provider_event_id");
-- The sweep.
CREATE INDEX "payment_webhook_events_status_next_attempt_at_idx"
    ON "payment_webhook_events"("status", "next_attempt_at");
-- Retention of the payload.
CREATE INDEX "payment_webhook_events_received_at_idx" ON "payment_webhook_events"("received_at")
    WHERE "payload" IS NOT NULL;

ALTER TABLE "payment_webhook_events"
    ADD CONSTRAINT "payment_webhook_events_provider_config_id_fkey"
    FOREIGN KEY ("provider_config_id") REFERENCES "payment_provider_configs"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "payment_webhook_events_related_attempt_id_fkey"
    FOREIGN KEY ("related_attempt_id") REFERENCES "payment_attempts"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "payment_webhook_events"
    ADD CONSTRAINT "payment_webhook_events_values_check" CHECK (
        "status" IN ('RECEIVED', 'PROCESSED', 'IGNORED', 'DEFERRED', 'FAILED', 'DEAD')
        AND length("provider_event_id") BETWEEN 1 AND 255
        AND length("event_type") BETWEEN 1 AND 255
        AND "payload_sha256" ~ '^[0-9a-f]{64}$'
        AND "attempts" >= 0
        AND ("payload" IS NULL OR jsonb_typeof("payload") = 'object')
        AND ("status" NOT IN ('PROCESSED', 'IGNORED') OR "processed_at" IS NOT NULL));

-- Only the status and processing columns (and the payload, to NULL) may change; rows are never deleted.
CREATE FUNCTION "payment_webhook_events_guard"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'payment_webhook_events rows are never deleted' USING ERRCODE = '23000';
    END IF;
    IF NEW."id" IS DISTINCT FROM OLD."id"
       OR NEW."provider_config_id" IS DISTINCT FROM OLD."provider_config_id"
       OR NEW."provider_key" IS DISTINCT FROM OLD."provider_key"
       OR NEW."provider_event_id" IS DISTINCT FROM OLD."provider_event_id"
       OR NEW."event_type" IS DISTINCT FROM OLD."event_type"
       OR NEW."livemode" IS DISTINCT FROM OLD."livemode"
       OR NEW."provider_account_ref" IS DISTINCT FROM OLD."provider_account_ref"
       OR NEW."provider_created_at" IS DISTINCT FROM OLD."provider_created_at"
       OR NEW."payload_sha256" IS DISTINCT FROM OLD."payload_sha256"
       OR NEW."received_at" IS DISTINCT FROM OLD."received_at" THEN
        RAISE EXCEPTION 'payment_webhook_events evidence columns are immutable' USING ERRCODE = '23000';
    END IF;
    IF NEW."payload" IS DISTINCT FROM OLD."payload" AND NEW."payload" IS NOT NULL THEN
        RAISE EXCEPTION 'payment_webhook_events payload can only be erased' USING ERRCODE = '23000';
    END IF;
    -- A terminal event never goes back to processing.
    IF OLD."status" IN ('PROCESSED', 'IGNORED', 'DEAD') AND NEW."status" <> OLD."status" THEN
        RAISE EXCEPTION 'payment_webhook_events: % is final', OLD."status" USING ERRCODE = '23000';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "payment_webhook_events_guard" BEFORE UPDATE OR DELETE ON "payment_webhook_events"
    FOR EACH ROW EXECUTE FUNCTION "payment_webhook_events_guard"();
CREATE TRIGGER "payment_webhook_events_no_truncate" BEFORE TRUNCATE ON "payment_webhook_events"
    FOR EACH STATEMENT EXECUTE FUNCTION "order_records_immutable"();
REVOKE DELETE, TRUNCATE ON "payment_webhook_events" FROM app_runtime;

-- An unmatched webhook has no payment: only that kind may omit it.
ALTER TABLE "payment_reconciliation_cases" ALTER COLUMN "payment_id" DROP NOT NULL;
ALTER TABLE "payment_reconciliation_cases"
    ADD CONSTRAINT "payment_reconciliation_cases_payment_check" CHECK (
        "payment_id" IS NOT NULL OR "kind" = 'WEBHOOK_UNMATCHED');
