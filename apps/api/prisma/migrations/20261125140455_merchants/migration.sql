-- CreateEnum
CREATE TYPE "MerchantStatus" AS ENUM ('PENDING_REVIEW', 'ACTIVE', 'SUSPENDED', 'REJECTED');

-- CreateEnum
CREATE TYPE "StoreStatus" AS ENUM ('ACTIVE', 'PAUSED', 'CLOSED', 'SUSPENDED');

-- CreateEnum
CREATE TYPE "StoreKind" AS ENUM ('RESTAURANT', 'GROCERY');

-- CreateEnum
CREATE TYPE "DeliveryMode" AS ENUM ('PLATFORM_ONLY', 'STORE_ONLY', 'STORE_FIRST_THEN_PLATFORM');

-- CreateEnum
CREATE TYPE "InventoryMode" AS ENUM ('AVAILABILITY_ONLY', 'TRACKED');

-- CreateEnum
CREATE TYPE "MerchantRole" AS ENUM ('OWNER', 'MANAGER', 'STAFF');

-- CreateEnum
CREATE TYPE "MembershipStatus" AS ENUM ('ACTIVE', 'REMOVED');

-- AlterEnum
ALTER TYPE "UserRole" ADD VALUE 'MERCHANT';

-- CreateTable
CREATE TABLE "merchants" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "name_ar" TEXT,
    "contact_email" TEXT,
    "contact_phone" TEXT,
    "market_id" UUID NOT NULL,
    "status" "MerchantStatus" NOT NULL DEFAULT 'PENDING_REVIEW',
    "status_reason" TEXT,
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "merchants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stores" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "city_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "name_ar" TEXT,
    "kind" "StoreKind" NOT NULL,
    "address_text" TEXT NOT NULL,
    "latitude" DOUBLE PRECISION NOT NULL,
    "longitude" DOUBLE PRECISION NOT NULL,
    "phone" TEXT,
    "status" "StoreStatus" NOT NULL DEFAULT 'PAUSED',
    "delivery_mode" "DeliveryMode" NOT NULL,
    "inventory_mode" "InventoryMode" NOT NULL,
    "prep_time_minutes" INTEGER NOT NULL,
    "minimum_order_minor" BIGINT,
    "busy_until" TIMESTAMPTZ(3),
    "version" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "stores_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "store_hours" (
    "id" UUID NOT NULL,
    "store_id" UUID NOT NULL,
    "day_of_week" SMALLINT NOT NULL,
    "opens_minute" SMALLINT NOT NULL,
    "closes_minute" SMALLINT NOT NULL,

    CONSTRAINT "store_hours_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "store_closures" (
    "id" UUID NOT NULL,
    "store_id" UUID NOT NULL,
    "starts_at" TIMESTAMPTZ(3) NOT NULL,
    "ends_at" TIMESTAMPTZ(3) NOT NULL,
    "reason" TEXT NOT NULL,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "store_closures_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "merchant_members" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "role" "MerchantRole" NOT NULL,
    "all_branches" BOOLEAN NOT NULL DEFAULT false,
    "status" "MembershipStatus" NOT NULL DEFAULT 'ACTIVE',
    "invited_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "merchant_members_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "merchant_member_stores" (
    "member_id" UUID NOT NULL,
    "store_id" UUID NOT NULL,

    CONSTRAINT "merchant_member_stores_pkey" PRIMARY KEY ("member_id","store_id")
);

-- CreateTable
CREATE TABLE "merchant_invitations" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "role" "MerchantRole" NOT NULL,
    "all_branches" BOOLEAN NOT NULL DEFAULT false,
    "store_ids" UUID[],
    "token_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "accepted_at" TIMESTAMPTZ(3),
    "accepted_user_id" UUID,
    "revoked_at" TIMESTAMPTZ(3),
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "merchant_invitations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "merchants_market_id_idx" ON "merchants"("market_id");

-- CreateIndex
CREATE INDEX "merchants_status_idx" ON "merchants"("status");

-- CreateIndex
CREATE INDEX "stores_merchant_id_idx" ON "stores"("merchant_id");

-- CreateIndex
CREATE INDEX "stores_city_id_idx" ON "stores"("city_id");

-- CreateIndex
CREATE UNIQUE INDEX "store_hours_store_id_day_of_week_opens_minute_key" ON "store_hours"("store_id", "day_of_week", "opens_minute");

-- CreateIndex
CREATE INDEX "store_closures_store_id_ends_at_idx" ON "store_closures"("store_id", "ends_at");

-- CreateIndex
CREATE INDEX "merchant_members_user_id_idx" ON "merchant_members"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "merchant_members_merchant_id_user_id_key" ON "merchant_members"("merchant_id", "user_id");

-- CreateIndex
CREATE UNIQUE INDEX "merchant_invitations_token_hash_key" ON "merchant_invitations"("token_hash");

-- CreateIndex
CREATE INDEX "merchant_invitations_merchant_id_email_idx" ON "merchant_invitations"("merchant_id", "email");

-- AddForeignKey
ALTER TABLE "merchants" ADD CONSTRAINT "merchants_market_id_fkey" FOREIGN KEY ("market_id") REFERENCES "markets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stores" ADD CONSTRAINT "stores_merchant_id_fkey" FOREIGN KEY ("merchant_id") REFERENCES "merchants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stores" ADD CONSTRAINT "stores_city_id_fkey" FOREIGN KEY ("city_id") REFERENCES "cities"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "store_hours" ADD CONSTRAINT "store_hours_store_id_fkey" FOREIGN KEY ("store_id") REFERENCES "stores"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "store_closures" ADD CONSTRAINT "store_closures_store_id_fkey" FOREIGN KEY ("store_id") REFERENCES "stores"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "merchant_members" ADD CONSTRAINT "merchant_members_merchant_id_fkey" FOREIGN KEY ("merchant_id") REFERENCES "merchants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "merchant_members" ADD CONSTRAINT "merchant_members_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "merchant_member_stores" ADD CONSTRAINT "merchant_member_stores_member_id_fkey" FOREIGN KEY ("member_id") REFERENCES "merchant_members"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "merchant_member_stores" ADD CONSTRAINT "merchant_member_stores_store_id_fkey" FOREIGN KEY ("store_id") REFERENCES "stores"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "merchant_invitations" ADD CONSTRAINT "merchant_invitations_merchant_id_fkey" FOREIGN KEY ("merchant_id") REFERENCES "merchants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ─── Hand-written SQL: merchant invariants (D-022, D-004, ADR-0011) ─────────

ALTER TABLE "merchants"
    ADD CONSTRAINT "merchants_name_check" CHECK (length(btrim("name")) BETWEEN 1 AND 150);

ALTER TABLE "stores"
    ADD CONSTRAINT "stores_name_check" CHECK (length(btrim("name")) BETWEEN 1 AND 150),
    ADD CONSTRAINT "stores_address_check" CHECK (length(btrim("address_text")) BETWEEN 5 AND 500),
    ADD CONSTRAINT "stores_location_check"
        CHECK ("latitude" BETWEEN -90 AND 90 AND "longitude" BETWEEN -180 AND 180
               AND NOT ("latitude" = 0 AND "longitude" = 0)),
    ADD CONSTRAINT "stores_prep_time_check" CHECK ("prep_time_minutes" BETWEEN 1 AND 240),
    ADD CONSTRAINT "stores_minimum_order_check"
        CHECK ("minimum_order_minor" IS NULL OR "minimum_order_minor" BETWEEN 0 AND 1000000000000000);

-- Branch location lookups (nearby stores, service-area coverage); expression index, no extra column.
CREATE INDEX "stores_location_gist" ON "stores" USING GIST (
    (extensions.ST_SetSRID(extensions.ST_MakePoint("longitude", "latitude"), 4326)::extensions.geography)
);

-- A branch's city must be in the merchant's market (D-004), so a branch never settles elsewhere.
CREATE FUNCTION "stores_city_in_merchant_market"() RETURNS trigger
    LANGUAGE plpgsql AS $$
DECLARE
    city_market uuid;
    merchant_market uuid;
BEGIN
    SELECT market_id INTO city_market FROM cities WHERE id = NEW.city_id;
    SELECT market_id INTO merchant_market FROM merchants WHERE id = NEW.merchant_id;
    IF city_market IS NULL OR city_market IS DISTINCT FROM merchant_market THEN
        RAISE EXCEPTION 'store city market % differs from merchant market %', city_market, merchant_market
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "stores_city_in_merchant_market"
    BEFORE INSERT OR UPDATE OF "city_id", "merchant_id" ON "stores"
    FOR EACH ROW EXECUTE FUNCTION "stores_city_in_merchant_market"();

ALTER TABLE "store_hours"
    ADD CONSTRAINT "store_hours_day_check" CHECK ("day_of_week" BETWEEN 0 AND 6),
    ADD CONSTRAINT "store_hours_range_check"
        CHECK ("opens_minute" BETWEEN 0 AND 1439 AND "closes_minute" BETWEEN 1 AND 1440
               AND "closes_minute" <> "opens_minute");

ALTER TABLE "store_closures"
    ADD CONSTRAINT "store_closures_period_check" CHECK ("ends_at" > "starts_at"),
    ADD CONSTRAINT "store_closures_reason_check" CHECK (length(btrim("reason")) BETWEEN 1 AND 300);

-- Owners always cover every branch.
ALTER TABLE "merchant_members"
    ADD CONSTRAINT "merchant_members_owner_all_branches_check" CHECK ("role" <> 'OWNER' OR "all_branches");

ALTER TABLE "merchant_invitations"
    ADD CONSTRAINT "merchant_invitations_email_check" CHECK ("email" = lower("email") AND "email" LIKE '%@%'),
    ADD CONSTRAINT "merchant_invitations_owner_all_branches_check" CHECK ("role" <> 'OWNER' OR "all_branches"),
    ADD CONSTRAINT "merchant_invitations_expiry_check" CHECK ("expires_at" > "created_at");
