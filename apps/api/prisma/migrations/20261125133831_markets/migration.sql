-- DropIndex
DROP INDEX "ledger_accounts_code_owner_type_owner_id_currency_key";

-- AlterTable
ALTER TABLE "cities" ADD COLUMN     "market_id" UUID;

-- AlterTable
ALTER TABLE "ledger_accounts" ADD COLUMN     "market_id" UUID;

-- AlterTable
ALTER TABLE "ledger_transactions" ADD COLUMN     "market_id" UUID;

-- CreateTable
CREATE TABLE "currencies" (
    "code" CHAR(3) NOT NULL,
    "exponent" SMALLINT NOT NULL,
    "name" TEXT NOT NULL,

    CONSTRAINT "currencies_pkey" PRIMARY KEY ("code")
);

-- CreateTable
CREATE TABLE "markets" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "currency_code" CHAR(3) NOT NULL,
    "cash_rounding_minor" BIGINT NOT NULL,
    "status" "GeoStatus" NOT NULL DEFAULT 'INACTIVE',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "markets_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "markets_code_key" ON "markets"("code");

-- CreateIndex
CREATE INDEX "cities_market_id_idx" ON "cities"("market_id");

-- CreateIndex
CREATE UNIQUE INDEX "ledger_accounts_code_owner_type_owner_id_currency_market_id_key" ON "ledger_accounts"("code", "owner_type", "owner_id", "currency", "market_id");

-- AddForeignKey
ALTER TABLE "ledger_accounts" ADD CONSTRAINT "ledger_accounts_market_id_fkey" FOREIGN KEY ("market_id") REFERENCES "markets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ledger_transactions" ADD CONSTRAINT "ledger_transactions_market_id_fkey" FOREIGN KEY ("market_id") REFERENCES "markets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cities" ADD CONSTRAINT "cities_market_id_fkey" FOREIGN KEY ("market_id") REFERENCES "markets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "markets" ADD CONSTRAINT "markets_currency_code_fkey" FOREIGN KEY ("currency_code") REFERENCES "currencies"("code") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ─── Hand-written SQL: markets and market segregation (D-004, ADR-0011) ─────

-- ISO 4217 reference data (exponents), not commercial values.
ALTER TABLE "currencies"
    ADD CONSTRAINT "currencies_code_check" CHECK ("code" ~ '^[A-Z]{3}$'),
    ADD CONSTRAINT "currencies_exponent_check" CHECK ("exponent" BETWEEN 0 AND 4);
INSERT INTO "currencies" ("code", "exponent", "name") VALUES
    ('YER', 2, 'Yemeni rial'),
    ('SAR', 2, 'Saudi riyal'),
    ('USD', 2, 'US dollar');

ALTER TABLE "markets"
    ADD CONSTRAINT "markets_code_check" CHECK ("code" ~ '^[a-z][a-z0-9-]{1,49}$'),
    ADD CONSTRAINT "markets_name_check" CHECK (length(btrim("name")) BETWEEN 1 AND 100),
    -- 1 minor unit (exact) up to 1 000 000 minor units; D-003a initial YER value is 100.
    ADD CONSTRAINT "markets_cash_rounding_check" CHECK ("cash_rounding_minor" BETWEEN 1 AND 1000000);

-- Market is required for every NEW or UPDATED row. NOT VALID: rows created before markets
-- existed (dev/test only; ledger rows are immutable and cannot be backfilled) are tolerated.
ALTER TABLE "cities" ADD CONSTRAINT "cities_market_required" CHECK ("market_id" IS NOT NULL) NOT VALID;
ALTER TABLE "ledger_accounts" ADD CONSTRAINT "ledger_accounts_market_required" CHECK ("market_id" IS NOT NULL) NOT VALID;
ALTER TABLE "ledger_transactions" ADD CONSTRAINT "ledger_transactions_market_required" CHECK ("market_id" IS NOT NULL) NOT VALID;

-- Platform accounts (owner_id NULL) are unique per (code, currency, market).
DROP INDEX "ledger_accounts_platform_key";
CREATE UNIQUE INDEX "ledger_accounts_platform_key"
    ON "ledger_accounts" ("code", "currency", "market_id") WHERE "owner_id" IS NULL;

-- An account's currency is its market's currency.
CREATE FUNCTION "ledger_accounts_market_currency"() RETURNS trigger
    LANGUAGE plpgsql AS $$
DECLARE
    market_currency char(3);
BEGIN
    SELECT currency_code INTO market_currency FROM markets WHERE id = NEW.market_id;
    IF market_currency IS DISTINCT FROM NEW.currency THEN
        RAISE EXCEPTION 'ledger account currency % does not match its market currency %', NEW.currency, market_currency
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "ledger_accounts_market_currency"
    BEFORE INSERT ON "ledger_accounts"
    FOR EACH ROW EXECUTE FUNCTION "ledger_accounts_market_currency"();

-- A ledger transaction never mixes markets: every entry's account is in the transaction's market.
CREATE FUNCTION "ledger_entries_same_market"() RETURNS trigger
    LANGUAGE plpgsql AS $$
DECLARE
    account_market uuid;
    transaction_market uuid;
BEGIN
    SELECT market_id INTO account_market FROM ledger_accounts WHERE id = NEW.account_id;
    SELECT market_id INTO transaction_market FROM ledger_transactions WHERE id = NEW.transaction_id;
    IF account_market IS NULL OR account_market IS DISTINCT FROM transaction_market THEN
        RAISE EXCEPTION 'ledger entry account market % differs from transaction market %', account_market, transaction_market
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "ledger_entries_same_market"
    BEFORE INSERT ON "ledger_entries"
    FOR EACH ROW EXECUTE FUNCTION "ledger_entries_same_market"();
