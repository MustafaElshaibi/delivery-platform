-- T-SETTLEMENT-009 (part 1; D-012, D-074): the courier hands cash in order by order, gets a
-- numbered receipt and answers it. No ledger change. Owner: payments.

-- The receipt number (shown as CR-000123) comes from a sequence. Gaps are allowed: a rolled-back
-- hand-in uses up a number. GENERATED ALWAYS, so nothing can choose a number.
ALTER TABLE "courier_cash_handovers" ADD COLUMN "receipt_number" BIGINT GENERATED ALWAYS AS IDENTITY;
CREATE UNIQUE INDEX "courier_cash_handovers_receipt_number_key" ON "courier_cash_handovers"("receipt_number");

-- Couriers are asked to confirm hand-ins recorded from now on. Older ones are not: nobody can
-- remember them, and they would fill Finance's unanswered list on the first day.
ALTER TABLE "courier_cash_handovers" ADD COLUMN "answer_requested" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "courier_cash_handovers" ALTER COLUMN "answer_requested" SET DEFAULT true;

CREATE TYPE "CashHandInAnswerKind" AS ENUM ('CONFIRMED', 'DISPUTED');

-- Which collected payment a hand-in or a declared remittance shortage covers, and how much.
CREATE TABLE "courier_cash_coverage" (
    "id" UUID NOT NULL,
    "payment_id" UUID NOT NULL,
    "handover_id" UUID,
    "discrepancy_id" UUID,
    "courier_id" UUID NOT NULL,
    "market_id" UUID NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "amount_minor" BIGINT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "courier_cash_coverage_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "courier_cash_coverage_handover_id_payment_id_key" ON "courier_cash_coverage"("handover_id", "payment_id");
CREATE UNIQUE INDEX "courier_cash_coverage_discrepancy_id_payment_id_key" ON "courier_cash_coverage"("discrepancy_id", "payment_id");
CREATE INDEX "courier_cash_coverage_payment_id_idx" ON "courier_cash_coverage"("payment_id");
CREATE INDEX "courier_cash_coverage_courier_id_market_id_idx" ON "courier_cash_coverage"("courier_id", "market_id");
ALTER TABLE "courier_cash_coverage"
    ADD CONSTRAINT "courier_cash_coverage_payment_id_fkey" FOREIGN KEY ("payment_id")
        REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "courier_cash_coverage_handover_id_fkey" FOREIGN KEY ("handover_id")
        REFERENCES "courier_cash_handovers"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "courier_cash_coverage_discrepancy_id_fkey" FOREIGN KEY ("discrepancy_id")
        REFERENCES "cash_discrepancies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- The courier's answer to a hand-in: one, never changed.
CREATE TABLE "courier_cash_handover_answers" (
    "handover_id" UUID NOT NULL,
    "courier_id" UUID NOT NULL,
    "answer" "CashHandInAnswerKind" NOT NULL,
    "claimed_minor" BIGINT,
    "note" TEXT,
    "answered_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "courier_cash_handover_answers_pkey" PRIMARY KEY ("handover_id"),
    CONSTRAINT "courier_cash_handover_answers_handover_id_fkey" FOREIGN KEY ("handover_id")
        REFERENCES "courier_cash_handovers"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "courier_cash_handover_answers_courier_id_idx" ON "courier_cash_handover_answers"("courier_id");

-- A second person's note that a disputed hand-in was looked at. It changes no money.
CREATE TABLE "courier_cash_dispute_reviews" (
    "handover_id" UUID NOT NULL,
    "reviewed_by" UUID NOT NULL,
    "note" TEXT NOT NULL,
    "reviewed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "courier_cash_dispute_reviews_pkey" PRIMARY KEY ("handover_id"),
    CONSTRAINT "courier_cash_dispute_reviews_handover_id_fkey" FOREIGN KEY ("handover_id")
        REFERENCES "courier_cash_handovers"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- ── Hand-written ────────────────────────────────────────────────────────────

-- Four eyes: nobody records their own hand-in. NOT VALID: rows from before this rule stay.
ALTER TABLE "courier_cash_handovers"
    ADD CONSTRAINT "courier_cash_handovers_not_self_check" CHECK ("received_by" <> "courier_id") NOT VALID;

ALTER TABLE "courier_cash_coverage"
    ADD CONSTRAINT "courier_cash_coverage_source_check" CHECK (num_nonnulls("handover_id", "discrepancy_id") = 1),
    ADD CONSTRAINT "courier_cash_coverage_amount_check" CHECK ("amount_minor" > 0),
    ADD CONSTRAINT "courier_cash_coverage_currency_check" CHECK ("currency" ~ '^[A-Z]{3}$');

ALTER TABLE "courier_cash_handover_answers"
    ADD CONSTRAINT "courier_cash_handover_answers_shape_check" CHECK (
        ("answer" = 'CONFIRMED' AND "claimed_minor" IS NULL AND "note" IS NULL)
        OR ("answer" = 'DISPUTED' AND "claimed_minor" IS NOT NULL AND "claimed_minor" >= 0
            AND "note" IS NOT NULL AND length(trim("note")) >= 3 AND length("note") <= 500));
ALTER TABLE "courier_cash_dispute_reviews"
    ADD CONSTRAINT "courier_cash_dispute_reviews_note_check"
        CHECK (length(trim("note")) >= 3 AND length("note") <= 500);

-- A covered row is this courier's platform cash in this market and currency, the source matches
-- it, and one payment is never covered beyond what was collected. The payment row lock
-- serializes two writers of the same payment.
CREATE FUNCTION "courier_cash_coverage_guard"() RETURNS trigger
    LANGUAGE plpgsql AS $$
DECLARE
    pay record;
    src record;
    covered numeric;
BEGIN
    SELECT "method", "status", "cash_custody", "collected_by", "market_id", "currency", "collected_minor"
      INTO pay FROM "payments" WHERE "id" = NEW."payment_id" FOR NO KEY UPDATE;
    IF NOT FOUND OR pay."method" <> 'CASH' OR pay."status" <> 'COLLECTED'
       OR pay."cash_custody" IS DISTINCT FROM 'PLATFORM'
       OR pay."collected_by" IS DISTINCT FROM NEW."courier_id"
       OR pay."market_id" <> NEW."market_id" OR pay."currency" <> NEW."currency" THEN
        RAISE EXCEPTION 'coverage needs this courier''s collected platform cash in this market and currency'
            USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."handover_id" IS NOT NULL THEN
        SELECT "courier_id", "market_id", "currency" INTO src
          FROM "courier_cash_handovers" WHERE "id" = NEW."handover_id";
    ELSE
        SELECT "courier_id", "market_id", "currency" INTO src
          FROM "cash_discrepancies"
         WHERE "id" = NEW."discrepancy_id" AND "kind" = 'COURIER_REMITTANCE_SHORTAGE';
    END IF;
    IF NOT FOUND OR src."courier_id" <> NEW."courier_id" OR src."market_id" <> NEW."market_id"
       OR src."currency" <> NEW."currency" THEN
        RAISE EXCEPTION 'coverage courier, market and currency must equal its source''s'
            USING ERRCODE = 'check_violation';
    END IF;
    SELECT COALESCE(SUM("amount_minor"), 0) INTO covered
      FROM "courier_cash_coverage" WHERE "payment_id" = NEW."payment_id";
    IF covered + NEW."amount_minor" > pay."collected_minor" THEN
        RAISE EXCEPTION 'a payment cannot be covered beyond what was collected'
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "courier_cash_coverage_guard" BEFORE INSERT ON "courier_cash_coverage"
    FOR EACH ROW EXECUTE FUNCTION "courier_cash_coverage_guard"();

-- At commit, every hand-in and remittance shortage is covered exactly.
CREATE FUNCTION "courier_cash_coverage_total"("source_handover" uuid, "source_discrepancy" uuid)
    RETURNS void LANGUAGE plpgsql AS $$
DECLARE
    want numeric;
    got numeric;
BEGIN
    IF "source_handover" IS NOT NULL THEN
        SELECT "amount_minor" INTO want FROM "courier_cash_handovers" WHERE "id" = "source_handover";
        SELECT COALESCE(SUM("amount_minor"), 0) INTO got
          FROM "courier_cash_coverage" WHERE "handover_id" = "source_handover";
    ELSE
        SELECT -"difference_minor" INTO want FROM "cash_discrepancies" WHERE "id" = "source_discrepancy";
        SELECT COALESCE(SUM("amount_minor"), 0) INTO got
          FROM "courier_cash_coverage" WHERE "discrepancy_id" = "source_discrepancy";
    END IF;
    IF got IS DISTINCT FROM want THEN
        RAISE EXCEPTION 'coverage % does not equal the hand-in or shortage amount %', got, want
            USING ERRCODE = 'check_violation';
    END IF;
END;
$$;
CREATE FUNCTION "courier_cash_coverage_total_row"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF TG_TABLE_NAME = 'courier_cash_coverage' THEN
        PERFORM "courier_cash_coverage_total"(NEW."handover_id", NEW."discrepancy_id");
    ELSIF TG_TABLE_NAME = 'courier_cash_handovers' THEN
        PERFORM "courier_cash_coverage_total"(NEW."id", NULL);
    ELSE
        PERFORM "courier_cash_coverage_total"(NULL, NEW."id");
    END IF;
    RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER "courier_cash_coverage_total" AFTER INSERT ON "courier_cash_coverage"
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "courier_cash_coverage_total_row"();
CREATE CONSTRAINT TRIGGER "courier_cash_handovers_covered" AFTER INSERT ON "courier_cash_handovers"
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "courier_cash_coverage_total_row"();
CREATE CONSTRAINT TRIGGER "cash_discrepancies_covered" AFTER INSERT ON "cash_discrepancies"
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW."kind" = 'COURIER_REMITTANCE_SHORTAGE')
    EXECUTE FUNCTION "courier_cash_coverage_total_row"();

-- What coverage relies on stays fixed once cash is collected (the amounts and custody already are).
CREATE FUNCTION "payments_cash_holder_guard"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF OLD."method" = 'CASH' AND OLD."status" = 'COLLECTED'
       AND (NEW."collected_by" IS DISTINCT FROM OLD."collected_by"
            OR NEW."market_id" <> OLD."market_id" OR NEW."currency" <> OLD."currency"
            OR NEW."status" <> OLD."status" OR NEW."method" <> OLD."method") THEN
        RAISE EXCEPTION 'who holds collected cash is final' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "payments_cash_holder_guard" BEFORE UPDATE ON "payments"
    FOR EACH ROW EXECUTE FUNCTION "payments_cash_holder_guard"();

-- The answer is the courier's own and, when disputed, names a different amount.
CREATE FUNCTION "courier_cash_handover_answers_guard"() RETURNS trigger
    LANGUAGE plpgsql AS $$
DECLARE
    h record;
BEGIN
    SELECT "courier_id", "amount_minor" INTO h FROM "courier_cash_handovers" WHERE "id" = NEW."handover_id";
    IF NOT FOUND OR h."courier_id" <> NEW."courier_id" THEN
        RAISE EXCEPTION 'only the courier who handed in answers' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."claimed_minor" = h."amount_minor" THEN
        RAISE EXCEPTION 'a dispute names a different amount' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "courier_cash_handover_answers_guard" BEFORE INSERT ON "courier_cash_handover_answers"
    FOR EACH ROW EXECUTE FUNCTION "courier_cash_handover_answers_guard"();

CREATE FUNCTION "courier_cash_dispute_reviews_guard"() RETURNS trigger
    LANGUAGE plpgsql AS $$
DECLARE
    h record;
BEGIN
    SELECT h2."courier_id", h2."received_by", a."answer" INTO h
      FROM "courier_cash_handovers" h2
      JOIN "courier_cash_handover_answers" a ON a."handover_id" = h2."id"
     WHERE h2."id" = NEW."handover_id";
    IF NOT FOUND OR h."answer" <> 'DISPUTED' THEN
        RAISE EXCEPTION 'only a disputed hand-in is reviewed' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."reviewed_by" = h."received_by" OR NEW."reviewed_by" = h."courier_id" THEN
        RAISE EXCEPTION 'a second person reviews a dispute' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "courier_cash_dispute_reviews_guard" BEFORE INSERT ON "courier_cash_dispute_reviews"
    FOR EACH ROW EXECUTE FUNCTION "courier_cash_dispute_reviews_guard"();

-- Append-only for every role.
CREATE FUNCTION "courier_cash_records_immutable"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'courier cash records are append-only (%)', TG_OP USING ERRCODE = 'insufficient_privilege';
END;
$$;
CREATE TRIGGER "courier_cash_coverage_immutable" BEFORE UPDATE OR DELETE ON "courier_cash_coverage"
    FOR EACH ROW EXECUTE FUNCTION "courier_cash_records_immutable"();
CREATE TRIGGER "courier_cash_coverage_no_truncate" BEFORE TRUNCATE ON "courier_cash_coverage"
    FOR EACH STATEMENT EXECUTE FUNCTION "courier_cash_records_immutable"();
CREATE TRIGGER "courier_cash_handover_answers_immutable" BEFORE UPDATE OR DELETE ON "courier_cash_handover_answers"
    FOR EACH ROW EXECUTE FUNCTION "courier_cash_records_immutable"();
CREATE TRIGGER "courier_cash_handover_answers_no_truncate" BEFORE TRUNCATE ON "courier_cash_handover_answers"
    FOR EACH STATEMENT EXECUTE FUNCTION "courier_cash_records_immutable"();
CREATE TRIGGER "courier_cash_dispute_reviews_immutable" BEFORE UPDATE OR DELETE ON "courier_cash_dispute_reviews"
    FOR EACH ROW EXECUTE FUNCTION "courier_cash_records_immutable"();
CREATE TRIGGER "courier_cash_dispute_reviews_no_truncate" BEFORE TRUNCATE ON "courier_cash_dispute_reviews"
    FOR EACH STATEMENT EXECUTE FUNCTION "courier_cash_records_immutable"();
REVOKE UPDATE, DELETE, TRUNCATE ON "courier_cash_coverage", "courier_cash_handover_answers",
    "courier_cash_dispute_reviews" FROM app_runtime;

-- ── Backfill: existing hand-ins and remittance shortages cover the oldest cash first ──
-- Per courier, market and currency, the collected cash and what left the courier's hand are laid
-- end to end in time order; a source covers the payments its interval overlaps. Only sources
-- with no coverage yet, against what is still open.
-- BACKFILL START
WITH "open_payments" AS (
    SELECT p."id" AS "payment_id", p."collected_by" AS "courier_id", p."market_id", p."currency",
           p."collected_at",
           p."collected_minor" - COALESCE(
               (SELECT SUM(c."amount_minor") FROM "courier_cash_coverage" c WHERE c."payment_id" = p."id"), 0) AS "open"
      FROM "payments" p
     WHERE p."method" = 'CASH' AND p."status" = 'COLLECTED' AND p."cash_custody" = 'PLATFORM'
       AND p."collected_by" IS NOT NULL
), "owed" AS (
    SELECT o.*,
           SUM(o."open") OVER w - o."open" AS "start_at",
           SUM(o."open") OVER w AS "end_at"
      FROM "open_payments" o
     WHERE o."open" > 0
    WINDOW w AS (PARTITION BY o."courier_id", o."market_id", o."currency"
                 ORDER BY o."collected_at", o."payment_id" ROWS UNBOUNDED PRECEDING)
), "sources" AS (
    SELECT h."id" AS "handover_id", NULL::uuid AS "discrepancy_id", h."courier_id", h."market_id",
           h."currency", h."amount_minor"::numeric AS "amount", h."created_at", 0 AS "rank", h."id" AS "tie"
      FROM "courier_cash_handovers" h
     WHERE NOT EXISTS (SELECT 1 FROM "courier_cash_coverage" c WHERE c."handover_id" = h."id")
    UNION ALL
    SELECT NULL::uuid, d."id", d."courier_id", d."market_id", d."currency",
           (-d."difference_minor")::numeric, d."created_at", 1, d."id"
      FROM "cash_discrepancies" d
     WHERE d."kind" = 'COURIER_REMITTANCE_SHORTAGE'
       AND NOT EXISTS (SELECT 1 FROM "courier_cash_coverage" c WHERE c."discrepancy_id" = d."id")
), "left_hand" AS (
    SELECT s.*,
           SUM(s."amount") OVER w - s."amount" AS "start_at",
           SUM(s."amount") OVER w AS "end_at"
      FROM "sources" s
    WINDOW w AS (PARTITION BY s."courier_id", s."market_id", s."currency"
                 ORDER BY s."created_at", s."rank", s."tie" ROWS UNBOUNDED PRECEDING)
)
INSERT INTO "courier_cash_coverage"
    ("id", "payment_id", "handover_id", "discrepancy_id", "courier_id", "market_id", "currency", "amount_minor")
SELECT gen_random_uuid(), o."payment_id", l."handover_id", l."discrepancy_id", o."courier_id",
       o."market_id", o."currency",
       (LEAST(o."end_at", l."end_at") - GREATEST(o."start_at", l."start_at"))::bigint
  FROM "owed" o
  JOIN "left_hand" l
    ON l."courier_id" = o."courier_id" AND l."market_id" = o."market_id" AND l."currency" = o."currency"
   AND o."start_at" < l."end_at" AND l."start_at" < o."end_at"
 ORDER BY o."payment_id";
-- BACKFILL END

-- Fail closed: no hand-in or shortage may be left uncovered.
DO $$
DECLARE
    r record;
BEGIN
    FOR r IN SELECT "id" FROM "courier_cash_handovers" LOOP
        PERFORM "courier_cash_coverage_total"(r."id", NULL);
    END LOOP;
    FOR r IN SELECT "id" FROM "cash_discrepancies" WHERE "kind" = 'COURIER_REMITTANCE_SHORTAGE' LOOP
        PERFORM "courier_cash_coverage_total"(NULL, r."id");
    END LOOP;
END;
$$;
