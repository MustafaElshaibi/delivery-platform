-- T-SETTLEMENT-008 (D-074e, D-074h, D-173a to D-173h): the office and courier cash records. Every
-- record is made by one person and decided by another; the ledger postings are made by the
-- application in the same transaction as the record. Additive: no applied migration is edited.

CREATE TABLE "office_cash_records" (
    "id" UUID NOT NULL,
    "market_id" UUID NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "type" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PROPOSED',
    "amount_minor" BIGINT NOT NULL,
    "parent_id" UUID,
    "discrepancy_id" UUID,
    "courier_id" UUID,
    "employee_id" UUID,
    "counted_minor" BIGINT,
    "book_minor" BIGINT,
    "resolution" TEXT,
    "direction" TEXT,
    "money_place" TEXT,
    "bank_name" TEXT,
    "bank_reference" TEXT,
    "bank_received_minor" BIGINT,
    "returned_minor" BIGINT,
    "beneficiary" TEXT,
    "reason" TEXT NOT NULL,
    "evidence_file_id" UUID,
    "decision_evidence_file_id" UUID,
    "proposed_by" UUID NOT NULL,
    "decided_by" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "reject_reason" TEXT,
    "departure_transaction_id" UUID,
    "posting_transaction_id" UUID,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "office_cash_records_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "office_cash_records_market_id_type_status_idx" ON "office_cash_records"("market_id", "type", "status");
CREATE INDEX "office_cash_records_parent_id_idx" ON "office_cash_records"("parent_id");
CREATE INDEX "office_cash_records_discrepancy_id_idx" ON "office_cash_records"("discrepancy_id");
CREATE INDEX "office_cash_records_courier_id_market_id_idx" ON "office_cash_records"("courier_id", "market_id");
CREATE UNIQUE INDEX "office_cash_records_departure_transaction_id_key" ON "office_cash_records"("departure_transaction_id");
CREATE UNIQUE INDEX "office_cash_records_posting_transaction_id_key" ON "office_cash_records"("posting_transaction_id");

ALTER TABLE "office_cash_records" ADD CONSTRAINT "office_cash_records_market_id_fkey" FOREIGN KEY ("market_id") REFERENCES "markets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "office_cash_records" ADD CONSTRAINT "office_cash_records_parent_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "office_cash_records"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "office_cash_records" ADD CONSTRAINT "office_cash_records_discrepancy_id_fkey" FOREIGN KEY ("discrepancy_id") REFERENCES "cash_discrepancies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "office_cash_records" ADD CONSTRAINT "office_cash_records_departure_transaction_id_fkey" FOREIGN KEY ("departure_transaction_id") REFERENCES "ledger_transactions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "office_cash_records" ADD CONSTRAINT "office_cash_records_posting_transaction_id_fkey" FOREIGN KEY ("posting_transaction_id") REFERENCES "ledger_transactions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ── Values and shapes ───────────────────────────────────────────────────────────────────────────
ALTER TABLE "office_cash_records"
    ADD CONSTRAINT "office_cash_records_values_check" CHECK (
        "currency" ~ '^[A-Z]{3}$'
        AND "type" IN ('BANK_DEPOSIT', 'OFFICE_COUNT', 'SHORTAGE_RESOLUTION', 'OVERAGE_RETURN',
                       'DEBT_REPAYMENT', 'SHORTAGE_PAYMENT', 'EXTRA_CASH', 'EXTRA_CASH_RETURN',
                       'COMPANY_TRANSFER', 'BANK_CHARGE', 'REVERSAL')
        AND "status" IN ('PROPOSED', 'CONFIRMED', 'REJECTED')
        -- A count that matches the books is still a record: its difference is zero.
        AND "amount_minor" BETWEEN 0 AND 1000000000000000
        AND ("amount_minor" > 0 OR "type" = 'OFFICE_COUNT')
        AND length(btrim("reason")) BETWEEN 3 AND 500
        AND ("reject_reason" IS NULL OR length(btrim("reject_reason")) BETWEEN 3 AND 500)
        AND ("beneficiary" IS NULL OR length(btrim("beneficiary")) BETWEEN 3 AND 200)
        AND ("bank_reference" IS NULL OR length(btrim("bank_reference")) BETWEEN 3 AND 100)
        AND "version" >= 1),
    ADD CONSTRAINT "office_cash_records_shape_check" CHECK (
        (("type" IN ('SHORTAGE_RESOLUTION', 'OVERAGE_RETURN', 'EXTRA_CASH_RETURN', 'REVERSAL'))
            = ("parent_id" IS NOT NULL))
        AND (("type" = 'SHORTAGE_PAYMENT') = ("discrepancy_id" IS NOT NULL))
        AND ("type" NOT IN ('DEBT_REPAYMENT', 'SHORTAGE_PAYMENT', 'EXTRA_CASH', 'EXTRA_CASH_RETURN')
             OR "courier_id" IS NOT NULL)
        AND ("courier_id" IS NULL
             OR "type" IN ('DEBT_REPAYMENT', 'SHORTAGE_PAYMENT', 'EXTRA_CASH', 'EXTRA_CASH_RETURN'))
        AND (("type" = 'OFFICE_COUNT') = ("counted_minor" IS NOT NULL))
        AND (("type" = 'OFFICE_COUNT') = ("book_minor" IS NOT NULL))
        AND ("type" <> 'OFFICE_COUNT'
             OR ("counted_minor" >= 0 AND "amount_minor" = abs("counted_minor" - "book_minor")))
        AND (("type" = 'SHORTAGE_RESOLUTION') = ("resolution" IS NOT NULL))
        AND ("resolution" IS NULL OR "resolution" IN ('LOSS', 'EMPLOYEE_DEBT'))
        AND (("resolution" IS NOT DISTINCT FROM 'EMPLOYEE_DEBT') = ("employee_id" IS NOT NULL))
        -- A debt needs proof of fault (D-173b).
        AND ("resolution" IS DISTINCT FROM 'EMPLOYEE_DEBT' OR "evidence_file_id" IS NOT NULL)
        AND (("type" = 'COMPANY_TRANSFER') = ("direction" IS NOT NULL))
        AND (("type" = 'COMPANY_TRANSFER') = ("money_place" IS NOT NULL))
        AND ("direction" IS NULL OR "direction" IN ('OUT', 'IN'))
        AND ("money_place" IS NULL OR "money_place" IN ('OFFICE', 'BANK'))
        AND ("type" NOT IN ('COMPANY_TRANSFER', 'BANK_CHARGE', 'OVERAGE_RETURN', 'EXTRA_CASH_RETURN')
             OR "evidence_file_id" IS NOT NULL)
        AND ("type" NOT IN ('OVERAGE_RETURN', 'EXTRA_CASH_RETURN') OR "beneficiary" IS NOT NULL)
        AND ("type" NOT IN ('BANK_CHARGE', 'COMPANY_TRANSFER') OR "bank_reference" IS NOT NULL)
        AND ("type" NOT IN ('BANK_DEPOSIT', 'BANK_CHARGE') OR "bank_name" IS NOT NULL)),
    -- Two different people (by user id; no role bypasses a CHECK), and never the courier or the
    -- employee the record is about.
    ADD CONSTRAINT "office_cash_records_four_eyes_check" CHECK (
        ("decided_by" IS NULL OR "decided_by" <> "proposed_by")
        AND ("courier_id" IS NULL
             OR ("proposed_by" <> "courier_id" AND "decided_by" IS DISTINCT FROM "courier_id"))
        AND ("employee_id" IS NULL
             OR ("proposed_by" <> "employee_id" AND "decided_by" IS DISTINCT FROM "employee_id"))),
    ADD CONSTRAINT "office_cash_records_state_check" CHECK (
        (("status" = 'PROPOSED') = ("decided_by" IS NULL))
        AND (("decided_by" IS NULL) = ("decided_at" IS NULL))
        AND (("status" = 'REJECTED') = ("reject_reason" IS NOT NULL))
        -- D-173a: a deposit leaves the office when it is recorded, and only the bank ends it.
        AND (("type" = 'BANK_DEPOSIT') = ("departure_transaction_id" IS NOT NULL))
        AND ("type" <> 'BANK_DEPOSIT' OR "status" <> 'REJECTED')
        AND (("type" = 'BANK_DEPOSIT' AND "status" = 'CONFIRMED') = ("bank_received_minor" IS NOT NULL))
        AND (("bank_received_minor" IS NULL) = ("returned_minor" IS NULL))
        AND ("bank_received_minor" IS NULL
             OR ("bank_received_minor" >= 0 AND "returned_minor" >= 0
                 AND "bank_received_minor" + "returned_minor" <= "amount_minor"
                 AND "decision_evidence_file_id" IS NOT NULL))
        -- A posting exists exactly for a confirmed record that moved money (a reversal has its
        -- reversing transactions instead).
        AND ("posting_transaction_id" IS NULL OR "status" = 'CONFIRMED')
        AND ("status" <> 'CONFIRMED' OR "type" = 'REVERSAL' OR "amount_minor" = 0
             OR "posting_transaction_id" IS NOT NULL));

-- One open count per market and one live reversal of a record. (One live review of a shortage is
-- the guard trigger's rule: a reversed review no longer counts, which an index cannot express.)
CREATE UNIQUE INDEX "office_cash_records_one_open_count"
    ON "office_cash_records" ("market_id") WHERE "type" = 'OFFICE_COUNT' AND "status" = 'PROPOSED';
CREATE UNIQUE INDEX "office_cash_records_one_live_reversal"
    ON "office_cash_records" ("parent_id") WHERE "type" = 'REVERSAL' AND "status" <> 'REJECTED';

-- ── Guards. Triggers fire for every role, the table owner included. ─────────────────────────────
CREATE FUNCTION "office_cash_records_no_truncate"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'office cash records are never truncated' USING ERRCODE = 'insufficient_privilege';
END;
$$;
CREATE TRIGGER "office_cash_records_no_truncate" BEFORE TRUNCATE ON "office_cash_records"
    FOR EACH STATEMENT EXECUTE FUNCTION "office_cash_records_no_truncate"();

CREATE FUNCTION "office_cash_records_guard"() RETURNS trigger
    LANGUAGE plpgsql AS $$
DECLARE
    parent "office_cash_records"%ROWTYPE;
    used bigint;
    shortage bigint;
    allowed text[];
    file_id uuid;
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'office cash records are never deleted' USING ERRCODE = 'insufficient_privilege';
    END IF;

    file_id := CASE WHEN TG_OP = 'INSERT' THEN NEW."evidence_file_id" ELSE NEW."decision_evidence_file_id" END;
    IF file_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM "stored_files" f
         WHERE f."id" = file_id AND f."purpose"::text = 'OFFICE_CASH_EVIDENCE') THEN
        RAISE EXCEPTION 'office cash evidence must be an office cash evidence file'
            USING ERRCODE = 'check_violation';
    END IF;

    IF TG_OP = 'INSERT' THEN
        IF NEW."status" <> 'PROPOSED' OR NEW."version" <> 1 OR NEW."decided_by" IS NOT NULL
           OR NEW."posting_transaction_id" IS NOT NULL OR NEW."decision_evidence_file_id" IS NOT NULL THEN
            RAISE EXCEPTION 'an office cash record starts as a plain PROPOSED record'
                USING ERRCODE = 'check_violation';
        END IF;
        IF NOT EXISTS (SELECT 1 FROM "markets" m
                        WHERE m."id" = NEW."market_id" AND m."currency_code" = NEW."currency") THEN
            RAISE EXCEPTION 'an office cash record uses its market''s currency'
                USING ERRCODE = 'check_violation';
        END IF;
        IF NEW."departure_transaction_id" IS NOT NULL AND NOT EXISTS (
            SELECT 1 FROM "ledger_transactions" t
             WHERE t."id" = NEW."departure_transaction_id"
               AND t."source_type" = 'office_cash_record' AND t."source_id" = NEW."id"::text) THEN
            RAISE EXCEPTION 'a departure names this record''s own posting'
                USING ERRCODE = 'check_violation';
        END IF;
        IF NEW."parent_id" IS NOT NULL THEN
            -- The lock makes parallel releases of the same held money wait for each other.
            SELECT * INTO parent FROM "office_cash_records" WHERE "id" = NEW."parent_id" FOR UPDATE;
            IF parent."market_id" <> NEW."market_id" OR parent."currency" <> NEW."currency" THEN
                RAISE EXCEPTION 'a record and its parent share market and currency'
                    USING ERRCODE = 'check_violation';
            END IF;
            IF NEW."type" = 'REVERSAL' THEN
                IF parent."status" <> 'CONFIRMED' OR parent."type" = 'REVERSAL' THEN
                    RAISE EXCEPTION 'only a confirmed record that is not a reversal can be reversed'
                        USING ERRCODE = 'check_violation';
                END IF;
                RETURN NEW;
            END IF;
            IF parent."status" <> 'CONFIRMED' OR EXISTS (
                SELECT 1 FROM "office_cash_records" r
                 WHERE r."parent_id" = parent."id" AND r."type" = 'REVERSAL' AND r."status" <> 'REJECTED') THEN
                RAISE EXCEPTION 'the parent record is not confirmed, or is being reversed'
                    USING ERRCODE = 'check_violation';
            END IF;
            IF NEW."type" = 'SHORTAGE_RESOLUTION' THEN
                shortage := CASE
                    WHEN parent."type" = 'OFFICE_COUNT' AND parent."counted_minor" < parent."book_minor"
                        THEN parent."amount_minor"
                    WHEN parent."type" = 'BANK_DEPOSIT'
                        THEN parent."amount_minor" - parent."bank_received_minor" - parent."returned_minor"
                    ELSE 0 END;
                IF NEW."amount_minor" <> shortage THEN
                    RAISE EXCEPTION 'a review covers exactly the shortage' USING ERRCODE = 'check_violation';
                END IF;
                IF EXISTS (
                    SELECT 1 FROM "office_cash_records" r
                     WHERE r."parent_id" = parent."id" AND r."type" = 'SHORTAGE_RESOLUTION'
                       AND r."status" <> 'REJECTED'
                       AND NOT EXISTS (SELECT 1 FROM "office_cash_records" v
                                        WHERE v."parent_id" = r."id" AND v."type" = 'REVERSAL'
                                          AND v."status" = 'CONFIRMED')) THEN
                    RAISE EXCEPTION 'this shortage already has a review' USING ERRCODE = 'unique_violation';
                END IF;
            ELSE
                IF NOT ((NEW."type" = 'OVERAGE_RETURN' AND parent."type" = 'OFFICE_COUNT'
                            AND parent."counted_minor" > parent."book_minor")
                     OR (NEW."type" = 'EXTRA_CASH_RETURN' AND parent."type" = 'EXTRA_CASH'
                            AND parent."courier_id" = NEW."courier_id")) THEN
                    RAISE EXCEPTION 'this record holds no money of that kind' USING ERRCODE = 'check_violation';
                END IF;
                SELECT COALESCE(SUM(r."amount_minor"), 0) INTO used FROM "office_cash_records" r
                 WHERE r."parent_id" = parent."id" AND r."type" = NEW."type" AND r."status" <> 'REJECTED'
                   AND NOT EXISTS (SELECT 1 FROM "office_cash_records" v
                                    WHERE v."parent_id" = r."id" AND v."type" = 'REVERSAL'
                                      AND v."status" = 'CONFIRMED');
                IF used + NEW."amount_minor" > parent."amount_minor" THEN
                    RAISE EXCEPTION 'more than the money held' USING ERRCODE = 'check_violation';
                END IF;
            END IF;
        END IF;
        IF NEW."discrepancy_id" IS NOT NULL THEN
            SELECT -d."difference_minor" INTO shortage FROM "cash_discrepancies" d
             WHERE d."id" = NEW."discrepancy_id" AND d."courier_id" = NEW."courier_id"
               AND d."market_id" = NEW."market_id" AND d."currency" = NEW."currency"
               AND d."status" = 'OPEN' AND d."custody" = 'PLATFORM'
               AND d."kind" <> 'OVERPAYMENT_KEPT' FOR UPDATE;
            IF shortage IS NULL THEN
                RAISE EXCEPTION 'that is not an open shortage of this courier in this market'
                    USING ERRCODE = 'check_violation';
            END IF;
            SELECT COALESCE(SUM(r."amount_minor"), 0) INTO used FROM "office_cash_records" r
             WHERE r."discrepancy_id" = NEW."discrepancy_id" AND r."status" <> 'REJECTED'
               AND NOT EXISTS (SELECT 1 FROM "office_cash_records" v
                                WHERE v."parent_id" = r."id" AND v."type" = 'REVERSAL'
                                  AND v."status" = 'CONFIRMED');
            IF used + NEW."amount_minor" > shortage THEN
                RAISE EXCEPTION 'more than the missing cash' USING ERRCODE = 'check_violation';
            END IF;
        END IF;
        RETURN NEW;
    END IF;

    -- Forward only: a decided record never changes again.
    IF OLD."status" <> 'PROPOSED' THEN
        RAISE EXCEPTION 'a decided office cash record is final' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."status" = 'CONFIRMED' THEN
        IF NEW."posting_transaction_id" IS NOT NULL AND NOT EXISTS (
            SELECT 1 FROM "ledger_transactions" t
             WHERE t."id" = NEW."posting_transaction_id"
               AND t."source_type" = 'office_cash_record' AND t."source_id" = OLD."id"::text) THEN
            RAISE EXCEPTION 'a confirmation names this record''s own posting'
                USING ERRCODE = 'check_violation';
        END IF;
        allowed := ARRAY['decided_by', 'decided_at', 'posting_transaction_id',
                         'decision_evidence_file_id', 'bank_received_minor', 'returned_minor',
                         'bank_reference'];
    ELSIF NEW."status" = 'REJECTED' THEN
        allowed := ARRAY['decided_by', 'decided_at', 'reject_reason'];
    ELSE
        RAISE EXCEPTION 'office cash transition % -> % is not allowed', OLD."status", NEW."status"
            USING ERRCODE = 'check_violation';
    END IF;
    allowed := allowed || ARRAY['status', 'version'];
    IF (to_jsonb(NEW) - allowed) IS DISTINCT FROM (to_jsonb(OLD) - allowed) THEN
        RAISE EXCEPTION 'office cash terms are immutable' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "office_cash_records_guard" BEFORE INSERT OR UPDATE OR DELETE ON "office_cash_records"
    FOR EACH ROW EXECUTE FUNCTION "office_cash_records_guard"();

REVOKE DELETE, TRUNCATE ON "office_cash_records" FROM app_runtime;
