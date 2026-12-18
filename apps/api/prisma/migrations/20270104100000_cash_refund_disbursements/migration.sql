-- T-PAYMENT-004 follow-up (S7), docs/payment-lifecycle.md §6.4 and ADR-0036: cash refunds. The
-- refunds row is the LIABILITY; refund_disbursements records how it was paid back, confirmed by a
-- second person. The new enum value is only used inside function bodies in this migration.

-- AlterEnum
ALTER TYPE "FilePurpose" ADD VALUE 'REFUND_EVIDENCE';

-- AlterTable
ALTER TABLE "refund_requests" ADD COLUMN     "method" TEXT NOT NULL DEFAULT 'PROVIDER',
ALTER COLUMN "attempt_id" DROP NOT NULL;

-- CreateTable
CREATE TABLE "refund_disbursements" (
    "id" UUID NOT NULL,
    "refund_id" UUID NOT NULL,
    "market_id" UUID NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "channel" TEXT NOT NULL,
    "amount_minor" BIGINT NOT NULL,
    "paid_minor" BIGINT NOT NULL,
    "rounding_minor" BIGINT NOT NULL,
    "increment_minor" BIGINT NOT NULL,
    "evidence_file_id" UUID NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'RECORDED',
    "recorded_by" UUID NOT NULL,
    "recorded_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "confirmed_by" UUID,
    "confirmed_at" TIMESTAMPTZ(3),
    "rejected_by" UUID,
    "rejected_at" TIMESTAMPTZ(3),
    "rejection_reason" TEXT,
    "version" INTEGER NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "refund_disbursements_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "refund_disbursements_refund_id_key" ON "refund_disbursements"("refund_id");

-- CreateIndex: one receipt never backs two disbursements.
CREATE UNIQUE INDEX "refund_disbursements_evidence_file_id_key" ON "refund_disbursements"("evidence_file_id");

-- CreateIndex
CREATE INDEX "refund_disbursements_status_recorded_at_idx" ON "refund_disbursements"("status", "recorded_at");

-- CreateIndex
CREATE INDEX "refund_disbursements_market_id_status_idx" ON "refund_disbursements"("market_id", "status");

-- AddForeignKey
ALTER TABLE "refund_disbursements" ADD CONSTRAINT "refund_disbursements_refund_id_fkey" FOREIGN KEY ("refund_id") REFERENCES "refunds"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refund_disbursements" ADD CONSTRAINT "refund_disbursements_evidence_file_id_fkey" FOREIGN KEY ("evidence_file_id") REFERENCES "stored_files"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ── refund_requests: a CASH proposal is against the collected cash payment ──────────────────────
ALTER TABLE "refund_requests" DROP CONSTRAINT "refund_requests_values_check";
ALTER TABLE "refund_requests"
    ADD CONSTRAINT "refund_requests_values_check" CHECK (
        "status" IN ('PROPOSED', 'APPROVED', 'REJECTED', 'CANCELLED')
        AND "currency" ~ '^[A-Z]{3}$'
        AND "amount_minor" BETWEEN 1 AND 1000000000000000
        AND "reason_code" IN ('ITEM_MISSING', 'ITEM_DAMAGED', 'WRONG_ITEM', 'QUALITY_COMPLAINT',
            'LATE_DELIVERY', 'FULFILMENT_FAILED', 'DUPLICATE_CHARGE_REVIEW', 'GOODWILL', 'OTHER',
            'CASH_OVERPAYMENT_KEPT')
        AND length(btrim("note")) BETWEEN 3 AND 1000
        AND ("allocation" IS NULL OR jsonb_typeof("allocation") = 'object')),
    ADD CONSTRAINT "refund_requests_method_check" CHECK (
        "method" IN ('PROVIDER', 'CASH')
        AND ("method" = 'PROVIDER') = ("attempt_id" IS NOT NULL)
        -- Only the overpayment a courier kept has a cash refund (D-031 and D-032 are open).
        AND ("method" = 'CASH') = ("reason_code" = 'CASH_OVERPAYMENT_KEPT')
        AND ("method" = 'PROVIDER' OR "allocation" IS NULL));

CREATE OR REPLACE FUNCTION "refund_requests_guard"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'refund requests are never deleted' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF TG_OP = 'INSERT' THEN
        IF NEW."status" <> 'PROPOSED' THEN
            RAISE EXCEPTION 'a refund request starts PROPOSED' USING ERRCODE = 'check_violation';
        END IF;
        IF NEW."method" = 'CASH' AND NOT EXISTS (
            SELECT 1 FROM "payments" p
             WHERE p."id" = NEW."payment_id" AND p."method" = 'CASH'
               AND p."order_id" = NEW."order_id" AND p."market_id" = NEW."market_id"
               AND p."currency" = NEW."currency") THEN
            RAISE EXCEPTION 'a cash proposal belongs to the order''s cash payment' USING ERRCODE = 'check_violation';
        END IF;
        RETURN NEW;
    END IF;
    -- D-017b: a material change invalidates the approval; it is a cancel and a new proposal.
    IF NEW."payment_id" <> OLD."payment_id" OR NEW."attempt_id" IS DISTINCT FROM OLD."attempt_id"
       OR NEW."method" <> OLD."method"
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

-- ── refunds: the CASH method ────────────────────────────────────────────────────────────────────
ALTER TABLE "refunds" DROP CONSTRAINT "refunds_values_check";
ALTER TABLE "refunds"
    ADD CONSTRAINT "refunds_values_check" CHECK (
        "method" IN ('PROVIDER', 'CASH')
        AND "currency" ~ '^[A-Z]{3}$'
        AND "amount_minor" BETWEEN 1 AND 1000000000000000
        AND "origin" IN ('AUTOMATIC', 'MANUAL')
        AND "liability" IN ('PREPAYMENT', 'COMPLETED', 'UNAPPLIED_IDENTIFIED', 'UNAPPLIED_RECEIPT',
            'CASH_OVERPAYMENT')
        AND "reason_code" IN ('ORDER_CANCELLED', 'ORDER_REJECTED', 'ORDER_EXPIRED', 'UNAPPLIED_CAPTURE',
            'AMENDMENT_REDUCTION', 'STAFF_CANCELLATION', 'FULFILMENT_FAILED', 'ITEM_MISSING',
            'ITEM_DAMAGED', 'WRONG_ITEM', 'QUALITY_COMPLAINT', 'LATE_DELIVERY',
            'DUPLICATE_CHARGE_REVIEW', 'GOODWILL', 'OTHER', 'CASH_OVERPAYMENT_KEPT')),
    ADD CONSTRAINT "refunds_cash_check" CHECK (
        ("method" = 'CASH') = ("liability" = 'CASH_OVERPAYMENT')
        AND ("method" = 'CASH') = ("reason_code" = 'CASH_OVERPAYMENT_KEPT')
        AND ("method" <> 'CASH' OR ("origin" = 'MANUAL' AND "provider_refund_ref" IS NULL
             AND "status" <> 'UNKNOWN')));

CREATE OR REPLACE FUNCTION "refunds_guard"() RETURNS trigger
    LANGUAGE plpgsql AS $$
DECLARE
    att record;
    prev record;
    pay record;
    booked bigint;
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'refunds are never deleted' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF TG_OP = 'INSERT' THEN
        IF NEW."status" <> 'REQUESTED' OR NEW."provider_refund_ref" IS NOT NULL
           OR NEW."processing_started_at" IS NOT NULL THEN
            RAISE EXCEPTION 'a refund starts REQUESTED' USING ERRCODE = 'check_violation';
        END IF;
        IF NEW."method" = 'CASH' THEN
            -- The row lock serializes two cash refunds of one payment, whoever inserts them.
            SELECT "method", "status", "collection_outcome", "order_id", "market_id", "currency",
                   "collected_minor", "expected_minor"
              INTO pay FROM "payments" WHERE "id" = NEW."payment_id" FOR UPDATE;
            IF NOT FOUND OR pay."method" <> 'CASH' OR pay."status" <> 'COLLECTED'
               OR pay."collection_outcome" IS DISTINCT FROM 'OVER' THEN
                RAISE EXCEPTION 'a cash refund needs a collected cash overpayment' USING ERRCODE = 'check_violation';
            END IF;
            IF pay."order_id" <> NEW."order_id" OR pay."market_id" <> NEW."market_id"
               OR pay."currency" <> NEW."currency" THEN
                RAISE EXCEPTION 'refund order, market and currency must equal the payment''s'
                    USING ERRCODE = 'check_violation';
            END IF;
            IF NOT EXISTS (
                SELECT 1 FROM "refund_requests" q
                 WHERE q."id" = NEW."refund_request_id" AND q."method" = 'CASH'
                   AND q."payment_id" = NEW."payment_id" AND q."amount_minor" = NEW."amount_minor") THEN
                RAISE EXCEPTION 'a cash refund needs its own cash proposal' USING ERRCODE = 'check_violation';
            END IF;
            IF NEW."supersedes_refund_id" IS NOT NULL THEN
                SELECT "method", "status", "payment_id", "amount_minor", "root_refund_id", "liability"
                  INTO prev FROM "refunds" WHERE "id" = NEW."supersedes_refund_id";
                -- D-031 (open): a failed PROVIDER refund is never repaid in cash.
                IF NOT FOUND OR prev."method" <> 'CASH' OR prev."status" <> 'FAILED'
                   OR prev."payment_id" <> NEW."payment_id"
                   OR prev."amount_minor" <> NEW."amount_minor"
                   OR prev."root_refund_id" <> NEW."root_refund_id"
                   OR prev."liability" <> NEW."liability" THEN
                    RAISE EXCEPTION 'a superseding cash refund continues one FAILED cash refund of the same payment and amount'
                        USING ERRCODE = 'check_violation';
                END IF;
            ELSE
                -- Every root counts, whatever its status: a FAILED one keeps its liability.
                SELECT COALESCE(SUM("amount_minor"), 0) INTO booked FROM "refunds"
                 WHERE "payment_id" = NEW."payment_id" AND "method" = 'CASH' AND "root_refund_id" = "id";
                IF booked + NEW."amount_minor" > pay."collected_minor" - pay."expected_minor" THEN
                    RAISE EXCEPTION 'cash refunds would exceed the overpayment'
                        USING ERRCODE = 'check_violation', CONSTRAINT = 'refunds_cash_overpayment_limit';
                END IF;
            END IF;
            RETURN NEW;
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
            IF NOT FOUND OR prev."status" <> 'FAILED' OR prev."attempt_id" IS DISTINCT FROM NEW."attempt_id"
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
        IF NEW."method" = 'CASH' THEN
            -- Every cash step is backed by the disbursement row in the same state: recorded (R2),
            -- confirmed by a second person (R3), rejected before the money is owed again (R4).
            IF NOT (
                (OLD."status" = 'REQUESTED' AND NEW."status" = 'PROCESSING')
                OR (OLD."status" = 'PROCESSING' AND NEW."status" IN ('SUCCEEDED', 'FAILED'))
            ) OR NOT EXISTS (
                SELECT 1 FROM "refund_disbursements" d
                 WHERE d."refund_id" = NEW."id" AND d."status" = CASE NEW."status"::text
                        WHEN 'PROCESSING' THEN 'RECORDED'
                        WHEN 'SUCCEEDED' THEN 'CONFIRMED'
                        ELSE 'REJECTED' END
            ) THEN
                RAISE EXCEPTION 'cash refund transition % -> % needs its disbursement', OLD."status", NEW."status"
                    USING ERRCODE = 'check_violation';
            END IF;
        ELSIF NOT (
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

-- Counters: provider refunds move the attempt's, cash refunds move the cash payment's. The CHECKs
-- (attempts, and payments_refund_counters_check) refuse refunded > reserved > captured/collected.
CREATE OR REPLACE FUNCTION "refunds_counters"() RETURNS trigger
    LANGUAGE plpgsql AS $$
DECLARE
    reserve bigint := 0;
    done bigint := 0;
BEGIN
    IF TG_OP = 'INSERT' THEN
        reserve := NEW."amount_minor";
    ELSIF NEW."status" = 'SUCCEEDED' AND OLD."status" <> 'SUCCEEDED' THEN
        done := NEW."amount_minor";
    ELSIF NEW."status" = 'FAILED' AND OLD."status" NOT IN ('FAILED', 'SUCCEEDED') THEN
        reserve := -NEW."amount_minor";
    ELSE
        RETURN NULL;
    END IF;
    IF NEW."method" = 'CASH' THEN
        UPDATE "payments"
           SET "refund_reserved_minor" = "refund_reserved_minor" + reserve,
               "refunded_minor" = "refunded_minor" + done,
               "updated_at" = now()
         WHERE "id" = NEW."payment_id";
    ELSE
        UPDATE "payment_attempts"
           SET "refund_reserved_minor" = "refund_reserved_minor" + reserve,
               "refunded_minor" = "refunded_minor" + done,
               "updated_at" = now()
         WHERE "id" = NEW."attempt_id";
    END IF;
    RETURN NULL;
END;
$$;

-- ── refund_disbursements ────────────────────────────────────────────────────────────────────────
ALTER TABLE "refund_disbursements"
    ADD CONSTRAINT "refund_disbursements_values_check" CHECK (
        "channel" IN ('CASH_HANDOVER', 'BANK_TRANSFER')
        AND "status" IN ('RECORDED', 'CONFIRMED', 'REJECTED')
        AND "currency" ~ '^[A-Z]{3}$'
        AND "amount_minor" BETWEEN 1 AND 1000000000000000),
    -- D-043: a handover is rounded UP to the cash increment; a bank transfer is exact.
    ADD CONSTRAINT "refund_disbursements_rounding_check" CHECK (
        "paid_minor" = "amount_minor" + "rounding_minor"
        AND "increment_minor" > 0
        AND "rounding_minor" >= 0 AND "rounding_minor" < "increment_minor"
        AND "paid_minor" % "increment_minor" = 0
        AND ("channel" = 'CASH_HANDOVER' OR ("increment_minor" = 1 AND "rounding_minor" = 0))),
    -- Four eyes by user id, even for SUPER_ADMIN.
    ADD CONSTRAINT "refund_disbursements_four_eyes_check" CHECK (
        ("confirmed_by" IS NULL OR "confirmed_by" <> "recorded_by")
        AND ("rejected_by" IS NULL OR "rejected_by" <> "recorded_by")),
    ADD CONSTRAINT "refund_disbursements_decision_check" CHECK (
        ("status" = 'CONFIRMED') = ("confirmed_by" IS NOT NULL)
        AND ("confirmed_by" IS NULL) = ("confirmed_at" IS NULL)
        AND ("status" = 'REJECTED') = ("rejected_by" IS NOT NULL)
        AND ("rejected_by" IS NULL) = ("rejected_at" IS NULL)
        AND ("status" <> 'REJECTED' OR length(btrim(coalesce("rejection_reason", ''))) >= 3));

CREATE FUNCTION "refund_disbursements_guard"() RETURNS trigger
    LANGUAGE plpgsql AS $$
DECLARE
    ref record;
    increment bigint;
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'refund disbursements are never deleted' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF TG_OP = 'INSERT' THEN
        IF NEW."status" <> 'RECORDED' THEN
            RAISE EXCEPTION 'a disbursement starts RECORDED' USING ERRCODE = 'check_violation';
        END IF;
        SELECT "method", "status", "market_id", "currency", "amount_minor"
          INTO ref FROM "refunds" WHERE "id" = NEW."refund_id" FOR UPDATE;
        IF NOT FOUND OR ref."method" <> 'CASH' OR ref."status" <> 'REQUESTED' THEN
            RAISE EXCEPTION 'a disbursement pays one open cash refund' USING ERRCODE = 'check_violation';
        END IF;
        IF ref."market_id" <> NEW."market_id" OR ref."currency" <> NEW."currency"
           OR ref."amount_minor" <> NEW."amount_minor" THEN
            RAISE EXCEPTION 'disbursement market, currency and amount must equal the refund''s'
                USING ERRCODE = 'check_violation';
        END IF;
        IF NEW."channel" = 'CASH_HANDOVER' THEN
            SELECT "cash_rounding_minor" INTO increment FROM "markets" WHERE "id" = NEW."market_id";
            IF NEW."increment_minor" IS DISTINCT FROM increment THEN
                RAISE EXCEPTION 'a handover uses the market''s cash increment' USING ERRCODE = 'check_violation';
            END IF;
        END IF;
        IF NOT EXISTS (
            SELECT 1 FROM "stored_files" f
             WHERE f."id" = NEW."evidence_file_id" AND f."purpose"::text = 'REFUND_EVIDENCE'
               AND f."status"::text = 'READY' AND NOT f."is_public"
               AND f."created_by_id" = NEW."recorded_by") THEN
            RAISE EXCEPTION 'evidence must be the recorder''s own finished private upload'
                USING ERRCODE = 'check_violation';
        END IF;
        RETURN NEW;
    END IF;
    IF OLD."status" <> 'RECORDED' THEN
        RAISE EXCEPTION 'a decided disbursement is final' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."refund_id" <> OLD."refund_id" OR NEW."market_id" <> OLD."market_id"
       OR NEW."currency" <> OLD."currency" OR NEW."channel" <> OLD."channel"
       OR NEW."amount_minor" <> OLD."amount_minor" OR NEW."paid_minor" <> OLD."paid_minor"
       OR NEW."rounding_minor" <> OLD."rounding_minor"
       OR NEW."increment_minor" <> OLD."increment_minor"
       OR NEW."evidence_file_id" <> OLD."evidence_file_id"
       OR NEW."recorded_by" <> OLD."recorded_by" OR NEW."recorded_at" <> OLD."recorded_at" THEN
        RAISE EXCEPTION 'what was recorded is immutable' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "refund_disbursements_guard" BEFORE INSERT OR UPDATE OR DELETE ON "refund_disbursements"
    FOR EACH ROW EXECUTE FUNCTION "refund_disbursements_guard"();
CREATE TRIGGER "refund_disbursements_no_truncate" BEFORE TRUNCATE ON "refund_disbursements"
    FOR EACH STATEMENT EXECUTE FUNCTION "order_records_immutable"();
REVOKE DELETE, TRUNCATE ON "refund_disbursements" FROM app_runtime;

-- The cash overpayment limit is computed from these two amounts, so they are frozen once the
-- cash is collected.
CREATE FUNCTION "payments_cash_amounts_guard"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF OLD."method" = 'CASH' AND OLD."status" = 'COLLECTED'
       AND (NEW."collected_minor" IS DISTINCT FROM OLD."collected_minor"
            OR NEW."expected_minor" IS DISTINCT FROM OLD."expected_minor") THEN
        RAISE EXCEPTION 'collected cash amounts are final' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "payments_cash_amounts_guard" BEFORE UPDATE ON "payments"
    FOR EACH ROW EXECUTE FUNCTION "payments_cash_amounts_guard"();
