-- CreateTable
CREATE TABLE "courier_cash_handovers" (
    "id" UUID NOT NULL,
    "courier_id" UUID NOT NULL,
    "market_id" UUID NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "amount_minor" BIGINT NOT NULL,
    "received_by" UUID NOT NULL,
    "note" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "courier_cash_handovers_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "courier_cash_handovers_courier_id_market_id_idx" ON "courier_cash_handovers"("courier_id", "market_id");

-- AddForeignKey
ALTER TABLE "courier_cash_handovers" ADD CONSTRAINT "courier_cash_handovers_market_id_fkey" FOREIGN KEY ("market_id") REFERENCES "markets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ── Hand-written (D-012) ────────────────────────────────────────────────────
ALTER TABLE "courier_cash_handovers"
    ADD CONSTRAINT "courier_cash_handovers_amount_check"
        CHECK ("amount_minor" > 0 AND "amount_minor" <= 1000000000000000),
    ADD CONSTRAINT "courier_cash_handovers_currency_check" CHECK ("currency" ~ '^[A-Z]{3}$'),
    ADD CONSTRAINT "courier_cash_handovers_note_check"
        CHECK ("note" IS NULL OR length("note") <= 500);

-- The currency is the market's (one market and currency per balance, D-004).
CREATE FUNCTION "courier_cash_handovers_currency"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF NEW."currency" <> (SELECT "currency_code" FROM "markets" WHERE "id" = NEW."market_id") THEN
        RAISE EXCEPTION 'handover currency % is not the market currency', NEW."currency"
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "courier_cash_handovers_currency" BEFORE INSERT ON "courier_cash_handovers"
    FOR EACH ROW EXECUTE FUNCTION "courier_cash_handovers_currency"();

-- Append-only.
CREATE FUNCTION "courier_cash_handovers_immutable"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'cash handovers are append-only (%)', TG_OP USING ERRCODE = 'insufficient_privilege';
END;
$$;
CREATE TRIGGER "courier_cash_handovers_immutable" BEFORE UPDATE OR DELETE ON "courier_cash_handovers"
    FOR EACH ROW EXECUTE FUNCTION "courier_cash_handovers_immutable"();
CREATE TRIGGER "courier_cash_handovers_no_truncate" BEFORE TRUNCATE ON "courier_cash_handovers"
    FOR EACH STATEMENT EXECUTE FUNCTION "courier_cash_handovers_immutable"();
REVOKE UPDATE, DELETE, TRUNCATE ON "courier_cash_handovers" FROM app_runtime;
