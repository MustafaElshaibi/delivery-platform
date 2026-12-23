-- T-PROMO-001 (D-071, ADR-0048): store offers and platform promo codes. No amount is seeded:
-- limits are the policy `promotions.limits`. Existing rows keep discount 0 and stay valid.
CREATE TYPE "PromotionFunding" AS ENUM ('MERCHANT', 'PLATFORM');
CREATE TYPE "DiscountType" AS ENUM ('PERCENTAGE', 'FIXED');
CREATE TYPE "PromotionProductScope" AS ENUM ('ALL', 'CHOSEN');
CREATE TYPE "PromotionStatus" AS ENUM ('DRAFT', 'ACTIVE', 'PAUSED', 'ENDED');
CREATE TYPE "RedemptionStatus" AS ENUM ('RESERVED', 'SPENT', 'RELEASED');

CREATE TABLE "promotions" (
    "id" UUID NOT NULL,
    "market_id" UUID NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "funded_by" "PromotionFunding" NOT NULL,
    "merchant_id" UUID,
    "store_id" UUID,
    "code" TEXT,
    "name" TEXT NOT NULL,
    "name_ar" TEXT,
    "discount_type" "DiscountType" NOT NULL,
    "rate_bps" INTEGER,
    "max_discount_minor" BIGINT,
    "amount_minor" BIGINT,
    "product_scope" "PromotionProductScope" NOT NULL DEFAULT 'ALL',
    "store_ids" UUID[] DEFAULT ARRAY[]::UUID[],
    "store_types" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "min_items_minor" BIGINT,
    "first_order_only" BOOLEAN NOT NULL DEFAULT false,
    "starts_at" TIMESTAMPTZ(3) NOT NULL,
    "ends_at" TIMESTAMPTZ(3) NOT NULL,
    "budget_minor" BIGINT,
    "reserved_minor" BIGINT NOT NULL DEFAULT 0,
    "spent_minor" BIGINT NOT NULL DEFAULT 0,
    "per_customer_limit" INTEGER,
    "status" "PromotionStatus" NOT NULL DEFAULT 'DRAFT',
    "version" INTEGER NOT NULL DEFAULT 0,
    "created_by" UUID NOT NULL,
    "activated_by" UUID,
    "activated_at" TIMESTAMPTZ(3),
    "ended_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "promotions_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "promotions_store_id_status_idx" ON "promotions"("store_id", "status");
CREATE INDEX "promotions_market_id_funded_by_status_idx" ON "promotions"("market_id", "funded_by", "status");
ALTER TABLE "promotions" ADD CONSTRAINT "promotions_market_id_fkey" FOREIGN KEY ("market_id")
    REFERENCES "markets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "promotion_products" (
    "promotion_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    CONSTRAINT "promotion_products_pkey" PRIMARY KEY ("promotion_id", "product_id"),
    CONSTRAINT "promotion_products_promotion_id_fkey" FOREIGN KEY ("promotion_id")
        REFERENCES "promotions"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE TABLE "promotion_redemptions" (
    "id" UUID NOT NULL,
    "promotion_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "amount_minor" BIGINT NOT NULL,
    "status" "RedemptionStatus" NOT NULL DEFAULT 'RESERVED',
    "settled_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "promotion_redemptions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "promotion_redemptions_promotion_id_fkey" FOREIGN KEY ("promotion_id")
        REFERENCES "promotions"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "promotion_redemptions_order_id_fkey" FOREIGN KEY ("order_id")
        REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "promotion_redemptions_order_id_key" ON "promotion_redemptions"("order_id");
CREATE INDEX "promotion_redemptions_promotion_id_customer_id_status_idx"
    ON "promotion_redemptions"("promotion_id", "customer_id", "status");

ALTER TABLE "price_quotes" ADD COLUMN "promotion_id" UUID, ADD COLUMN "promo_code" TEXT;
ALTER TABLE "orders" ADD COLUMN "promotion_id" UUID;
ALTER TABLE "order_revisions" ADD COLUMN "promotion_id" UUID;
ALTER TABLE "order_amendments" ADD COLUMN "promotion_id" UUID;
ALTER TABLE "order_items" ADD COLUMN "discount_share_minor" BIGINT NOT NULL DEFAULT 0;

ALTER TABLE "price_quotes" ADD CONSTRAINT "price_quotes_promotion_id_fkey" FOREIGN KEY ("promotion_id")
    REFERENCES "promotions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "orders" ADD CONSTRAINT "orders_promotion_id_fkey" FOREIGN KEY ("promotion_id")
    REFERENCES "promotions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "order_revisions" ADD CONSTRAINT "order_revisions_promotion_id_fkey" FOREIGN KEY ("promotion_id")
    REFERENCES "promotions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "order_amendments" ADD CONSTRAINT "order_amendments_promotion_id_fkey" FOREIGN KEY ("promotion_id")
    REFERENCES "promotions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ── Hand-written ────────────────────────────────────────────────────────────

-- One discount per order, and every discount names its promotion.
ALTER TABLE "price_quotes"
    ADD CONSTRAINT "price_quotes_one_discount_check" CHECK (
        "merchant_discount_minor" = 0 OR "platform_discount_minor" = 0),
    ADD CONSTRAINT "price_quotes_promotion_check" CHECK (
        "promotion_id" IS NOT NULL OR ("merchant_discount_minor" = 0 AND "platform_discount_minor" = 0));
ALTER TABLE "orders"
    ADD CONSTRAINT "orders_one_discount_check" CHECK (
        "merchant_discount_minor" = 0 OR "platform_discount_minor" = 0),
    ADD CONSTRAINT "orders_promotion_check" CHECK (
        "promotion_id" IS NOT NULL OR ("merchant_discount_minor" = 0 AND "platform_discount_minor" = 0));
ALTER TABLE "order_revisions"
    ADD CONSTRAINT "order_revisions_one_discount_check" CHECK (
        "merchant_discount_minor" = 0 OR "platform_discount_minor" = 0),
    ADD CONSTRAINT "order_revisions_promotion_check" CHECK (
        "promotion_id" IS NOT NULL OR ("merchant_discount_minor" = 0 AND "platform_discount_minor" = 0));
ALTER TABLE "order_amendments"
    ADD CONSTRAINT "order_amendments_one_discount_check" CHECK (
        "merchant_discount_minor" = 0 OR "platform_discount_minor" = 0),
    ADD CONSTRAINT "order_amendments_promotion_check" CHECK (
        "promotion_id" IS NOT NULL OR ("merchant_discount_minor" = 0 AND "platform_discount_minor" = 0));
ALTER TABLE "order_items"
    ADD CONSTRAINT "order_items_discount_share_check" CHECK (
        "discount_share_minor" BETWEEN 0 AND "line_total_minor");

-- The line shares of an order add up to its discount (checked at commit).
CREATE FUNCTION "order_items_discount_sum"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF (SELECT COALESCE(SUM("discount_share_minor"), 0) FROM "order_items" WHERE "order_id" = NEW."order_id")
       <> (SELECT "merchant_discount_minor" + "platform_discount_minor" FROM "orders" WHERE "id" = NEW."order_id") THEN
        RAISE EXCEPTION 'line discounts do not add up to the order discount' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER "order_items_discount_sum" AFTER INSERT ON "order_items"
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "order_items_discount_sum"();

-- Revisions and amendments keep the order's promotion; a line never gets more discount than it had.
CREATE FUNCTION "order_revised_discount_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    total NUMERIC := 0;
    share NUMERIC;
    line JSONB;
    original BIGINT;
BEGIN
    IF NEW."promotion_id" IS DISTINCT FROM (SELECT "promotion_id" FROM "orders" WHERE "id" = NEW."order_id") THEN
        RAISE EXCEPTION 'the promotion of an order cannot change' USING ERRCODE = 'check_violation';
    END IF;
    FOR line IN SELECT * FROM jsonb_array_elements(NEW."lines") LOOP
        share := COALESCE((line ->> 'discountShareMinor')::numeric, 0);
        IF share <> 0 THEN
            SELECT "discount_share_minor" INTO original FROM "order_items"
             WHERE "id" = (line ->> 'orderItemId')::uuid AND "order_id" = NEW."order_id";
            IF original IS NULL OR share < 0 OR share > original
               OR share > (line ->> 'lineTotalMinor')::numeric THEN
                RAISE EXCEPTION 'line discount is out of range' USING ERRCODE = 'check_violation';
            END IF;
        END IF;
        total := total + share;
    END LOOP;
    IF total <> NEW."merchant_discount_minor" + NEW."platform_discount_minor" THEN
        RAISE EXCEPTION 'line discounts do not add up to the discount' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "order_revisions_discount_guard" BEFORE INSERT ON "order_revisions"
    FOR EACH ROW EXECUTE FUNCTION "order_revised_discount_guard"();
CREATE TRIGGER "order_amendments_discount_guard" BEFORE INSERT ON "order_amendments"
    FOR EACH ROW EXECUTE FUNCTION "order_revised_discount_guard"();

ALTER TABLE "promotions"
    ADD CONSTRAINT "promotions_currency_check" CHECK ("currency" ~ '^[A-Z]{3}$'),
    ADD CONSTRAINT "promotions_name_check" CHECK (
        length(btrim("name")) BETWEEN 1 AND 80
        AND ("name_ar" IS NULL OR length(btrim("name_ar")) BETWEEN 1 AND 80)),
    ADD CONSTRAINT "promotions_code_check" CHECK ("code" IS NULL OR "code" ~ '^[A-Z0-9]{4,20}$'),
    -- A store offer has no code; a platform code has a code, a budget and a limit per customer.
    ADD CONSTRAINT "promotions_funding_check" CHECK (
        ("funded_by" = 'MERCHANT' AND "merchant_id" IS NOT NULL AND "store_id" IS NOT NULL
            AND "code" IS NULL AND cardinality("store_ids") = 0 AND cardinality("store_types") = 0)
        OR ("funded_by" = 'PLATFORM' AND "merchant_id" IS NULL AND "store_id" IS NULL
            AND "code" IS NOT NULL AND "budget_minor" IS NOT NULL AND "per_customer_limit" IS NOT NULL
            AND "product_scope" = 'ALL')),
    ADD CONSTRAINT "promotions_stores_check" CHECK (
        "store_ids" IS NOT NULL AND "store_types" IS NOT NULL
        AND (cardinality("store_ids") = 0 OR cardinality("store_types") = 0)),
    ADD CONSTRAINT "promotions_terms_check" CHECK (
        ("discount_type" = 'PERCENTAGE' AND "rate_bps" IS NOT NULL AND "rate_bps" BETWEEN 1 AND 10000
            AND "amount_minor" IS NULL
            AND ("max_discount_minor" IS NULL OR "max_discount_minor" BETWEEN 1 AND 1000000000000000))
        OR ("discount_type" = 'FIXED' AND "amount_minor" IS NOT NULL
            AND "amount_minor" BETWEEN 1 AND 1000000000000000
            AND "rate_bps" IS NULL AND "max_discount_minor" IS NULL)),
    ADD CONSTRAINT "promotions_min_items_check" CHECK (
        "min_items_minor" IS NULL OR "min_items_minor" BETWEEN 1 AND 1000000000000000),
    ADD CONSTRAINT "promotions_period_check" CHECK ("ends_at" > "starts_at"),
    ADD CONSTRAINT "promotions_limit_check" CHECK ("per_customer_limit" IS NULL OR "per_customer_limit" >= 1),
    ADD CONSTRAINT "promotions_budget_check" CHECK (
        "reserved_minor" >= 0 AND "spent_minor" >= 0
        AND ("budget_minor" IS NULL OR ("budget_minor" BETWEEN 1 AND 1000000000000000
            AND "reserved_minor" + "spent_minor" <= "budget_minor"))),
    ADD CONSTRAINT "promotions_activation_check" CHECK (
        ("activated_at" IS NULL) = ("activated_by" IS NULL)
        AND ("status" <> 'DRAFT' OR "activated_at" IS NULL)
        AND ("status" NOT IN ('ACTIVE', 'PAUSED') OR "activated_at" IS NOT NULL)),
    ADD CONSTRAINT "promotions_version_check" CHECK ("version" >= 0);

-- A code is unique among the unfinished promotions of a market.
CREATE UNIQUE INDEX "promotions_market_code_unfinished" ON "promotions"("market_id", "code")
    WHERE "code" IS NOT NULL AND "status" <> 'ENDED';

CREATE FUNCTION "promotions_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    counters CONSTANT text[] := ARRAY['reserved_minor', 'spent_minor', 'updated_at'];
    lifecycle CONSTANT text[] := ARRAY['status', 'version', 'budget_minor', 'activated_by',
        'activated_at', 'ended_at', 'reserved_minor', 'spent_minor', 'updated_at'];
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
CREATE TRIGGER "promotions_guard" BEFORE INSERT OR UPDATE OR DELETE ON "promotions"
    FOR EACH ROW EXECUTE FUNCTION "promotions_guard"();
CREATE TRIGGER "promotions_no_truncate" BEFORE TRUNCATE ON "promotions"
    FOR EACH STATEMENT EXECUTE FUNCTION "order_records_immutable"();

CREATE FUNCTION "promotion_products_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM "promotions"
                WHERE "id" = CASE WHEN TG_OP = 'INSERT' THEN NEW."promotion_id" ELSE OLD."promotion_id" END
                  AND ("status" <> 'DRAFT' OR "activated_at" IS NOT NULL)) OR TG_OP <> 'INSERT' THEN
        RAISE EXCEPTION 'the products of a promotion cannot change' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "promotion_products_guard" BEFORE INSERT OR UPDATE OR DELETE ON "promotion_products"
    FOR EACH ROW EXECUTE FUNCTION "promotion_products_guard"();
CREATE TRIGGER "promotion_products_no_truncate" BEFORE TRUNCATE ON "promotion_products"
    FOR EACH STATEMENT EXECUTE FUNCTION "order_records_immutable"();

-- RESERVED, then SPENT or RELEASED, once; a revision only lowers a reserved amount.
CREATE FUNCTION "promotion_redemptions_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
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
CREATE TRIGGER "promotion_redemptions_guard" BEFORE INSERT OR UPDATE OR DELETE ON "promotion_redemptions"
    FOR EACH ROW EXECUTE FUNCTION "promotion_redemptions_guard"();
CREATE TRIGGER "promotion_redemptions_no_truncate" BEFORE TRUNCATE ON "promotion_redemptions"
    FOR EACH STATEMENT EXECUTE FUNCTION "order_records_immutable"();

ALTER TABLE "promotion_redemptions"
    ADD CONSTRAINT "promotion_redemptions_amount_check" CHECK (
        "amount_minor" BETWEEN 0 AND 1000000000000000),
    ADD CONSTRAINT "promotion_redemptions_settled_check" CHECK (
        ("status" = 'RESERVED') = ("settled_at" IS NULL));

-- The budget counters follow the redemptions; the budget CHECK above then holds under concurrency.
CREATE FUNCTION "promotion_redemptions_count"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    reserved_delta BIGINT;
    spent_delta BIGINT := 0;
BEGIN
    IF TG_OP = 'INSERT' THEN
        reserved_delta := NEW."amount_minor";
    ELSIF NEW."status" = 'RESERVED' THEN
        reserved_delta := NEW."amount_minor" - OLD."amount_minor";
    ELSE
        reserved_delta := -OLD."amount_minor";
        IF NEW."status" = 'SPENT' THEN spent_delta := NEW."amount_minor"; END IF;
    END IF;
    UPDATE "promotions"
       SET "reserved_minor" = "reserved_minor" + reserved_delta,
           "spent_minor" = "spent_minor" + spent_delta
     WHERE "id" = NEW."promotion_id";
    RETURN NULL;
END;
$$;
CREATE TRIGGER "promotion_redemptions_count" AFTER INSERT OR UPDATE ON "promotion_redemptions"
    FOR EACH ROW EXECUTE FUNCTION "promotion_redemptions_count"();

REVOKE DELETE, TRUNCATE ON "promotions", "promotion_redemptions" FROM app_runtime;
REVOKE UPDATE, DELETE, TRUNCATE ON "promotion_products" FROM app_runtime;
