-- T-PAYMENT-004 (S4), docs/payment-lifecycle.md §3.4-§3.5: refunds and manual refund proposals.

-- CreateEnum
CREATE TYPE "RefundStatus" AS ENUM ('REQUESTED', 'PROCESSING', 'SUCCEEDED', 'FAILED', 'UNKNOWN');

-- CreateTable
CREATE TABLE "refunds" (
    "id" UUID NOT NULL,
    "payment_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "market_id" UUID NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "attempt_id" UUID,
    "method" TEXT NOT NULL,
    "amount_minor" BIGINT NOT NULL,
    "status" "RefundStatus" NOT NULL DEFAULT 'REQUESTED',
    "origin" TEXT NOT NULL,
    "reason_code" TEXT NOT NULL,
    "trigger_key" TEXT,
    "refund_request_id" UUID,
    "idempotency_key" TEXT NOT NULL,
    "provider_config_id" UUID,
    "provider_refund_ref" TEXT,
    "supersedes_refund_id" UUID,
    "root_refund_id" UUID NOT NULL,
    "liability" TEXT NOT NULL,
    "failure_code" TEXT,
    "processing_started_at" TIMESTAMPTZ(3),
    "settled_at" TIMESTAMPTZ(3),
    "version" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "refunds_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "refund_requests" (
    "id" UUID NOT NULL,
    "payment_id" UUID NOT NULL,
    "attempt_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "market_id" UUID NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "amount_minor" BIGINT NOT NULL,
    "reason_code" TEXT NOT NULL,
    "note" TEXT NOT NULL,
    "supersedes_refund_id" UUID,
    "status" TEXT NOT NULL DEFAULT 'PROPOSED',
    "proposed_by" UUID NOT NULL,
    "proposed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decided_by" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "decision_note" TEXT,
    "allocation" JSONB,
    "cancelled_by" UUID,
    "cancelled_at" TIMESTAMPTZ(3),
    "cancel_reason" TEXT,
    "refund_id" UUID,
    "version" INTEGER NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "refund_requests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "refunds_trigger_key_key" ON "refunds"("trigger_key");

-- CreateIndex
CREATE UNIQUE INDEX "refunds_refund_request_id_key" ON "refunds"("refund_request_id");

-- CreateIndex
CREATE UNIQUE INDEX "refunds_idempotency_key_key" ON "refunds"("idempotency_key");

-- CreateIndex
CREATE UNIQUE INDEX "refunds_supersedes_refund_id_key" ON "refunds"("supersedes_refund_id");

-- CreateIndex
CREATE INDEX "refunds_payment_id_idx" ON "refunds"("payment_id");

-- CreateIndex
CREATE INDEX "refunds_attempt_id_idx" ON "refunds"("attempt_id");

-- CreateIndex
CREATE INDEX "refunds_status_updated_at_idx" ON "refunds"("status", "updated_at");

-- CreateIndex
CREATE UNIQUE INDEX "refunds_provider_config_id_provider_refund_ref_key" ON "refunds"("provider_config_id", "provider_refund_ref");

-- CreateIndex
CREATE UNIQUE INDEX "refund_requests_refund_id_key" ON "refund_requests"("refund_id");

-- CreateIndex
CREATE INDEX "refund_requests_status_proposed_at_idx" ON "refund_requests"("status", "proposed_at");

-- CreateIndex
CREATE INDEX "refund_requests_order_id_idx" ON "refund_requests"("order_id");

-- AddForeignKey
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_attempt_id_fkey" FOREIGN KEY ("attempt_id") REFERENCES "payment_attempts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_refund_request_id_fkey" FOREIGN KEY ("refund_request_id") REFERENCES "refund_requests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_provider_config_id_fkey" FOREIGN KEY ("provider_config_id") REFERENCES "payment_provider_configs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_supersedes_refund_id_fkey" FOREIGN KEY ("supersedes_refund_id") REFERENCES "refunds"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refund_requests" ADD CONSTRAINT "refund_requests_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refund_requests" ADD CONSTRAINT "refund_requests_attempt_id_fkey" FOREIGN KEY ("attempt_id") REFERENCES "payment_attempts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- The request side of the 1:1 link (the refund side was added above).
ALTER TABLE "refund_requests"
    ADD CONSTRAINT "refund_requests_refund_id_fkey" FOREIGN KEY ("refund_id")
    REFERENCES "refunds"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payment_webhook_events"
    ADD CONSTRAINT "payment_webhook_events_related_refund_id_fkey" FOREIGN KEY ("related_refund_id")
    REFERENCES "refunds"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ── refund_requests: values, four eyes, material fields immutable ───────────────────────────────
ALTER TABLE "refund_requests"
    ADD CONSTRAINT "refund_requests_values_check" CHECK (
        "status" IN ('PROPOSED', 'APPROVED', 'REJECTED', 'CANCELLED')
        AND "currency" ~ '^[A-Z]{3}$'
        AND "amount_minor" BETWEEN 1 AND 1000000000000000
        AND "reason_code" IN ('ITEM_MISSING', 'ITEM_DAMAGED', 'WRONG_ITEM', 'QUALITY_COMPLAINT',
            'LATE_DELIVERY', 'FULFILMENT_FAILED', 'DUPLICATE_CHARGE_REVIEW', 'GOODWILL', 'OTHER')
        AND length(btrim("note")) BETWEEN 3 AND 1000
        AND ("allocation" IS NULL OR jsonb_typeof("allocation") = 'object')),
    -- Four eyes by user id: the decider is never the proposer, even for SUPER_ADMIN.
    ADD CONSTRAINT "refund_requests_four_eyes_check" CHECK (
        "decided_by" IS NULL OR "decided_by" <> "proposed_by"),
    ADD CONSTRAINT "refund_requests_decision_check" CHECK (
        (("status" IN ('APPROVED', 'REJECTED')) = ("decided_by" IS NOT NULL AND "decided_at" IS NOT NULL))
        AND (("status" = 'CANCELLED') = ("cancelled_at" IS NOT NULL))
        AND (("status" = 'APPROVED') = ("refund_id" IS NOT NULL))
        AND ("status" <> 'REJECTED' OR length(btrim(coalesce("decision_note", ''))) >= 3));

CREATE FUNCTION "refund_requests_guard"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'refund requests are never deleted' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF TG_OP = 'INSERT' THEN
        IF NEW."status" <> 'PROPOSED' THEN
            RAISE EXCEPTION 'a refund request starts PROPOSED' USING ERRCODE = 'check_violation';
        END IF;
        RETURN NEW;
    END IF;
    -- D-017b: a material change invalidates the approval; it is a cancel and a new proposal.
    IF NEW."payment_id" <> OLD."payment_id" OR NEW."attempt_id" <> OLD."attempt_id"
       OR NEW."order_id" <> OLD."order_id" OR NEW."market_id" <> OLD."market_id"
       OR NEW."currency" <> OLD."currency" OR NEW."amount_minor" <> OLD."amount_minor"
       OR NEW."reason_code" <> OLD."reason_code" OR NEW."note" <> OLD."note"
       OR NEW."supersedes_refund_id" IS DISTINCT FROM OLD."supersedes_refund_id"
       OR NEW."proposed_by" <> OLD."proposed_by" OR NEW."proposed_at" <> OLD."proposed_at" THEN
        RAISE EXCEPTION 'refund request material fields are immutable' USING ERRCODE = 'check_violation';
    END IF;
    IF OLD."status" <> 'PROPOSED' THEN
        IF NEW."status" <> OLD."status" OR NEW."decided_by" IS DISTINCT FROM OLD."decided_by"
           OR NEW."refund_id" IS DISTINCT FROM OLD."refund_id"
           OR NEW."allocation" IS DISTINCT FROM OLD."allocation" THEN
            RAISE EXCEPTION 'a decided refund request is final' USING ERRCODE = 'check_violation';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "refund_requests_guard" BEFORE INSERT OR UPDATE OR DELETE ON "refund_requests"
    FOR EACH ROW EXECUTE FUNCTION "refund_requests_guard"();
CREATE TRIGGER "refund_requests_no_truncate" BEFORE TRUNCATE ON "refund_requests"
    FOR EACH STATEMENT EXECUTE FUNCTION "order_records_immutable"();
REVOKE DELETE, TRUNCATE ON "refund_requests" FROM app_runtime;

-- ── refunds ─────────────────────────────────────────────────────────────────────────────────────
ALTER TABLE "refunds"
    ADD CONSTRAINT "refunds_values_check" CHECK (
        "method" IN ('PROVIDER', 'CASH')
        AND "currency" ~ '^[A-Z]{3}$'
        AND "amount_minor" BETWEEN 1 AND 1000000000000000
        AND "origin" IN ('AUTOMATIC', 'MANUAL')
        AND "liability" IN ('PREPAYMENT', 'COMPLETED', 'UNAPPLIED_IDENTIFIED', 'UNAPPLIED_RECEIPT')
        AND "reason_code" IN ('ORDER_CANCELLED', 'ORDER_REJECTED', 'ORDER_EXPIRED', 'UNAPPLIED_CAPTURE',
            'AMENDMENT_REDUCTION', 'STAFF_CANCELLATION', 'FULFILMENT_FAILED', 'ITEM_MISSING',
            'ITEM_DAMAGED', 'WRONG_ITEM', 'QUALITY_COMPLAINT', 'LATE_DELIVERY',
            'DUPLICATE_CHARGE_REVIEW', 'GOODWILL', 'OTHER')),
    ADD CONSTRAINT "refunds_method_check" CHECK (
        ("method" = 'PROVIDER') = ("attempt_id" IS NOT NULL)
        AND ("method" = 'PROVIDER') = ("provider_config_id" IS NOT NULL)),
    ADD CONSTRAINT "refunds_origin_check" CHECK (
        ("origin" = 'MANUAL') = ("refund_request_id" IS NOT NULL)
        AND ("origin" = 'AUTOMATIC') = ("trigger_key" IS NOT NULL)),
    ADD CONSTRAINT "refunds_idempotency_check" CHECK ("idempotency_key" = 'refund:' || "id"::text),
    -- The first refund of a chain is its own root; a superseding one has the root of its chain.
    ADD CONSTRAINT "refunds_chain_check" CHECK (
        ("supersedes_refund_id" IS NULL) = ("root_refund_id" = "id")),
    -- SUCCEEDED only with the provider's own reference (never from our own request).
    ADD CONSTRAINT "refunds_settled_check" CHECK (
        ("status" = 'SUCCEEDED') = ("settled_at" IS NOT NULL)
        AND ("status" <> 'SUCCEEDED' OR "method" <> 'PROVIDER' OR "provider_refund_ref" IS NOT NULL));
ALTER TABLE "refunds"
    ADD CONSTRAINT "refunds_root_refund_id_fkey" FOREIGN KEY ("root_refund_id")
    REFERENCES "refunds"("id") ON DELETE RESTRICT ON UPDATE CASCADE DEFERRABLE INITIALLY IMMEDIATE;

-- The guard: identity at insert, immutability and the §2.3 transition table afterwards. R6
-- (SUCCEEDED -> FAILED, proposed D-030) is deliberately absent: if D-030 is approved a new
-- migration replaces this function; there is no runtime switch.
CREATE FUNCTION "refunds_guard"() RETURNS trigger
    LANGUAGE plpgsql AS $$
DECLARE
    att record;
    prev record;
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'refunds are never deleted' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF TG_OP = 'INSERT' THEN
        IF NEW."method" <> 'PROVIDER' THEN
            RAISE EXCEPTION 'cash refunds are not built yet (S7)' USING ERRCODE = 'check_violation';
        END IF;
        IF NEW."status" <> 'REQUESTED' OR NEW."provider_refund_ref" IS NOT NULL
           OR NEW."processing_started_at" IS NOT NULL THEN
            RAISE EXCEPTION 'a refund starts REQUESTED' USING ERRCODE = 'check_violation';
        END IF;
        SELECT "payment_id", "order_id", "market_id", "currency", "status", "provider_config_id"
          INTO att FROM "payment_attempts" WHERE "id" = NEW."attempt_id";
        IF NOT FOUND OR att."status" <> 'CAPTURED' THEN
            RAISE EXCEPTION 'a refund needs a captured attempt' USING ERRCODE = 'check_violation';
        END IF;
        IF att."payment_id" <> NEW."payment_id" OR att."order_id" <> NEW."order_id"
           OR att."market_id" <> NEW."market_id" OR att."currency" <> NEW."currency" THEN
            RAISE EXCEPTION 'refund payment, order, market and currency must equal the attempt''s'
                USING ERRCODE = 'check_violation';
        END IF;
        -- A refund always goes to the provider config that took the money.
        IF att."provider_config_id" <> NEW."provider_config_id" THEN
            RAISE EXCEPTION 'a refund uses its attempt''s own provider config' USING ERRCODE = 'check_violation';
        END IF;
        IF NEW."supersedes_refund_id" IS NOT NULL THEN
            SELECT "status", "attempt_id", "amount_minor", "root_refund_id", "liability"
              INTO prev FROM "refunds" WHERE "id" = NEW."supersedes_refund_id";
            IF NOT FOUND OR prev."status" <> 'FAILED' OR prev."attempt_id" <> NEW."attempt_id"
               OR prev."amount_minor" <> NEW."amount_minor"
               OR prev."root_refund_id" <> NEW."root_refund_id"
               OR prev."liability" <> NEW."liability" THEN
                RAISE EXCEPTION 'a superseding refund continues one FAILED refund of the same attempt and amount'
                    USING ERRCODE = 'check_violation';
            END IF;
        END IF;
        RETURN NEW;
    END IF;

    IF NEW."payment_id" <> OLD."payment_id" OR NEW."order_id" <> OLD."order_id"
       OR NEW."market_id" <> OLD."market_id" OR NEW."currency" <> OLD."currency"
       OR NEW."attempt_id" IS DISTINCT FROM OLD."attempt_id" OR NEW."method" <> OLD."method"
       OR NEW."origin" <> OLD."origin" OR NEW."amount_minor" <> OLD."amount_minor"
       OR NEW."reason_code" <> OLD."reason_code" OR NEW."idempotency_key" <> OLD."idempotency_key"
       OR NEW."trigger_key" IS DISTINCT FROM OLD."trigger_key"
       OR NEW."refund_request_id" IS DISTINCT FROM OLD."refund_request_id"
       OR NEW."provider_config_id" IS DISTINCT FROM OLD."provider_config_id"
       OR NEW."supersedes_refund_id" IS DISTINCT FROM OLD."supersedes_refund_id"
       OR NEW."root_refund_id" <> OLD."root_refund_id" OR NEW."liability" <> OLD."liability" THEN
        RAISE EXCEPTION 'refund identity, amount, attempt and provider are immutable'
            USING ERRCODE = 'check_violation';
    END IF;
    IF OLD."provider_refund_ref" IS NOT NULL
       AND NEW."provider_refund_ref" IS DISTINCT FROM OLD."provider_refund_ref" THEN
        RAISE EXCEPTION 'the provider refund reference is set once' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."status" <> OLD."status" THEN
        IF NOT (
            (OLD."status" = 'REQUESTED' AND NEW."status" IN ('PROCESSING', 'FAILED'))              -- R2 R4
            OR (OLD."status" = 'PROCESSING' AND NEW."status" IN ('SUCCEEDED', 'FAILED', 'UNKNOWN')) -- R3 R4 R5
            OR (OLD."status" = 'UNKNOWN' AND NEW."status" IN ('SUCCEEDED', 'FAILED'))              -- R3 R4
        ) THEN
            RAISE EXCEPTION 'refund transition % -> % is not allowed', OLD."status", NEW."status"
                USING ERRCODE = 'check_violation';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "refunds_guard" BEFORE INSERT OR UPDATE OR DELETE ON "refunds"
    FOR EACH ROW EXECUTE FUNCTION "refunds_guard"();

-- The hard barrier of §3.4 / §6.3: the reserve and refunded counters of the attempt move in the
-- same statement as the refund. Its CHECKs (refunded <= reserved <= captured) refuse any refund
-- that would exceed what was captured, whatever the service did (SQLSTATE 23514).
CREATE FUNCTION "refunds_counters"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        UPDATE "payment_attempts"
           SET "refund_reserved_minor" = "refund_reserved_minor" + NEW."amount_minor",
               "updated_at" = now()
         WHERE "id" = NEW."attempt_id";
    ELSIF NEW."status" = 'SUCCEEDED' AND OLD."status" <> 'SUCCEEDED' THEN
        UPDATE "payment_attempts"
           SET "refunded_minor" = "refunded_minor" + NEW."amount_minor", "updated_at" = now()
         WHERE "id" = NEW."attempt_id";
    ELSIF NEW."status" = 'FAILED' AND OLD."status" NOT IN ('FAILED', 'SUCCEEDED') THEN
        UPDATE "payment_attempts"
           SET "refund_reserved_minor" = "refund_reserved_minor" - NEW."amount_minor",
               "updated_at" = now()
         WHERE "id" = NEW."attempt_id";
    END IF;
    RETURN NULL;
END;
$$;
CREATE TRIGGER "refunds_counters" AFTER INSERT OR UPDATE OF "status" ON "refunds"
    FOR EACH ROW EXECUTE FUNCTION "refunds_counters"();
CREATE TRIGGER "refunds_no_truncate" BEFORE TRUNCATE ON "refunds"
    FOR EACH STATEMENT EXECUTE FUNCTION "order_records_immutable"();
REVOKE DELETE, TRUNCATE ON "refunds" FROM app_runtime;
