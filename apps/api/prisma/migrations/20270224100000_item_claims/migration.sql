-- T-PAYMENT-009: a customer claims a wrong or missing item of a delivered cash order (D-074c,
-- D-074i to D-074k, D-074n, D-173i to D-173l). DEVELOPMENT rules: no accountant has approved them.
-- Money is paid back through the existing cash refund and its two-person disbursement. The new
-- enum value is only used inside function bodies here (compared as text).

ALTER TYPE "FilePurpose" ADD VALUE 'ITEM_CLAIM_PHOTO';

-- D-074i: the time to complain is shorter for food. New types count as food (the shorter time)
-- until staff say otherwise.
ALTER TABLE "store_types" ADD COLUMN "sells_food" BOOLEAN NOT NULL DEFAULT true;
UPDATE "store_types" SET "sells_food" = false WHERE "code" IN ('SHOP', 'PHARMACY');

-- ── The claim ───────────────────────────────────────────────────────────────────────────────────
CREATE TABLE "item_claims" (
    "id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "store_id" UUID NOT NULL,
    "market_id" UUID NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "courier_id" UUID,
    "own_courier" BOOLEAN NOT NULL,
    "kind" TEXT NOT NULL,
    "note" TEXT,
    "photo_file_id" UUID NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "whole_order" BOOLEAN NOT NULL,
    "delivery_fee_minor" BIGINT NOT NULL,
    "answers_due_at" TIMESTAMPTZ(3) NOT NULL,
    "claim_deadline" TIMESTAMPTZ(3) NOT NULL,
    "refund_id" UUID,
    "version" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "item_claims_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "item_claims_photo_file_id_key" ON "item_claims"("photo_file_id");
CREATE UNIQUE INDEX "item_claims_refund_id_key" ON "item_claims"("refund_id");
CREATE INDEX "item_claims_order_id_idx" ON "item_claims"("order_id");
CREATE INDEX "item_claims_store_id_created_at_idx" ON "item_claims"("store_id", "created_at");
CREATE INDEX "item_claims_courier_id_created_at_idx" ON "item_claims"("courier_id", "created_at");
CREATE INDEX "item_claims_status_created_at_idx" ON "item_claims"("status", "created_at");
ALTER TABLE "item_claims"
    ADD CONSTRAINT "item_claims_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "item_claims_photo_file_id_fkey" FOREIGN KEY ("photo_file_id") REFERENCES "stored_files"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "item_claims_refund_id_fkey" FOREIGN KEY ("refund_id") REFERENCES "refunds"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "item_claims_values_check" CHECK (
        "kind" IN ('WRONG', 'MISSING')
        AND "status" IN ('OPEN', 'REPLACEMENT_OFFERED', 'REPLACEMENT_ACCEPTED', 'PROPOSED', 'DECIDED', 'REPLACED')
        AND "currency" ~ '^[A-Z]{3}$'
        AND ("note" IS NULL OR length("note") <= 500)
        AND "delivery_fee_minor" >= 0
        -- D-074j: the fee is returned only when the whole order is wrong.
        AND ("whole_order" OR "delivery_fee_minor" = 0)
        AND ("refund_id" IS NULL OR "status" = 'DECIDED'));

CREATE TABLE "item_claim_lines" (
    "claim_id" UUID NOT NULL,
    "order_item_id" UUID NOT NULL,
    "quantity" INTEGER NOT NULL,
    "amount_minor" BIGINT NOT NULL,
    "commission_minor" BIGINT NOT NULL,
    CONSTRAINT "item_claim_lines_pkey" PRIMARY KEY ("claim_id", "order_item_id")
);
CREATE INDEX "item_claim_lines_order_item_id_idx" ON "item_claim_lines"("order_item_id");
ALTER TABLE "item_claim_lines"
    ADD CONSTRAINT "item_claim_lines_claim_id_fkey" FOREIGN KEY ("claim_id") REFERENCES "item_claims"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "item_claim_lines_order_item_id_fkey" FOREIGN KEY ("order_item_id") REFERENCES "order_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "item_claim_lines_values_check" CHECK (
        "quantity" > 0 AND "amount_minor" >= 0
        AND "commission_minor" >= 0 AND "commission_minor" <= "amount_minor");

-- The same unit is claimed once, and a line's claims never exceed what was paid for it, whoever
-- inserts. The order row serialises two claims of one order.
CREATE FUNCTION "item_claim_lines_limit"() RETURNS trigger
    LANGUAGE plpgsql AS $$
DECLARE
    claimed_order uuid;
    item record;
    revised jsonb;
    ordered integer;
    paid bigint;
    used_quantity bigint;
    used_amount bigint;
BEGIN
    SELECT "order_id" INTO claimed_order FROM "item_claims" WHERE "id" = NEW."claim_id";
    PERFORM 1 FROM "orders" WHERE "id" = claimed_order FOR UPDATE;
    SELECT "order_id", "quantity", "line_total_minor", "discount_share_minor"
      INTO item FROM "order_items" WHERE "id" = NEW."order_item_id";
    IF NOT FOUND OR item."order_id" <> claimed_order THEN
        RAISE EXCEPTION 'a claim line belongs to the claim''s order' USING ERRCODE = 'check_violation';
    END IF;
    ordered := item."quantity";
    paid := item."line_total_minor" - item."discount_share_minor";
    SELECT l INTO revised
      FROM (SELECT "lines" FROM "order_revisions" WHERE "order_id" = claimed_order
             ORDER BY "revision_number" DESC LIMIT 1) r,
           jsonb_array_elements(r."lines") l
     WHERE l->>'orderItemId' = NEW."order_item_id"::text;
    IF revised IS NOT NULL THEN
        ordered := (revised->>'quantity')::integer;
        paid := (revised->>'lineTotalMinor')::bigint - COALESCE((revised->>'discountShareMinor')::bigint, 0);
    END IF;
    SELECT COALESCE(SUM("quantity"), 0), COALESCE(SUM("amount_minor"), 0)
      INTO used_quantity, used_amount
      FROM "item_claim_lines" WHERE "order_item_id" = NEW."order_item_id";
    IF used_quantity + NEW."quantity" > ordered OR used_amount + NEW."amount_minor" > paid THEN
        RAISE EXCEPTION 'claims would exceed what was ordered and paid for this item'
            USING ERRCODE = 'check_violation', CONSTRAINT = 'item_claim_lines_limit';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "item_claim_lines_limit" BEFORE INSERT ON "item_claim_lines"
    FOR EACH ROW EXECUTE FUNCTION "item_claim_lines_limit"();

-- ── Answers of the store and the courier ────────────────────────────────────────────────────────
CREATE TABLE "item_claim_answers" (
    "claim_id" UUID NOT NULL,
    "party" TEXT NOT NULL,
    "response" TEXT NOT NULL,
    "note" TEXT,
    "answered_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "item_claim_answers_pkey" PRIMARY KEY ("claim_id", "party")
);
ALTER TABLE "item_claim_answers"
    ADD CONSTRAINT "item_claim_answers_claim_id_fkey" FOREIGN KEY ("claim_id") REFERENCES "item_claims"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "item_claim_answers_values_check" CHECK (
        "party" IN ('STORE', 'COURIER') AND "response" IN ('AGREE', 'DISAGREE', 'UNSURE')
        AND ("note" IS NULL OR length("note") <= 500));

-- ── Sending the item instead (D-074j). Recorded only: no courier pay and no entry. ──────────────
CREATE TABLE "item_claim_replacements" (
    "claim_id" UUID NOT NULL,
    "note" TEXT,
    "offered_by" UUID NOT NULL,
    "offered_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "accepted" BOOLEAN,
    "responded_at" TIMESTAMPTZ(3),
    "outcome" TEXT,
    "outcome_source" TEXT,
    "outcome_by" UUID,
    "outcome_note" TEXT,
    "outcome_at" TIMESTAMPTZ(3),
    CONSTRAINT "item_claim_replacements_pkey" PRIMARY KEY ("claim_id")
);
ALTER TABLE "item_claim_replacements"
    ADD CONSTRAINT "item_claim_replacements_claim_id_fkey" FOREIGN KEY ("claim_id") REFERENCES "item_claims"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "item_claim_replacements_values_check" CHECK (
        ("accepted" IS NULL) = ("responded_at" IS NULL)
        AND ("outcome" IS NULL) = ("outcome_at" IS NULL)
        AND ("outcome" IS NULL) = ("outcome_source" IS NULL)
        AND ("outcome" IS NULL OR "outcome" IN ('DELIVERED', 'NOT_DELIVERED', 'WITHDRAWN'))
        AND ("outcome_source" IS NULL OR "outcome_source" IN ('CUSTOMER', 'STORE', 'STAFF', 'SYSTEM'))
        AND ("outcome" IS DISTINCT FROM 'DELIVERED' OR ("accepted" IS TRUE AND "outcome_source" IN ('CUSTOMER', 'STAFF')))
        AND ("note" IS NULL OR length("note") <= 500)
        AND ("outcome_note" IS NULL OR length("outcome_note") <= 500));

-- ── The decision: one person proposes, a different person approves ──────────────────────────────
CREATE TABLE "item_claim_proposals" (
    "id" UUID NOT NULL,
    "claim_id" UUID NOT NULL,
    "result" TEXT NOT NULL,
    "amount_minor" BIGINT NOT NULL,
    "merchant_debit_minor" BIGINT NOT NULL,
    "commission_minor" BIGINT NOT NULL,
    "expense_minor" BIGINT NOT NULL,
    "note" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PROPOSED',
    "proposed_by" UUID NOT NULL,
    "proposed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decided_by" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "decision_note" TEXT,
    CONSTRAINT "item_claim_proposals_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "item_claim_proposals_claim_id_idx" ON "item_claim_proposals"("claim_id");
CREATE UNIQUE INDEX "item_claim_proposals_open_key" ON "item_claim_proposals"("claim_id") WHERE "status" = 'PROPOSED';
CREATE UNIQUE INDEX "item_claim_proposals_approved_key" ON "item_claim_proposals"("claim_id") WHERE "status" = 'APPROVED';
ALTER TABLE "item_claim_proposals"
    ADD CONSTRAINT "item_claim_proposals_claim_id_fkey" FOREIGN KEY ("claim_id") REFERENCES "item_claims"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "item_claim_proposals_values_check" CHECK (
        "result" IN ('STORE_AT_FAULT', 'PLATFORM_AT_FAULT', 'NOT_PROVED', 'CAUSE_UNKNOWN')
        AND "status" IN ('PROPOSED', 'APPROVED', 'REJECTED', 'WITHDRAWN')
        AND length(btrim("note")) BETWEEN 3 AND 1000
        AND "merchant_debit_minor" >= 0 AND "commission_minor" >= 0 AND "expense_minor" >= 0
        AND "amount_minor" = "merchant_debit_minor" + "commission_minor" + "expense_minor"),
    ADD CONSTRAINT "item_claim_proposals_result_check" CHECK (
        CASE "result"
            WHEN 'STORE_AT_FAULT' THEN "expense_minor" = 0 AND "amount_minor" > 0
            WHEN 'PLATFORM_AT_FAULT' THEN "expense_minor" = "amount_minor" AND "amount_minor" > 0
            WHEN 'NOT_PROVED' THEN "amount_minor" = 0
            -- Goodwill, or nothing.
            ELSE "expense_minor" = "amount_minor"
        END),
    ADD CONSTRAINT "item_claim_proposals_decision_check" CHECK (
        ("status" = 'PROPOSED') = ("decided_at" IS NULL)
        AND ("decided_at" IS NULL) = ("decided_by" IS NULL)),
    -- Four eyes by user id, even for SUPER_ADMIN. The proposer may only withdraw.
    ADD CONSTRAINT "item_claim_proposals_four_eyes_check" CHECK (
        "status" NOT IN ('APPROVED', 'REJECTED') OR "decided_by" <> "proposed_by");

-- ── Review of the courier: two people, a finding only. Nothing is ever charged here. ────────────
CREATE TABLE "item_claim_courier_reviews" (
    "id" UUID NOT NULL,
    "claim_id" UUID NOT NULL,
    "finding" TEXT NOT NULL,
    "note" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PROPOSED',
    "proposed_by" UUID NOT NULL,
    "proposed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decided_by" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "decision_note" TEXT,
    CONSTRAINT "item_claim_courier_reviews_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "item_claim_courier_reviews_open_key" ON "item_claim_courier_reviews"("claim_id")
    WHERE "status" IN ('PROPOSED', 'CONFIRMED');
ALTER TABLE "item_claim_courier_reviews"
    ADD CONSTRAINT "item_claim_courier_reviews_claim_id_fkey" FOREIGN KEY ("claim_id") REFERENCES "item_claims"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "item_claim_courier_reviews_values_check" CHECK (
        "finding" IN ('AT_FAULT', 'NOT_AT_FAULT') AND "status" IN ('PROPOSED', 'CONFIRMED', 'REJECTED')
        AND length(btrim("note")) BETWEEN 3 AND 1000
        AND ("status" = 'PROPOSED') = ("decided_by" IS NULL)
        AND ("decided_by" IS NULL) = ("decided_at" IS NULL)
        AND ("decided_by" IS NULL OR "decided_by" <> "proposed_by"));

-- ── What may change ─────────────────────────────────────────────────────────────────────────────
CREATE FUNCTION "item_claim_records_immutable"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION '% is append-only (% not allowed)', TG_TABLE_NAME, TG_OP
        USING ERRCODE = 'insufficient_privilege';
END;
$$;
CREATE TRIGGER "item_claim_lines_immutable" BEFORE UPDATE OR DELETE ON "item_claim_lines"
    FOR EACH ROW EXECUTE FUNCTION "item_claim_records_immutable"();
CREATE TRIGGER "item_claim_answers_immutable" BEFORE UPDATE OR DELETE ON "item_claim_answers"
    FOR EACH ROW EXECUTE FUNCTION "item_claim_records_immutable"();

CREATE FUNCTION "item_claims_guard"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'claims are never deleted' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF TG_OP = 'INSERT' THEN
        IF NEW."status" <> 'OPEN' OR NEW."refund_id" IS NOT NULL THEN
            RAISE EXCEPTION 'a claim starts OPEN' USING ERRCODE = 'check_violation';
        END IF;
        RETURN NEW;
    END IF;
    IF (NEW."order_id", NEW."customer_id", NEW."merchant_id", NEW."store_id", NEW."market_id",
        NEW."currency", NEW."own_courier", NEW."kind", NEW."photo_file_id", NEW."whole_order",
        NEW."delivery_fee_minor", NEW."answers_due_at", NEW."claim_deadline", NEW."created_at")
       IS DISTINCT FROM
       (OLD."order_id", OLD."customer_id", OLD."merchant_id", OLD."store_id", OLD."market_id",
        OLD."currency", OLD."own_courier", OLD."kind", OLD."photo_file_id", OLD."whole_order",
        OLD."delivery_fee_minor", OLD."answers_due_at", OLD."claim_deadline", OLD."created_at")
       OR NEW."courier_id" IS DISTINCT FROM OLD."courier_id"
       OR NEW."note" IS DISTINCT FROM OLD."note" THEN
        RAISE EXCEPTION 'what was claimed is immutable' USING ERRCODE = 'check_violation';
    END IF;
    IF OLD."refund_id" IS NOT NULL AND NEW."refund_id" IS DISTINCT FROM OLD."refund_id" THEN
        RAISE EXCEPTION 'the claim''s refund is set once' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."status" <> OLD."status" AND NOT (
        (OLD."status" = 'OPEN' AND NEW."status" IN ('REPLACEMENT_OFFERED', 'PROPOSED'))
        OR (OLD."status" = 'REPLACEMENT_OFFERED' AND NEW."status" IN ('OPEN', 'REPLACEMENT_ACCEPTED', 'PROPOSED'))
        OR (OLD."status" = 'REPLACEMENT_ACCEPTED' AND NEW."status" IN ('OPEN', 'REPLACED'))
        OR (OLD."status" = 'PROPOSED' AND NEW."status" IN ('OPEN', 'DECIDED'))
    ) THEN
        RAISE EXCEPTION 'claim transition % -> % is not allowed', OLD."status", NEW."status"
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "item_claims_guard" BEFORE INSERT OR UPDATE OR DELETE ON "item_claims"
    FOR EACH ROW EXECUTE FUNCTION "item_claims_guard"();

CREATE FUNCTION "item_claim_replacements_guard"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'replacements are never deleted' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF OLD."outcome" IS NOT NULL THEN
        RAISE EXCEPTION 'a finished replacement is final' USING ERRCODE = 'check_violation';
    END IF;
    IF (NEW."claim_id", NEW."note", NEW."offered_by", NEW."offered_at")
       IS DISTINCT FROM (OLD."claim_id", OLD."note", OLD."offered_by", OLD."offered_at")
       OR (OLD."accepted" IS NOT NULL AND NEW."accepted" IS DISTINCT FROM OLD."accepted") THEN
        RAISE EXCEPTION 'what was offered and answered is immutable' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "item_claim_replacements_guard" BEFORE UPDATE OR DELETE ON "item_claim_replacements"
    FOR EACH ROW EXECUTE FUNCTION "item_claim_replacements_guard"();

CREATE FUNCTION "item_claim_decisions_guard"() RETURNS trigger
    LANGUAGE plpgsql AS $$
DECLARE
    before jsonb;
    after jsonb;
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION '% rows are never deleted', TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF OLD."status" <> 'PROPOSED' THEN
        RAISE EXCEPTION 'a decided proposal is final' USING ERRCODE = 'check_violation';
    END IF;
    before := to_jsonb(OLD) - ARRAY['status', 'decided_by', 'decided_at', 'decision_note'];
    after := to_jsonb(NEW) - ARRAY['status', 'decided_by', 'decided_at', 'decision_note'];
    IF before IS DISTINCT FROM after THEN
        RAISE EXCEPTION 'what was proposed is immutable' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "item_claim_proposals_guard" BEFORE UPDATE OR DELETE ON "item_claim_proposals"
    FOR EACH ROW EXECUTE FUNCTION "item_claim_decisions_guard"();
CREATE TRIGGER "item_claim_courier_reviews_guard" BEFORE UPDATE OR DELETE ON "item_claim_courier_reviews"
    FOR EACH ROW EXECUTE FUNCTION "item_claim_decisions_guard"();

CREATE TRIGGER "item_claims_no_truncate" BEFORE TRUNCATE ON "item_claims"
    FOR EACH STATEMENT EXECUTE FUNCTION "item_claim_records_immutable"();
CREATE TRIGGER "item_claim_lines_no_truncate" BEFORE TRUNCATE ON "item_claim_lines"
    FOR EACH STATEMENT EXECUTE FUNCTION "item_claim_records_immutable"();
CREATE TRIGGER "item_claim_answers_no_truncate" BEFORE TRUNCATE ON "item_claim_answers"
    FOR EACH STATEMENT EXECUTE FUNCTION "item_claim_records_immutable"();
CREATE TRIGGER "item_claim_replacements_no_truncate" BEFORE TRUNCATE ON "item_claim_replacements"
    FOR EACH STATEMENT EXECUTE FUNCTION "item_claim_records_immutable"();
CREATE TRIGGER "item_claim_proposals_no_truncate" BEFORE TRUNCATE ON "item_claim_proposals"
    FOR EACH STATEMENT EXECUTE FUNCTION "item_claim_records_immutable"();
CREATE TRIGGER "item_claim_courier_reviews_no_truncate" BEFORE TRUNCATE ON "item_claim_courier_reviews"
    FOR EACH STATEMENT EXECUTE FUNCTION "item_claim_records_immutable"();
REVOKE DELETE, TRUNCATE ON "item_claims", "item_claim_lines", "item_claim_answers",
    "item_claim_replacements", "item_claim_proposals", "item_claim_courier_reviews" FROM app_runtime;
REVOKE UPDATE ON "item_claim_lines", "item_claim_answers" FROM app_runtime;

-- ── refund_requests: a cash refund of a claim ───────────────────────────────────────────────────
ALTER TABLE "refund_requests" ADD COLUMN "item_claim_id" UUID;
ALTER TABLE "refund_requests" ADD CONSTRAINT "refund_requests_item_claim_id_fkey"
    FOREIGN KEY ("item_claim_id") REFERENCES "item_claims"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- One liability per claim; a retry of a failed payment continues it.
CREATE UNIQUE INDEX "refund_requests_item_claim_root_key" ON "refund_requests"("item_claim_id")
    WHERE "supersedes_refund_id" IS NULL AND "status" IN ('PROPOSED', 'APPROVED');

ALTER TABLE "refund_requests"
    DROP CONSTRAINT "refund_requests_values_check",
    DROP CONSTRAINT "refund_requests_method_check";
ALTER TABLE "refund_requests"
    ADD CONSTRAINT "refund_requests_values_check" CHECK (
        "status" IN ('PROPOSED', 'APPROVED', 'REJECTED', 'CANCELLED')
        AND "currency" ~ '^[A-Z]{3}$'
        AND "amount_minor" BETWEEN 1 AND 1000000000000000
        AND "reason_code" IN ('ITEM_MISSING', 'ITEM_DAMAGED', 'WRONG_ITEM', 'QUALITY_COMPLAINT',
            'LATE_DELIVERY', 'FULFILMENT_FAILED', 'DUPLICATE_CHARGE_REVIEW', 'GOODWILL', 'OTHER',
            'CASH_OVERPAYMENT_KEPT', 'ITEM_CLAIM')
        AND length(btrim("note")) BETWEEN 3 AND 1000
        AND ("allocation" IS NULL OR jsonb_typeof("allocation") = 'object')),
    ADD CONSTRAINT "refund_requests_method_check" CHECK (
        "method" IN ('PROVIDER', 'CASH')
        AND ("method" = 'PROVIDER') = ("attempt_id" IS NOT NULL)
        -- The kept overpayment, or a decided claim (D-031 stays open).
        AND ("method" = 'CASH') = ("reason_code" IN ('CASH_OVERPAYMENT_KEPT', 'ITEM_CLAIM'))
        AND ("reason_code" = 'ITEM_CLAIM') = ("item_claim_id" IS NOT NULL)
        AND ("method" = 'PROVIDER' OR "allocation" IS NULL));

CREATE FUNCTION "refund_requests_claim_frozen"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF NEW."item_claim_id" IS DISTINCT FROM OLD."item_claim_id" THEN
        RAISE EXCEPTION 'refund request material fields are immutable' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "refund_requests_claim_frozen" BEFORE UPDATE ON "refund_requests"
    FOR EACH ROW EXECUTE FUNCTION "refund_requests_claim_frozen"();

-- ── refunds: the liability of a claim ───────────────────────────────────────────────────────────
ALTER TABLE "refunds"
    DROP CONSTRAINT "refunds_values_check",
    DROP CONSTRAINT "refunds_cash_check";
ALTER TABLE "refunds"
    ADD CONSTRAINT "refunds_values_check" CHECK (
        "method" IN ('PROVIDER', 'CASH')
        AND "currency" ~ '^[A-Z]{3}$'
        AND "amount_minor" BETWEEN 1 AND 1000000000000000
        AND "origin" IN ('AUTOMATIC', 'MANUAL')
        AND "liability" IN ('PREPAYMENT', 'COMPLETED', 'UNAPPLIED_IDENTIFIED', 'UNAPPLIED_RECEIPT',
            'CASH_OVERPAYMENT', 'ITEM_CLAIM')
        AND "reason_code" IN ('ORDER_CANCELLED', 'ORDER_REJECTED', 'ORDER_EXPIRED', 'UNAPPLIED_CAPTURE',
            'AMENDMENT_REDUCTION', 'STAFF_CANCELLATION', 'FULFILMENT_FAILED', 'ITEM_MISSING',
            'ITEM_DAMAGED', 'WRONG_ITEM', 'QUALITY_COMPLAINT', 'LATE_DELIVERY',
            'DUPLICATE_CHARGE_REVIEW', 'GOODWILL', 'OTHER', 'CASH_OVERPAYMENT_KEPT', 'ITEM_CLAIM')),
    ADD CONSTRAINT "refunds_cash_check" CHECK (
        ("method" = 'CASH') = ("liability" IN ('CASH_OVERPAYMENT', 'ITEM_CLAIM'))
        AND ("liability" = 'CASH_OVERPAYMENT') = ("reason_code" = 'CASH_OVERPAYMENT_KEPT')
        AND ("liability" = 'ITEM_CLAIM') = ("reason_code" = 'ITEM_CLAIM')
        AND ("method" <> 'CASH' OR ("origin" = 'MANUAL' AND "provider_refund_ref" IS NULL
             AND "status" <> 'UNKNOWN')));

-- The cash insert rules move to their own function; the earlier overpayment rules are unchanged
-- except that they now count overpayment refunds only.
CREATE FUNCTION "refunds_cash_insert"(refund "refunds") RETURNS void
    LANGUAGE plpgsql AS $$
DECLARE
    pay record;
    req record;
    prev record;
    booked bigint;
BEGIN
    -- The row lock serializes two cash refunds of one payment, whoever inserts them.
    SELECT "method", "status", "collection_outcome", "order_id", "market_id", "currency",
           "collected_minor", "expected_minor"
      INTO pay FROM "payments" WHERE "id" = refund."payment_id" FOR UPDATE;
    IF NOT FOUND OR pay."method" <> 'CASH' OR pay."status" <> 'COLLECTED' THEN
        RAISE EXCEPTION 'a cash refund needs collected cash' USING ERRCODE = 'check_violation';
    END IF;
    IF refund."liability" = 'CASH_OVERPAYMENT' AND pay."collection_outcome" IS DISTINCT FROM 'OVER' THEN
        RAISE EXCEPTION 'a cash refund needs a collected cash overpayment' USING ERRCODE = 'check_violation';
    END IF;
    IF pay."order_id" <> refund."order_id" OR pay."market_id" <> refund."market_id"
       OR pay."currency" <> refund."currency" THEN
        RAISE EXCEPTION 'refund order, market and currency must equal the payment''s'
            USING ERRCODE = 'check_violation';
    END IF;
    SELECT "item_claim_id" INTO req FROM "refund_requests" q
     WHERE q."id" = refund."refund_request_id" AND q."method" = 'CASH'
       AND q."payment_id" = refund."payment_id" AND q."amount_minor" = refund."amount_minor"
       AND q."reason_code" = refund."reason_code";
    IF NOT FOUND THEN
        RAISE EXCEPTION 'a cash refund needs its own cash proposal' USING ERRCODE = 'check_violation';
    END IF;
    IF refund."supersedes_refund_id" IS NOT NULL THEN
        SELECT "method", "status", "payment_id", "amount_minor", "root_refund_id", "liability"
          INTO prev FROM "refunds" WHERE "id" = refund."supersedes_refund_id";
        -- D-031 (open): a failed PROVIDER refund is never repaid in cash.
        IF NOT FOUND OR prev."method" <> 'CASH' OR prev."status" <> 'FAILED'
           OR prev."payment_id" <> refund."payment_id"
           OR prev."amount_minor" <> refund."amount_minor"
           OR prev."root_refund_id" <> refund."root_refund_id"
           OR prev."liability" <> refund."liability" THEN
            RAISE EXCEPTION 'a superseding cash refund continues one FAILED cash refund of the same payment and amount'
                USING ERRCODE = 'check_violation';
        END IF;
        RETURN;
    END IF;
    -- Every root counts, whatever its status: a FAILED one keeps its liability.
    SELECT COALESCE(SUM("amount_minor"), 0) INTO booked FROM "refunds"
     WHERE "payment_id" = refund."payment_id" AND "liability" = refund."liability"
       AND "root_refund_id" = "id";
    IF refund."liability" = 'CASH_OVERPAYMENT' THEN
        IF booked + refund."amount_minor" > pay."collected_minor" - pay."expected_minor" THEN
            RAISE EXCEPTION 'cash refunds would exceed the overpayment'
                USING ERRCODE = 'check_violation', CONSTRAINT = 'refunds_cash_overpayment_limit';
        END IF;
        RETURN;
    END IF;
    -- A claim: never more than was paid for the order, and only what a second person approved.
    IF booked + refund."amount_minor" > LEAST(pay."collected_minor", pay."expected_minor") THEN
        RAISE EXCEPTION 'claim refunds would exceed what was paid'
            USING ERRCODE = 'check_violation', CONSTRAINT = 'refunds_item_claim_limit';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM "item_claims" c JOIN "item_claim_proposals" p ON p."claim_id" = c."id"
         WHERE c."id" = req."item_claim_id" AND c."order_id" = refund."order_id"
           AND p."status" = 'APPROVED' AND p."amount_minor" = refund."amount_minor") THEN
        RAISE EXCEPTION 'a claim refund needs its approved decision' USING ERRCODE = 'check_violation';
    END IF;
END;
$$;

CREATE OR REPLACE FUNCTION "refunds_guard"() RETURNS trigger
    LANGUAGE plpgsql AS $$
DECLARE
    att record;
    prev record;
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
            PERFORM "refunds_cash_insert"(NEW);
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
