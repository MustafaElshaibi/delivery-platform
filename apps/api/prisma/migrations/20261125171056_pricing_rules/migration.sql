-- CreateEnum
CREATE TYPE "PricingScope" AS ENUM ('STORE', 'MERCHANT', 'SERVICE_AREA', 'CITY', 'MARKET');

-- CreateEnum
CREATE TYPE "CommissionStrategy" AS ENUM ('PERCENTAGE', 'FIXED');

-- CreateTable
CREATE TABLE "pricing_rules" (
    "id" UUID NOT NULL,
    "market_id" UUID NOT NULL,
    "scope" "PricingScope" NOT NULL,
    "scope_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "delivery_fee_minor" BIGINT NOT NULL,
    "valid_from" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "valid_until" TIMESTAMPTZ(3),
    "fixture" BOOLEAN NOT NULL DEFAULT false,
    "note" TEXT,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pricing_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "commission_rules" (
    "id" UUID NOT NULL,
    "market_id" UUID NOT NULL,
    "scope" "PricingScope" NOT NULL,
    "scope_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "strategy" "CommissionStrategy" NOT NULL,
    "rate_bps" INTEGER,
    "fixed_minor" BIGINT,
    "valid_from" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "valid_until" TIMESTAMPTZ(3),
    "fixture" BOOLEAN NOT NULL DEFAULT false,
    "note" TEXT,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "commission_rules_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "pricing_rules_market_id_idx" ON "pricing_rules"("market_id");

-- CreateIndex
CREATE UNIQUE INDEX "pricing_rules_scope_scope_id_version_key" ON "pricing_rules"("scope", "scope_id", "version");

-- CreateIndex
CREATE INDEX "commission_rules_market_id_idx" ON "commission_rules"("market_id");

-- CreateIndex
CREATE UNIQUE INDEX "commission_rules_scope_scope_id_version_key" ON "commission_rules"("scope", "scope_id", "version");

-- AddForeignKey
ALTER TABLE "pricing_rules" ADD CONSTRAINT "pricing_rules_market_id_fkey" FOREIGN KEY ("market_id") REFERENCES "markets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commission_rules" ADD CONSTRAINT "commission_rules_market_id_fkey" FOREIGN KEY ("market_id") REFERENCES "markets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ── Hand-written (T-PRICING-003, D-011, D-003a) ─────────────────────────────

ALTER TABLE "pricing_rules"
    ADD CONSTRAINT "pricing_rules_version_check" CHECK ("version" >= 1),
    ADD CONSTRAINT "pricing_rules_fee_range_check"
        CHECK ("delivery_fee_minor" >= 0 AND "delivery_fee_minor" <= 1000000000000000),
    ADD CONSTRAINT "pricing_rules_window_check"
        CHECK ("valid_until" IS NULL OR "valid_until" > "valid_from"),
    ADD CONSTRAINT "pricing_rules_market_scope_check"
        CHECK ("scope" <> 'MARKET' OR "scope_id" = "market_id"),
    ADD CONSTRAINT "pricing_rules_note_check" CHECK ("note" IS NULL OR length("note") <= 500);

ALTER TABLE "commission_rules"
    ADD CONSTRAINT "commission_rules_version_check" CHECK ("version" >= 1),
    ADD CONSTRAINT "commission_rules_strategy_check" CHECK (
        ("strategy" = 'PERCENTAGE' AND "rate_bps" BETWEEN 0 AND 10000 AND "fixed_minor" IS NULL)
        OR ("strategy" = 'FIXED' AND "rate_bps" IS NULL
            AND "fixed_minor" BETWEEN 0 AND 1000000000000000)),
    ADD CONSTRAINT "commission_rules_window_check"
        CHECK ("valid_until" IS NULL OR "valid_until" > "valid_from"),
    ADD CONSTRAINT "commission_rules_market_scope_check"
        CHECK ("scope" <> 'MARKET' OR "scope_id" = "market_id"),
    ADD CONSTRAINT "commission_rules_note_check" CHECK ("note" IS NULL OR length("note") <= 500);

-- Quotes and orders reference rule versions, so a rule's values never change: a change is a new
-- version. The only allowed update sets valid_until once (retiring the rule); deletes are refused.
CREATE FUNCTION "pricing_rule_immutable"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'UPDATE'
       AND OLD."valid_until" IS NULL AND NEW."valid_until" IS NOT NULL
       AND (to_jsonb(NEW) - 'valid_until') = (to_jsonb(OLD) - 'valid_until') THEN
        RETURN NEW;
    END IF;
    RAISE EXCEPTION 'pricing rules are immutable; add a new version (% on %)', TG_OP, TG_TABLE_NAME
        USING ERRCODE = 'insufficient_privilege';
END;
$$;

CREATE TRIGGER "pricing_rules_immutable" BEFORE UPDATE OR DELETE ON "pricing_rules"
    FOR EACH ROW EXECUTE FUNCTION "pricing_rule_immutable"();
CREATE TRIGGER "pricing_rules_no_truncate" BEFORE TRUNCATE ON "pricing_rules"
    FOR EACH STATEMENT EXECUTE FUNCTION "pricing_rule_immutable"();
CREATE TRIGGER "commission_rules_immutable" BEFORE UPDATE OR DELETE ON "commission_rules"
    FOR EACH ROW EXECUTE FUNCTION "pricing_rule_immutable"();
CREATE TRIGGER "commission_rules_no_truncate" BEFORE TRUNCATE ON "commission_rules"
    FOR EACH STATEMENT EXECUTE FUNCTION "pricing_rule_immutable"();

REVOKE DELETE, TRUNCATE ON "pricing_rules", "commission_rules" FROM app_runtime;
