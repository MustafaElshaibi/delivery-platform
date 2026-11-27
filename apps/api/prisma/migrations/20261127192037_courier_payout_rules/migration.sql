-- CreateEnum
CREATE TYPE "PayoutScope" AS ENUM ('SERVICE_AREA', 'CITY', 'MARKET');

-- CreateEnum
CREATE TYPE "PayoutStrategy" AS ENUM ('FIXED', 'BASE_PLUS_DISTANCE');

-- AlterTable
ALTER TABLE "deliveries" ADD COLUMN     "service_area_id" UUID;

-- AlterTable
ALTER TABLE "delivery_assignments" ADD COLUMN     "payout_rule_id" UUID,
ADD COLUMN     "payout_rule_version" INTEGER;

-- AlterTable
ALTER TABLE "delivery_offers" ADD COLUMN     "payout_minor" BIGINT,
ADD COLUMN     "payout_rule_id" UUID,
ADD COLUMN     "payout_rule_version" INTEGER;

-- CreateTable
CREATE TABLE "courier_payout_rules" (
    "id" UUID NOT NULL,
    "market_id" UUID NOT NULL,
    "scope" "PayoutScope" NOT NULL,
    "scope_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "strategy" "PayoutStrategy" NOT NULL,
    "base_minor" BIGINT NOT NULL,
    "per_km_minor" BIGINT,
    "valid_from" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "valid_until" TIMESTAMPTZ(3),
    "fixture" BOOLEAN NOT NULL DEFAULT false,
    "note" TEXT,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "courier_payout_rules_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "courier_payout_rules_market_id_idx" ON "courier_payout_rules"("market_id");

-- CreateIndex
CREATE UNIQUE INDEX "courier_payout_rules_scope_scope_id_version_key" ON "courier_payout_rules"("scope", "scope_id", "version");

-- AddForeignKey
ALTER TABLE "courier_payout_rules" ADD CONSTRAINT "courier_payout_rules_market_id_fkey" FOREIGN KEY ("market_id") REFERENCES "markets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delivery_assignments" ADD CONSTRAINT "delivery_assignments_payout_rule_id_fkey" FOREIGN KEY ("payout_rule_id") REFERENCES "courier_payout_rules"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delivery_offers" ADD CONSTRAINT "delivery_offers_payout_rule_id_fkey" FOREIGN KEY ("payout_rule_id") REFERENCES "courier_payout_rules"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ── Hand-written (T-DELIVERY-010, D-011) ─────────────────────────────────────

ALTER TABLE "courier_payout_rules"
    ADD CONSTRAINT "courier_payout_rules_version_check" CHECK ("version" >= 1),
    ADD CONSTRAINT "courier_payout_rules_amounts_check" CHECK (
        "base_minor" >= 0 AND "base_minor" <= 1000000000000000
        AND (("strategy" = 'FIXED' AND "per_km_minor" IS NULL)
          OR ("strategy" = 'BASE_PLUS_DISTANCE' AND "per_km_minor" >= 0
              AND "per_km_minor" <= 1000000000000000))),
    ADD CONSTRAINT "courier_payout_rules_window_check"
        CHECK ("valid_until" IS NULL OR "valid_until" > "valid_from"),
    ADD CONSTRAINT "courier_payout_rules_market_scope_check"
        CHECK ("scope" <> 'MARKET' OR "scope_id" = "market_id"),
    ADD CONSTRAINT "courier_payout_rules_note_check"
        CHECK ("note" IS NULL OR length("note") <= 500);

-- Offers and assignments reference rule versions, so a rule's values never change: a change is a
-- new version. The only allowed update sets valid_until once (retiring the rule); deletes are
-- refused (same rule as pricing_rules).
CREATE TRIGGER "courier_payout_rules_immutable" BEFORE UPDATE OR DELETE ON "courier_payout_rules"
    FOR EACH ROW EXECUTE FUNCTION "pricing_rule_immutable"();
CREATE TRIGGER "courier_payout_rules_no_truncate" BEFORE TRUNCATE ON "courier_payout_rules"
    FOR EACH STATEMENT EXECUTE FUNCTION "pricing_rule_immutable"();
REVOKE DELETE, TRUNCATE ON "courier_payout_rules" FROM app_runtime;

-- The pay snapshot is all or nothing, never negative.
ALTER TABLE "delivery_offers"
    ADD CONSTRAINT "delivery_offers_payout_snapshot_check" CHECK (
        ("payout_minor" IS NULL) = ("payout_rule_id" IS NULL)
        AND ("payout_rule_id" IS NULL) = ("payout_rule_version" IS NULL)
        AND ("payout_minor" IS NULL OR "payout_minor" >= 0));
ALTER TABLE "delivery_assignments"
    ADD CONSTRAINT "delivery_assignments_payout_snapshot_check" CHECK (
        ("payout_minor" IS NULL) = ("payout_rule_id" IS NULL)
        AND ("payout_rule_id" IS NULL) = ("payout_rule_version" IS NULL)
        AND ("payout_minor" IS NULL OR "payout_minor" >= 0));

-- D-011: the pay shown and accepted is never changed afterwards (later corrections are separate,
-- audited adjustments).
CREATE FUNCTION "payout_snapshot_fixed"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF NEW."payout_minor" IS DISTINCT FROM OLD."payout_minor"
       OR NEW."payout_rule_id" IS DISTINCT FROM OLD."payout_rule_id"
       OR NEW."payout_rule_version" IS DISTINCT FROM OLD."payout_rule_version" THEN
        RAISE EXCEPTION 'courier pay is fixed once offered or assigned (% on %)', TG_OP, TG_TABLE_NAME
            USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "delivery_offers_payout_fixed" BEFORE UPDATE ON "delivery_offers"
    FOR EACH ROW EXECUTE FUNCTION "payout_snapshot_fixed"();
CREATE TRIGGER "delivery_assignments_payout_fixed" BEFORE UPDATE ON "delivery_assignments"
    FOR EACH ROW EXECUTE FUNCTION "payout_snapshot_fixed"();
