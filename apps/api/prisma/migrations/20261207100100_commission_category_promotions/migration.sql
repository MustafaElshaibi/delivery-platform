-- AlterTable
ALTER TABLE "commission_rules"
    ADD COLUMN "store_kind" "StoreKind",
    ADD COLUMN "promotional" BOOLEAN NOT NULL DEFAULT false;

-- DropIndex
DROP INDEX "commission_rules_scope_scope_id_version_key";

-- ── Hand-written (T-PRICING-004, D-011) ─────────────────────────────────────

-- NULLS NOT DISTINCT: store_kind is NULL outside CATEGORY and versions must still be unique.
CREATE UNIQUE INDEX "commission_rules_scope_scope_id_store_kind_version_key"
    ON "commission_rules" ("scope", "scope_id", "store_kind", "version") NULLS NOT DISTINCT;

ALTER TABLE "commission_rules"
    -- A category rule belongs to a market (scope_id) and names the business category.
    ADD CONSTRAINT "commission_rules_category_check" CHECK (
        ("scope" = 'CATEGORY') = ("store_kind" IS NOT NULL)
        AND ("scope" <> 'CATEGORY' OR "scope_id" = "market_id")),
    ADD CONSTRAINT "commission_rules_promotion_check"
        CHECK (NOT "promotional" OR "valid_until" IS NOT NULL);

ALTER TABLE "pricing_rules"
    ADD CONSTRAINT "pricing_rules_no_category_check" CHECK ("scope" <> 'CATEGORY');

-- As before (only valid_until set once), plus: a promotion may be ended early. Its end can only
-- move earlier and never into the past, so history is not rewritten.
CREATE FUNCTION "commission_rule_immutable"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'UPDATE'
       AND NEW."valid_until" IS NOT NULL
       AND (to_jsonb(NEW) - 'valid_until') = (to_jsonb(OLD) - 'valid_until')
       AND (OLD."valid_until" IS NULL
            OR (OLD."promotional"
                AND NEW."valid_until" < OLD."valid_until"
                AND NEW."valid_until" >= now() - interval '1 minute')) THEN
        RETURN NEW;
    END IF;
    RAISE EXCEPTION 'pricing rules are immutable; add a new version (% on %)', TG_OP, TG_TABLE_NAME
        USING ERRCODE = 'insufficient_privilege';
END;
$$;

DROP TRIGGER "commission_rules_immutable" ON "commission_rules";
CREATE TRIGGER "commission_rules_immutable" BEFORE UPDATE OR DELETE ON "commission_rules"
    FOR EACH ROW EXECUTE FUNCTION "commission_rule_immutable"();
