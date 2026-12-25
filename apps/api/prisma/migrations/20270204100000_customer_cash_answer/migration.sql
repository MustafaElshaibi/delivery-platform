-- T-PAY-CASH-005 (D-074g, D-074f): what the customer says about the cash the courier recorded,
-- the note they will pay with, and the courier's own change.
-- No ledger change: what the courier recorded stays what the books use. A TIP answer is kept
-- beside the order; how the books release it waits for the accountant.
CREATE TYPE "CustomerCashAnswerKind" AS ENUM ('CORRECT', 'TIP', 'NOT_TIP', 'WRONG');

CREATE TABLE "customer_cash_answers" (
    "id" UUID NOT NULL,
    "payment_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "market_id" UUID NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "answer" "CustomerCashAnswerKind" NOT NULL,
    "due_minor" BIGINT NOT NULL,
    "recorded_minor" BIGINT NOT NULL,
    "customer_amount_minor" BIGINT,
    "tip_amount_minor" BIGINT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "customer_cash_answers_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "customer_cash_answers_payment_id_key" ON "customer_cash_answers"("payment_id");
CREATE INDEX "customer_cash_answers_market_idx"
    ON "customer_cash_answers"("market_id", "created_at", "id");

ALTER TABLE "customer_cash_answers"
    ADD CONSTRAINT "customer_cash_answers_payment_id_fkey" FOREIGN KEY ("payment_id")
        REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "customer_cash_answer_reviews" (
    "answer_id" UUID NOT NULL,
    "reviewed_by" UUID NOT NULL,
    "note" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "customer_cash_answer_reviews_pkey" PRIMARY KEY ("answer_id")
);
ALTER TABLE "customer_cash_answer_reviews"
    ADD CONSTRAINT "customer_cash_answer_reviews_answer_id_fkey" FOREIGN KEY ("answer_id")
        REFERENCES "customer_cash_answers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Which note the customer said they will pay with (null = not said; equal to the total = exact).
ALTER TABLE "orders" ADD COLUMN "customer_pays_with_minor" BIGINT;

CREATE TABLE "courier_own_change_declarations" (
    "id" UUID NOT NULL,
    "courier_id" UUID NOT NULL,
    "market_id" UUID NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "amount_minor" BIGINT NOT NULL,
    "business_date" DATE NOT NULL,
    "timezone" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "courier_own_change_declarations_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "courier_own_change_declarations_day_idx"
    ON "courier_own_change_declarations"("courier_id", "business_date", "created_at");
ALTER TABLE "courier_own_change_declarations"
    ADD CONSTRAINT "courier_own_change_declarations_courier_id_fkey" FOREIGN KEY ("courier_id")
        REFERENCES "courier_profiles"("user_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ── Hand-written ────────────────────────────────────────────────────────────
ALTER TABLE "customer_cash_answers"
    ADD CONSTRAINT "customer_cash_answers_amounts_check" CHECK (
        "due_minor" >= 0 AND "recorded_minor" >= 0),
    -- A tip is the whole difference, and only a TIP answer has one.
    ADD CONSTRAINT "customer_cash_answers_tip_check" CHECK (
        ("answer" = 'TIP') = ("tip_amount_minor" IS NOT NULL)
        AND ("tip_amount_minor" IS NULL
             OR ("tip_amount_minor" > 0 AND "tip_amount_minor" = "recorded_minor" - "due_minor"))),
    ADD CONSTRAINT "customer_cash_answers_own_amount_check" CHECK (
        ("answer" = 'WRONG') = ("customer_amount_minor" IS NOT NULL)
        AND ("customer_amount_minor" IS NULL
             OR ("customer_amount_minor" BETWEEN 0 AND 1000000000000000
                 AND "customer_amount_minor" <> "recorded_minor"))),
    -- More than due: "correct" alone is not enough. Otherwise there is no extra to name.
    ADD CONSTRAINT "customer_cash_answers_extra_check" CHECK (
        ("answer" <> 'CORRECT' OR "recorded_minor" <= "due_minor")
        AND ("answer" <> 'NOT_TIP' OR "recorded_minor" > "due_minor"));

-- The answer repeats what the collected cash payment says; it cannot describe anything else.
CREATE FUNCTION "customer_cash_answers_match_payment"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    PERFORM 1 FROM "payments" p
     WHERE p."id" = NEW."payment_id" AND p."order_id" = NEW."order_id"
       AND p."market_id" = NEW."market_id" AND p."currency" = NEW."currency"
       AND p."method" = 'CASH' AND p."status" = 'COLLECTED'
       AND p."expected_minor" = NEW."due_minor" AND p."collected_minor" = NEW."recorded_minor";
    IF NOT FOUND THEN
        RAISE EXCEPTION 'customer_cash_answers must describe a collected cash payment'
            USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER "customer_cash_answers_match" BEFORE INSERT ON "customer_cash_answers"
    FOR EACH ROW EXECUTE FUNCTION "customer_cash_answers_match_payment"();

ALTER TABLE "customer_cash_answer_reviews"
    ADD CONSTRAINT "customer_cash_answer_reviews_note_check" CHECK (
        length(btrim("note")) BETWEEN 3 AND 500);

-- Only what Finance has to look at is reviewed.
CREATE FUNCTION "customer_cash_answer_reviews_allowed"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    PERFORM 1 FROM "customer_cash_answers" a
     WHERE a."id" = NEW."answer_id" AND a."answer" IN ('WRONG', 'NOT_TIP');
    IF NOT FOUND THEN
        RAISE EXCEPTION 'this cash answer needs no review' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER "customer_cash_answer_reviews_allowed" BEFORE INSERT ON "customer_cash_answer_reviews"
    FOR EACH ROW EXECUTE FUNCTION "customer_cash_answer_reviews_allowed"();

ALTER TABLE "orders"
    ADD CONSTRAINT "orders_customer_pays_with_check" CHECK (
        "customer_pays_with_minor" IS NULL
        OR ("payment_method" = 'CASH'
            AND "customer_pays_with_minor" BETWEEN 0 AND 1000000000000000));

ALTER TABLE "courier_own_change_declarations"
    ADD CONSTRAINT "courier_own_change_declarations_amount_check" CHECK (
        "amount_minor" BETWEEN 0 AND 1000000000000000);

-- All three are append-only.
CREATE FUNCTION "cash_statements_immutable"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION '% is append-only (% not allowed)', TG_TABLE_NAME, TG_OP
        USING ERRCODE = '23514';
END $$;
CREATE TRIGGER "customer_cash_answers_immutable"
    BEFORE UPDATE OR DELETE ON "customer_cash_answers"
    FOR EACH ROW EXECUTE FUNCTION "cash_statements_immutable"();
CREATE TRIGGER "customer_cash_answers_no_truncate" BEFORE TRUNCATE ON "customer_cash_answers"
    FOR EACH STATEMENT EXECUTE FUNCTION "cash_statements_immutable"();
CREATE TRIGGER "customer_cash_answer_reviews_immutable"
    BEFORE UPDATE OR DELETE ON "customer_cash_answer_reviews"
    FOR EACH ROW EXECUTE FUNCTION "cash_statements_immutable"();
CREATE TRIGGER "customer_cash_answer_reviews_no_truncate"
    BEFORE TRUNCATE ON "customer_cash_answer_reviews"
    FOR EACH STATEMENT EXECUTE FUNCTION "cash_statements_immutable"();
CREATE TRIGGER "courier_own_change_declarations_immutable"
    BEFORE UPDATE OR DELETE ON "courier_own_change_declarations"
    FOR EACH ROW EXECUTE FUNCTION "cash_statements_immutable"();
CREATE TRIGGER "courier_own_change_declarations_no_truncate"
    BEFORE TRUNCATE ON "courier_own_change_declarations"
    FOR EACH STATEMENT EXECUTE FUNCTION "cash_statements_immutable"();
REVOKE UPDATE, DELETE, TRUNCATE ON "customer_cash_answers", "customer_cash_answer_reviews",
    "courier_own_change_declarations" FROM app_runtime;
