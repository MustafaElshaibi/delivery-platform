-- T-MERCHANT-007 (D-068, D-069, ADR-0046): store types become managed data. `stores.kind` and
-- `commission_rules.store_kind` turn from the enum into text that references `store_types.code`.
CREATE TYPE "StoreTypeStatus" AS ENUM ('ACTIVE', 'INACTIVE');

CREATE TABLE "store_types" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "name_ar" TEXT NOT NULL,
    "icon" TEXT NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "status" "StoreTypeStatus" NOT NULL DEFAULT 'ACTIVE',
    "default_inventory_mode" "InventoryMode" NOT NULL,
    "asks_missing_items" BOOLEAN NOT NULL DEFAULT false,
    "hides_address" BOOLEAN NOT NULL DEFAULT false,
    "regulated" BOOLEAN NOT NULL DEFAULT false,
    "required_documents" "MerchantDocumentType"[] DEFAULT ARRAY[]::"MerchantDocumentType"[],
    "version" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "store_types_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "store_types_code_key" ON "store_types"("code");

CREATE TABLE "store_type_markets" (
    "store_type_id" UUID NOT NULL,
    "market_id" UUID NOT NULL,
    "enabled" BOOLEAN NOT NULL,
    "updated_by" UUID,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "store_type_markets_pkey" PRIMARY KEY ("store_type_id", "market_id")
);
CREATE INDEX "store_type_markets_market_id_idx" ON "store_type_markets"("market_id");

ALTER TABLE "store_type_markets"
    ADD CONSTRAINT "store_type_markets_store_type_id_fkey" FOREIGN KEY ("store_type_id")
        REFERENCES "store_types"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "store_type_markets_market_id_fkey" FOREIGN KEY ("market_id")
        REFERENCES "markets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ── Hand-written ────────────────────────────────────────────────────────────
ALTER TABLE "store_types"
    ADD CONSTRAINT "store_types_code_check" CHECK ("code" ~ '^[A-Z][A-Z0-9_]{1,31}$'),
    ADD CONSTRAINT "store_types_name_check" CHECK (
        length(btrim("name")) BETWEEN 1 AND 80 AND length(btrim("name_ar")) BETWEEN 1 AND 80),
    ADD CONSTRAINT "store_types_icon_check" CHECK ("icon" ~ '^[a-z][a-z_]{1,31}$'),
    ADD CONSTRAINT "store_types_sort_check" CHECK ("sort_order" BETWEEN 0 AND 100000),
    ADD CONSTRAINT "store_types_version_check" CHECK ("version" >= 0),
    ADD CONSTRAINT "store_types_documents_check" CHECK (
        "required_documents" IS NOT NULL AND array_position("required_documents", NULL) IS NULL);

-- Branches, commission rules and clients refer to the code: it never changes.
CREATE FUNCTION "store_types_guard"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF NEW."id" IS DISTINCT FROM OLD."id" OR NEW."code" IS DISTINCT FROM OLD."code" THEN
        RAISE EXCEPTION 'a store type code cannot change' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "store_types_guard" BEFORE UPDATE ON "store_types"
    FOR EACH ROW EXECUTE FUNCTION "store_types_guard"();

-- Types and market switches are turned off, never removed.
REVOKE DELETE, TRUNCATE ON "store_types", "store_type_markets" FROM app_runtime;

-- Reference data (like countries). Which documents are required is the owner's setting; no claim
-- is made that any law requires them. PHARMACY stays off until legal approval (D-069).
INSERT INTO "store_types" ("id", "code", "name", "name_ar", "icon", "sort_order", "status",
        "default_inventory_mode", "asks_missing_items", "hides_address", "regulated",
        "required_documents")
VALUES
    (gen_random_uuid(), 'RESTAURANT', 'Restaurant', 'مطعم', 'restaurant', 10, 'ACTIVE',
        'AVAILABILITY_ONLY', false, false, false, '{}'),
    (gen_random_uuid(), 'GROCERY', 'Grocery', 'بقالة', 'grocery', 20, 'ACTIVE',
        'TRACKED', true, false, false, '{}'),
    (gen_random_uuid(), 'SUPERMARKET', 'Supermarket', 'سوبرماركت', 'supermarket', 30, 'ACTIVE',
        'TRACKED', true, false, false, '{}'),
    (gen_random_uuid(), 'SHOP', 'Shop', 'متجر', 'shop', 40, 'ACTIVE',
        'TRACKED', false, false, false, '{}'),
    (gen_random_uuid(), 'BAKERY', 'Bakery', 'مخبز', 'bakery', 50, 'ACTIVE',
        'AVAILABILITY_ONLY', false, false, false, '{}'),
    (gen_random_uuid(), 'HOME_KITCHEN', 'Home kitchen', 'مطبخ منزلي', 'home_kitchen', 60, 'ACTIVE',
        'AVAILABILITY_ONLY', false, true, false, '{OWNER_ID,FOOD_SAFETY}'),
    (gen_random_uuid(), 'PHARMACY', 'Pharmacy', 'صيدلية', 'pharmacy', 70, 'INACTIVE',
        'TRACKED', false, false, true, '{COMMERCIAL_REGISTRATION,ACTIVITY_LICENCE}');

-- What existed keeps working: restaurants and groceries stay offered in every existing market.
-- A market created later offers nothing until an administrator enables types for it.
INSERT INTO "store_type_markets" ("store_type_id", "market_id", "enabled")
SELECT t."id", m."id", true
  FROM "store_types" t CROSS JOIN "markets" m
 WHERE t."code" IN ('RESTAURANT', 'GROCERY');

-- Enum → text. A column type change rewrites the table without firing row triggers, so the
-- immutable commission rules keep their rows, and PostgreSQL rebuilds their unique index.
ALTER TABLE "stores" ALTER COLUMN "kind" TYPE TEXT USING "kind"::text;
ALTER TABLE "commission_rules" ALTER COLUMN "store_kind" TYPE TEXT USING "store_kind"::text;
DROP TYPE "StoreKind";

ALTER TABLE "stores" ADD CONSTRAINT "stores_kind_fkey" FOREIGN KEY ("kind")
    REFERENCES "store_types"("code") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "commission_rules" ADD CONSTRAINT "commission_rules_store_kind_fkey"
    FOREIGN KEY ("store_kind") REFERENCES "store_types"("code") ON DELETE RESTRICT ON UPDATE RESTRICT;

CREATE INDEX "stores_kind_idx" ON "stores"("kind");

-- A wrongly accepted document can be withdrawn: ACCEPTED → REJECTED, once, with its own reviewer
-- and reason. Every other change stays refused.
CREATE OR REPLACE FUNCTION "merchant_documents_guard"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF NOT (OLD."status" = 'SUBMITTED' OR (OLD."status" = 'ACCEPTED' AND NEW."status" = 'REJECTED')) THEN
        RAISE EXCEPTION 'a reviewed document is final' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."id" IS DISTINCT FROM OLD."id"
        OR NEW."merchant_id" IS DISTINCT FROM OLD."merchant_id"
        OR NEW."file_id" IS DISTINCT FROM OLD."file_id"
        OR NEW."type" IS DISTINCT FROM OLD."type"
        OR NEW."uploaded_by_id" IS DISTINCT FROM OLD."uploaded_by_id"
        OR NEW."created_at" IS DISTINCT FROM OLD."created_at" THEN
        RAISE EXCEPTION 'merchant document facts cannot change' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;
