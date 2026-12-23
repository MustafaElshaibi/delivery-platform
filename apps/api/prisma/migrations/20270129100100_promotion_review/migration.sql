-- T-PROMO-001 review (ADR-0048): who paused, the store of each redemption, the quote's notice.

ALTER TABLE "promotions"
    ADD COLUMN "paused_by" UUID,
    ADD COLUMN "paused_by_staff" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "promotions"
    ADD CONSTRAINT "promotions_paused_check" CHECK (
        ("paused_by" IS NULL OR "status" = 'PAUSED')
        AND (NOT "paused_by_staff" OR ("status" = 'PAUSED' AND "funded_by" = 'MERCHANT')));

CREATE OR REPLACE FUNCTION "promotions_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    counters CONSTANT text[] := ARRAY['reserved_minor', 'spent_minor', 'updated_at'];
    lifecycle CONSTANT text[] := ARRAY['status', 'version', 'budget_minor', 'activated_by',
        'activated_at', 'ended_at', 'paused_by', 'paused_by_staff', 'reserved_minor',
        'spent_minor', 'updated_at'];
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'promotions are never deleted' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF TG_OP = 'INSERT' THEN
        IF NEW."status" <> 'DRAFT' OR NEW."reserved_minor" <> 0 OR NEW."spent_minor" <> 0 THEN
            RAISE EXCEPTION 'a promotion starts as an unused draft' USING ERRCODE = 'check_violation';
        END IF;
        RETURN NEW;
    END IF;
    -- The counters are written by the redemption trigger only (a nested trigger).
    IF (NEW."reserved_minor" <> OLD."reserved_minor" OR NEW."spent_minor" <> OLD."spent_minor")
       AND pg_trigger_depth() < 2 THEN
        RAISE EXCEPTION 'promotion counters follow the redemptions' USING ERRCODE = 'check_violation';
    END IF;
    IF OLD."status" = 'ENDED' AND (to_jsonb(NEW) - counters) <> (to_jsonb(OLD) - counters) THEN
        RAISE EXCEPTION 'an ended promotion is final' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."status" <> OLD."status" AND NOT (OLD."status", NEW."status") IN (
        ('DRAFT', 'ACTIVE'), ('DRAFT', 'ENDED'), ('ACTIVE', 'PAUSED'), ('ACTIVE', 'ENDED'),
        ('PAUSED', 'ACTIVE'), ('PAUSED', 'ENDED')
    ) THEN
        RAISE EXCEPTION 'promotion transition % -> % is not allowed', OLD."status", NEW."status"
            USING ERRCODE = 'check_violation';
    END IF;
    -- A staff pause is lifted first; nothing goes from it straight back to running.
    IF OLD."paused_by_staff" AND NEW."status" = 'ACTIVE' THEN
        RAISE EXCEPTION 'staff paused this promotion' USING ERRCODE = 'check_violation';
    END IF;
    IF OLD."activated_at" IS NOT NULL THEN
        IF (to_jsonb(NEW) - lifecycle) <> (to_jsonb(OLD) - lifecycle)
           OR NEW."activated_at" IS DISTINCT FROM OLD."activated_at"
           OR NEW."activated_by" IS DISTINCT FROM OLD."activated_by" THEN
            RAISE EXCEPTION 'the terms of an activated promotion cannot change'
                USING ERRCODE = 'check_violation';
        END IF;
        IF (NEW."budget_minor" IS NULL) <> (OLD."budget_minor" IS NULL)
           OR NEW."budget_minor" < OLD."budget_minor" THEN
            RAISE EXCEPTION 'a budget can only be raised' USING ERRCODE = 'check_violation';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

-- The table is new in the migration before this one, so it holds no rows.
ALTER TABLE "promotion_redemptions" ADD COLUMN "store_id" UUID NOT NULL;

CREATE OR REPLACE FUNCTION "promotion_redemptions_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'redemptions are never deleted' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF TG_OP = 'INSERT' THEN
        IF NEW."status" <> 'RESERVED' THEN
            RAISE EXCEPTION 'a redemption starts reserved' USING ERRCODE = 'check_violation';
        END IF;
        IF NEW."promotion_id" IS DISTINCT FROM
           (SELECT "promotion_id" FROM "orders" WHERE "id" = NEW."order_id") THEN
            RAISE EXCEPTION 'redemption of another promotion' USING ERRCODE = 'check_violation';
        END IF;
        IF NEW."store_id" IS DISTINCT FROM
           (SELECT "store_id" FROM "orders" WHERE "id" = NEW."order_id") THEN
            RAISE EXCEPTION 'redemption of another store' USING ERRCODE = 'check_violation';
        END IF;
        RETURN NEW;
    END IF;
    IF OLD."status" <> 'RESERVED'
       OR (to_jsonb(NEW) - ARRAY['status', 'amount_minor', 'settled_at'])
          <> (to_jsonb(OLD) - ARRAY['status', 'amount_minor', 'settled_at'])
       OR NEW."amount_minor" > OLD."amount_minor"
       OR (NEW."status" <> 'RESERVED' AND NEW."amount_minor" <> OLD."amount_minor") THEN
        RAISE EXCEPTION 'this redemption change is not allowed' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;

ALTER TABLE "price_quotes" ADD COLUMN "promo_notice" TEXT;
ALTER TABLE "price_quotes"
    ADD CONSTRAINT "price_quotes_promo_notice_check" CHECK (
        "promo_notice" IN ('PROMO_STORE_OFFER_BETTER', 'PROMO_DISCOUNT_EXCEEDS_TOTAL'));
