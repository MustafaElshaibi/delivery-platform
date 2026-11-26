-- CreateEnum
CREATE TYPE "PolicyScope" AS ENUM ('PLATFORM', 'MARKET', 'CITY', 'STORE', 'COURIER');

-- CreateTable
CREATE TABLE "policy_revisions" (
    "id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "scope" "PolicyScope" NOT NULL,
    "subject_id" UUID NOT NULL,
    "market_id" UUID,
    "city_id" UUID,
    "store_id" UUID,
    "courier_id" UUID,
    "revision" INTEGER NOT NULL,
    "value" JSONB,
    "reason" TEXT NOT NULL,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "policy_revisions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "policy_revisions_key_scope_subject_id_revision_key" ON "policy_revisions"("key", "scope", "subject_id", "revision");

-- AddForeignKey
ALTER TABLE "policy_revisions" ADD CONSTRAINT "policy_revisions_market_id_fkey" FOREIGN KEY ("market_id") REFERENCES "markets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "policy_revisions" ADD CONSTRAINT "policy_revisions_city_id_fkey" FOREIGN KEY ("city_id") REFERENCES "cities"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "policy_revisions" ADD CONSTRAINT "policy_revisions_store_id_fkey" FOREIGN KEY ("store_id") REFERENCES "stores"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "policy_revisions" ADD CONSTRAINT "policy_revisions_courier_id_fkey" FOREIGN KEY ("courier_id") REFERENCES "courier_profiles"("user_id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ── Hand-written (ADR-0012) ─────────────────────────────────────────────────

-- Exactly the foreign key of the scope is set, and it equals subject_id (nil UUID for PLATFORM).
ALTER TABLE "policy_revisions"
    ADD CONSTRAINT "policy_revisions_subject_check" CHECK (
        CASE "scope"
            WHEN 'PLATFORM' THEN "subject_id" = '00000000-0000-0000-0000-000000000000'
                AND num_nonnulls("market_id", "city_id", "store_id", "courier_id") = 0
            WHEN 'MARKET' THEN "subject_id" = "market_id"
                AND num_nonnulls("city_id", "store_id", "courier_id") = 0
            WHEN 'CITY' THEN "subject_id" = "city_id"
                AND num_nonnulls("market_id", "store_id", "courier_id") = 0
            WHEN 'STORE' THEN "subject_id" = "store_id"
                AND num_nonnulls("market_id", "city_id", "courier_id") = 0
            WHEN 'COURIER' THEN "subject_id" = "courier_id"
                AND num_nonnulls("market_id", "city_id", "store_id") = 0
        END),
    ADD CONSTRAINT "policy_revisions_key_check" CHECK ("key" ~ '^[a-z][a-z_]*(\.[a-z][a-z_]*)+$'),
    ADD CONSTRAINT "policy_revisions_revision_check" CHECK ("revision" >= 1),
    ADD CONSTRAINT "policy_revisions_reason_check" CHECK (length(btrim("reason")) BETWEEN 3 AND 500),
    ADD CONSTRAINT "policy_revisions_value_check" CHECK ("value" IS NULL OR jsonb_typeof("value") = 'object');

-- Append-only: a change or a rollback is a new revision.
CREATE FUNCTION "policy_revisions_immutable"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'policy revisions are append-only (%)', TG_OP USING ERRCODE = 'insufficient_privilege';
END;
$$;
CREATE TRIGGER "policy_revisions_immutable" BEFORE UPDATE OR DELETE ON "policy_revisions"
    FOR EACH ROW EXECUTE FUNCTION "policy_revisions_immutable"();
CREATE TRIGGER "policy_revisions_no_truncate" BEFORE TRUNCATE ON "policy_revisions"
    FOR EACH STATEMENT EXECUTE FUNCTION "policy_revisions_immutable"();
REVOKE UPDATE, DELETE, TRUNCATE ON "policy_revisions" FROM app_runtime;

-- Platform defaults (session 15 owner decisions; editable in the Admin Dashboard). Policies with no
-- approved value (the courier cash limit) have no platform row.
INSERT INTO "policy_revisions" ("id", "key", "scope", "subject_id", "revision", "value", "reason") VALUES
    (gen_random_uuid(), 'dispatch.radii', 'PLATFORM', '00000000-0000-0000-0000-000000000000', 1,
     '{"stepsMeters": [3000, 5000, 8000]}', 'Initial default (D-008, session 15)'),
    (gen_random_uuid(), 'dispatch.timing', 'PLATFORM', '00000000-0000-0000-0000-000000000000', 1,
     '{"leadTimeMinutes": 10, "offerTtlSeconds": 45, "locationMaxAgeSeconds": 120}', 'Initial default (D-008, session 15)'),
    (gen_random_uuid(), 'dispatch.escalation', 'PLATFORM', '00000000-0000-0000-0000-000000000000', 1,
     '{"afterOffers": 5, "afterMinutes": 5}', 'Initial default (D-008)'),
    (gen_random_uuid(), 'customer.cash_orders', 'PLATFORM', '00000000-0000-0000-0000-000000000000', 1,
     '{"newActiveOrders": 1, "establishedActiveOrders": 2, "establishedAfterCompletedOrders": 5, "minAccountAgeDays": 0}', 'Initial default (D-021, session 15)'),
    (gen_random_uuid(), 'order.acceptance', 'PLATFORM', '00000000-0000-0000-0000-000000000000', 1,
     '{"timeoutMinutes": 8, "reminderMinutes": 3}', 'Initial default (D-006)'),
    (gen_random_uuid(), 'checkout.quote', 'PLATFORM', '00000000-0000-0000-0000-000000000000', 1,
     '{"validityMinutes": 5}', 'Initial default (D-016)'),
    (gen_random_uuid(), 'merchant.invitation', 'PLATFORM', '00000000-0000-0000-0000-000000000000', 1,
     '{"validityHours": 24}', 'Initial default (D-022, session 15)'),
    (gen_random_uuid(), 'delivery.unreachable', 'PLATFORM', '00000000-0000-0000-0000-000000000000', 1,
     '{"minContactAttempts": 2, "waitMinutes": 10}', 'Initial default (D-009)');
