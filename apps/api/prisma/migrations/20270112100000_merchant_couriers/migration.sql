-- T-DELIVERY-011 (slice A): merchant couriers (D-014, D-022), the delivery leg of STORE_ONLY and
-- STORE_FIRST_THEN_PLATFORM branches, and who holds collected cash (D-012).

-- CreateEnum
CREATE TYPE "CourierKind" AS ENUM ('PLATFORM', 'MERCHANT');
CREATE TYPE "DeliveryLeg" AS ENUM ('STORE', 'PLATFORM');
CREATE TYPE "CourierNominationStatus" AS ENUM ('PENDING', 'ACCEPTED', 'DECLINED', 'REVOKED', 'EXPIRED');
CREATE TYPE "CashCustody" AS ENUM ('PLATFORM', 'MERCHANT');
CREATE TYPE "DeliveryFeeOwner" AS ENUM ('MERCHANT', 'PLATFORM');
CREATE TYPE "LegChangeReason" AS ENUM ('STORE_LEG_TIMEOUT', 'STORE_LEG_DECLINED', 'NO_STORE_COURIER', 'STAFF');

-- ── Courier profiles ────────────────────────────────────────────────────────

ALTER TABLE "courier_profiles"
    ADD COLUMN "kind" "CourierKind" NOT NULL DEFAULT 'PLATFORM',
    ADD COLUMN "employer_merchant_id" UUID,
    ADD COLUMN "all_branches" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "employment_ended_at" TIMESTAMPTZ(3);

ALTER TABLE "courier_profiles"
    ADD CONSTRAINT "courier_profiles_employer_merchant_id_fkey" FOREIGN KEY ("employer_merchant_id")
        REFERENCES "merchants"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "courier_profiles_employer_check"
        CHECK (("kind" = 'MERCHANT') = ("employer_merchant_id" IS NOT NULL)),
    ADD CONSTRAINT "courier_profiles_scope_check"
        CHECK ("kind" = 'MERCHANT' OR NOT "all_branches"),
    -- Ended employment keeps the profile suspended; a new nomination or application resets it.
    ADD CONSTRAINT "courier_profiles_employment_check"
        CHECK ("employment_ended_at" IS NULL OR ("kind" = 'MERCHANT' AND "status" = 'SUSPENDED'));

CREATE INDEX "courier_profiles_employer_idx" ON "courier_profiles" ("employer_merchant_id", "status", "availability")
    WHERE "employer_merchant_id" IS NOT NULL;

CREATE TABLE "courier_profile_stores" (
    "user_id" UUID NOT NULL,
    "store_id" UUID NOT NULL,
    CONSTRAINT "courier_profile_stores_pkey" PRIMARY KEY ("user_id", "store_id"),
    CONSTRAINT "courier_profile_stores_user_id_fkey" FOREIGN KEY ("user_id")
        REFERENCES "courier_profiles"("user_id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "courier_profile_stores_store_id_fkey" FOREIGN KEY ("store_id")
        REFERENCES "stores"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "courier_profile_stores_store_id_idx" ON "courier_profile_stores" ("store_id");

-- A merchant courier's branch scope only names branches of their employer.
CREATE FUNCTION "courier_profile_stores_guard"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM "courier_profiles" cp
                     JOIN "stores" s ON s."id" = NEW."store_id"
                    WHERE cp."user_id" = NEW."user_id" AND cp."employer_merchant_id" = s."merchant_id") THEN
        RAISE EXCEPTION 'a courier''s branches belong to their employer' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "courier_profile_stores_guard" BEFORE INSERT OR UPDATE ON "courier_profile_stores"
    FOR EACH ROW EXECUTE FUNCTION "courier_profile_stores_guard"();

-- Who a courier works for never changes while they hold a delivery.
CREATE FUNCTION "courier_profiles_employer_guard"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF (NEW."kind" <> OLD."kind" OR NEW."employer_merchant_id" IS DISTINCT FROM OLD."employer_merchant_id")
       AND EXISTS (SELECT 1 FROM "delivery_assignments" a
                    WHERE a."courier_id" = OLD."user_id" AND a."status" = 'ACTIVE') THEN
        RAISE EXCEPTION 'the courier holds a delivery' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "courier_profiles_employer_guard" BEFORE UPDATE ON "courier_profiles"
    FOR EACH ROW EXECUTE FUNCTION "courier_profiles_employer_guard"();

-- ── Nominations (D-022): the merchant names a phone; the person decides ─────

CREATE TABLE "merchant_courier_nominations" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "phone" TEXT NOT NULL,
    "all_branches" BOOLEAN NOT NULL,
    "store_ids" UUID[] NOT NULL,
    "vehicle_type" "VehicleType" NOT NULL,
    "status" "CourierNominationStatus" NOT NULL DEFAULT 'PENDING',
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "nominated_by" UUID NOT NULL,
    "accepted_by" UUID,
    "responded_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "merchant_courier_nominations_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "merchant_courier_nominations_merchant_id_fkey" FOREIGN KEY ("merchant_id")
        REFERENCES "merchants"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "merchant_courier_nominations_phone_check" CHECK ("phone" ~ '^\+[1-9][0-9]{6,14}$'),
    CONSTRAINT "merchant_courier_nominations_scope_check"
        CHECK ("all_branches" = (cardinality("store_ids") = 0)),
    CONSTRAINT "merchant_courier_nominations_accepted_check"
        CHECK (("status" = 'ACCEPTED') = ("accepted_by" IS NOT NULL)),
    CONSTRAINT "merchant_courier_nominations_responded_check"
        CHECK (("status" = 'PENDING') = ("responded_at" IS NULL))
);
CREATE UNIQUE INDEX "merchant_courier_nominations_one_pending"
    ON "merchant_courier_nominations" ("merchant_id", "phone") WHERE "status" = 'PENDING';
CREATE INDEX "merchant_courier_nominations_merchant_idx"
    ON "merchant_courier_nominations" ("merchant_id", "created_at");
CREATE INDEX "merchant_courier_nominations_phone_idx"
    ON "merchant_courier_nominations" ("phone", "status");

-- Only a PENDING nomination changes, once, and never what was nominated.
CREATE FUNCTION "merchant_courier_nominations_guard"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'nominations are never deleted' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF OLD."status" <> 'PENDING' THEN
        RAISE EXCEPTION 'the nomination is closed' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."merchant_id" <> OLD."merchant_id" OR NEW."phone" <> OLD."phone"
       OR NEW."all_branches" <> OLD."all_branches" OR NEW."store_ids" <> OLD."store_ids"
       OR NEW."vehicle_type" <> OLD."vehicle_type" OR NEW."expires_at" <> OLD."expires_at"
       OR NEW."nominated_by" <> OLD."nominated_by" THEN
        RAISE EXCEPTION 'the nomination is immutable' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "merchant_courier_nominations_guard" BEFORE UPDATE OR DELETE ON "merchant_courier_nominations"
    FOR EACH ROW EXECUTE FUNCTION "merchant_courier_nominations_guard"();
REVOKE DELETE, TRUNCATE ON "merchant_courier_nominations" FROM app_runtime;

-- ── Delivery legs ──────────────────────────────────────────────────────────

ALTER TABLE "deliveries"
    ADD COLUMN "leg" "DeliveryLeg" NOT NULL DEFAULT 'PLATFORM',
    ADD COLUMN "leg_started_at" TIMESTAMPTZ(3);
UPDATE "deliveries" SET "leg" = 'STORE' WHERE "mode" = 'STORE_ONLY';
ALTER TABLE "deliveries"
    ADD CONSTRAINT "deliveries_leg_check" CHECK (
        ("mode" <> 'PLATFORM_ONLY' OR "leg" = 'PLATFORM')
        AND ("mode" <> 'STORE_ONLY' OR "leg" = 'STORE'));

-- The leg only moves STORE -> PLATFORM, while searching with no courier, for STORE_FIRST.
CREATE FUNCTION "deliveries_leg_guard"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF NEW."mode" <> OLD."mode" THEN
        RAISE EXCEPTION 'the delivery mode is immutable' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW."leg" <> OLD."leg" THEN
        IF NOT (OLD."leg" = 'STORE' AND NEW."leg" = 'PLATFORM'
                AND OLD."mode" = 'STORE_FIRST_THEN_PLATFORM'
                AND OLD."status" = 'SEARCHING' AND NEW."status" = 'SEARCHING'
                AND OLD."courier_id" IS NULL AND NEW."courier_id" IS NULL) THEN
            RAISE EXCEPTION 'delivery leg % -> % is not allowed', OLD."leg", NEW."leg"
                USING ERRCODE = 'check_violation';
        END IF;
        IF NEW."version" <> OLD."version" + 1 THEN
            RAISE EXCEPTION 'delivery version must increase by one' USING ERRCODE = 'check_violation';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "deliveries_leg_guard" BEFORE UPDATE ON "deliveries"
    FOR EACH ROW EXECUTE FUNCTION "deliveries_leg_guard"();

-- A platform courier never holds a STORE leg; a merchant courier only the STORE leg of a branch of
-- their own merchant.
CREATE FUNCTION "delivery_courier_fits_leg"(p_courier uuid, p_leg "DeliveryLeg", p_store uuid)
    RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT EXISTS (
        SELECT 1 FROM "courier_profiles" cp
         WHERE cp."user_id" = p_courier
           AND ((p_leg = 'PLATFORM' AND cp."kind" = 'PLATFORM')
                OR (p_leg = 'STORE' AND cp."kind" = 'MERCHANT'
                    AND cp."employer_merchant_id" = (SELECT "merchant_id" FROM "stores" WHERE "id" = p_store))))
$$;

CREATE FUNCTION "deliveries_courier_leg_guard"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF NEW."courier_id" IS NOT DISTINCT FROM OLD."courier_id" THEN
            RETURN NEW;
        END IF;
    END IF;
    IF NEW."courier_id" IS NOT NULL
       AND NOT "delivery_courier_fits_leg"(NEW."courier_id", NEW."leg", NEW."store_id") THEN
        RAISE EXCEPTION 'the courier does not serve this delivery leg' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "deliveries_courier_leg_guard" BEFORE INSERT OR UPDATE ON "deliveries"
    FOR EACH ROW EXECUTE FUNCTION "deliveries_courier_leg_guard"();

-- Offers and assignments remember the leg they were made for; store-leg ones carry no pay.
ALTER TABLE "delivery_offers" ADD COLUMN "leg" "DeliveryLeg" NOT NULL DEFAULT 'PLATFORM';
ALTER TABLE "delivery_assignments" ADD COLUMN "leg" "DeliveryLeg" NOT NULL DEFAULT 'PLATFORM';
ALTER TABLE "delivery_offers"
    ADD CONSTRAINT "delivery_offers_store_leg_pay_check"
        CHECK ("leg" <> 'STORE' OR ("payout_minor" IS NULL AND "payout_rule_id" IS NULL));
ALTER TABLE "delivery_assignments"
    ADD CONSTRAINT "delivery_assignments_store_leg_pay_check"
        CHECK ("leg" <> 'STORE' OR ("payout_minor" IS NULL AND "payout_rule_id" IS NULL));

CREATE FUNCTION "delivery_leg_snapshot_guard"() RETURNS trigger
    LANGUAGE plpgsql AS $$
DECLARE
    delivery record;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF NEW."leg" <> OLD."leg" OR NEW."courier_id" <> OLD."courier_id"
           OR NEW."delivery_id" <> OLD."delivery_id" THEN
            RAISE EXCEPTION 'the leg snapshot is immutable' USING ERRCODE = 'insufficient_privilege';
        END IF;
        RETURN NEW;
    END IF;
    SELECT "leg", "store_id" INTO delivery FROM "deliveries" WHERE "id" = NEW."delivery_id";
    IF FOUND AND (NEW."leg" <> delivery."leg"
                  OR NOT "delivery_courier_fits_leg"(NEW."courier_id", NEW."leg", delivery."store_id")) THEN
        RAISE EXCEPTION 'the courier does not serve this delivery leg' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "delivery_offers_leg_guard" BEFORE INSERT OR UPDATE ON "delivery_offers"
    FOR EACH ROW EXECUTE FUNCTION "delivery_leg_snapshot_guard"();
CREATE TRIGGER "delivery_assignments_leg_guard" BEFORE INSERT OR UPDATE ON "delivery_assignments"
    FOR EACH ROW EXECUTE FUNCTION "delivery_leg_snapshot_guard"();

-- The platform pays a merchant courier nothing: no additions, no courier compensation.
CREATE FUNCTION "courier_pay_additions_leg_guard"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM "delivery_assignments" WHERE "id" = NEW."assignment_id" AND "leg" = 'STORE') THEN
        RAISE EXCEPTION 'a merchant courier earns nothing from the platform' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "courier_pay_additions_leg_guard" BEFORE INSERT ON "courier_pay_additions"
    FOR EACH ROW EXECUTE FUNCTION "courier_pay_additions_leg_guard"();

CREATE FUNCTION "compensation_proposals_leg_guard"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF NEW."beneficiary" = 'COURIER'
       AND EXISTS (SELECT 1 FROM "delivery_incidents" i
                     JOIN "deliveries" d ON d."id" = i."delivery_id"
                    WHERE i."id" = NEW."incident_id" AND d."leg" = 'STORE') THEN
        RAISE EXCEPTION 'a merchant courier earns nothing from the platform' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "compensation_proposals_leg_guard" BEFORE INSERT ON "compensation_proposals"
    FOR EACH ROW EXECUTE FUNCTION "compensation_proposals_leg_guard"();

-- ── Delivery fee ownership (STORE_FIRST fallback): append-only ──────────────

CREATE TABLE "delivery_fee_ownership_changes" (
    "id" UUID NOT NULL,
    "delivery_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "from_owner" "DeliveryFeeOwner" NOT NULL,
    "to_owner" "DeliveryFeeOwner" NOT NULL,
    "delivery_fee_minor" BIGINT NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "reason" "LegChangeReason" NOT NULL,
    "actor_type" "DeliveryActorType" NOT NULL,
    "actor_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "delivery_fee_ownership_changes_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "delivery_fee_ownership_changes_delivery_id_fkey" FOREIGN KEY ("delivery_id")
        REFERENCES "deliveries"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "delivery_fee_ownership_changes_order_id_fkey" FOREIGN KEY ("order_id")
        REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "delivery_fee_ownership_changes_merchant_id_fkey" FOREIGN KEY ("merchant_id")
        REFERENCES "merchants"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "delivery_fee_ownership_changes_direction_check"
        CHECK ("from_owner" = 'MERCHANT' AND "to_owner" = 'PLATFORM'),
    CONSTRAINT "delivery_fee_ownership_changes_fee_check"
        CHECK ("delivery_fee_minor" >= 0 AND "currency" ~ '^[A-Z]{3}$'),
    CONSTRAINT "delivery_fee_ownership_changes_actor_check"
        CHECK (("reason" = 'STAFF') = ("actor_type" <> 'SYSTEM')
               AND ("actor_type" = 'SYSTEM') = ("actor_id" IS NULL))
);
CREATE UNIQUE INDEX "delivery_fee_ownership_changes_delivery_id_key"
    ON "delivery_fee_ownership_changes" ("delivery_id");
CREATE INDEX "delivery_fee_ownership_changes_order_idx" ON "delivery_fee_ownership_changes" ("order_id");
CREATE TRIGGER "delivery_fee_ownership_changes_immutable"
    BEFORE UPDATE OR DELETE ON "delivery_fee_ownership_changes"
    FOR EACH ROW EXECUTE FUNCTION "delivery_records_immutable"();
CREATE TRIGGER "delivery_fee_ownership_changes_no_truncate"
    BEFORE TRUNCATE ON "delivery_fee_ownership_changes"
    FOR EACH STATEMENT EXECUTE FUNCTION "delivery_records_immutable"();
REVOKE UPDATE, DELETE, TRUNCATE ON "delivery_fee_ownership_changes" FROM app_runtime;

-- ── Cash custody (D-012): who holds what the courier collected ──────────────

ALTER TABLE "payments" ADD COLUMN "cash_custody" "CashCustody";
UPDATE "payments" SET "cash_custody" = 'PLATFORM' WHERE "method" = 'CASH' AND "status" = 'COLLECTED';
ALTER TABLE "payments"
    ADD CONSTRAINT "payments_cash_custody_check"
        CHECK (("cash_custody" IS NOT NULL) = ("method" = 'CASH' AND "status" = 'COLLECTED'));

CREATE FUNCTION "payments_custody_guard"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF OLD."cash_custody" IS NOT NULL AND NEW."cash_custody" IS DISTINCT FROM OLD."cash_custody" THEN
        RAISE EXCEPTION 'cash custody is immutable' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "payments_custody_guard" BEFORE UPDATE ON "payments"
    FOR EACH ROW EXECUTE FUNCTION "payments_custody_guard"();

ALTER TABLE "cash_discrepancies" ADD COLUMN "custody" "CashCustody" NOT NULL DEFAULT 'PLATFORM';
-- The platform holds no merchant cash: such a difference is only reviewed (NO_LEDGER_EFFECT).
ALTER TABLE "cash_discrepancies"
    ADD CONSTRAINT "cash_discrepancies_custody_check" CHECK (
        ("custody" = 'MERCHANT'
            AND "kind" <> 'COURIER_REMITTANCE_SHORTAGE'
            AND ("proposed_resolution" IS NULL OR "proposed_resolution" = 'NO_LEDGER_EFFECT')
            AND ("resolution" IS NULL OR "resolution" = 'NO_LEDGER_EFFECT'))
        OR ("custody" = 'PLATFORM'
            AND "proposed_resolution" IS DISTINCT FROM 'NO_LEDGER_EFFECT'
            AND "resolution" IS DISTINCT FROM 'NO_LEDGER_EFFECT'));

CREATE FUNCTION "cash_discrepancies_custody_guard"() RETURNS trigger
    LANGUAGE plpgsql AS $$
DECLARE
    paid "CashCustody";
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF NEW."custody" <> OLD."custody" THEN
            RAISE EXCEPTION 'cash custody is immutable' USING ERRCODE = 'insufficient_privilege';
        END IF;
        RETURN NEW;
    END IF;
    IF NEW."payment_id" IS NOT NULL THEN
        SELECT "cash_custody" INTO paid FROM "payments" WHERE "id" = NEW."payment_id";
        IF NEW."custody" IS DISTINCT FROM COALESCE(paid, 'PLATFORM') THEN
            RAISE EXCEPTION 'a difference has the custody of its payment' USING ERRCODE = 'check_violation';
        END IF;
    ELSIF NEW."custody" <> 'PLATFORM' THEN
        RAISE EXCEPTION 'only a collection can concern merchant cash' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "cash_discrepancies_custody_guard" BEFORE INSERT OR UPDATE ON "cash_discrepancies"
    FOR EACH ROW EXECUTE FUNCTION "cash_discrepancies_custody_guard"();
