-- AlterTable
ALTER TABLE "pricing_rules" ADD COLUMN "origin_area_id" UUID;

-- DropIndex
DROP INDEX "pricing_rules_scope_scope_id_version_key";

-- ── Hand-written (T-PRICING-005, D-011) ─────────────────────────────────────

-- NULLS NOT DISTINCT: origin_area_id is NULL outside ZONE_PAIR; versions must stay unique.
CREATE UNIQUE INDEX "pricing_rules_scope_scope_id_origin_area_id_version_key"
    ON "pricing_rules" ("scope", "scope_id", "origin_area_id", "version") NULLS NOT DISTINCT;

-- ZONE_PAIR: scope_id is the customer's zone, origin_area_id the branch's zone.
ALTER TABLE "pricing_rules"
    ADD CONSTRAINT "pricing_rules_zone_pair_check"
        CHECK (("scope" = 'ZONE_PAIR') = ("origin_area_id" IS NOT NULL));

ALTER TABLE "commission_rules"
    ADD CONSTRAINT "commission_rules_no_zone_pair_check" CHECK ("scope" <> 'ZONE_PAIR');
