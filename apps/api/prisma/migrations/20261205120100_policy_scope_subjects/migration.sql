-- T-CONFIG-005 (ADR-0028): one real foreign key per new scope, still exactly the one of the scope.
ALTER TABLE "policy_revisions"
    ADD COLUMN "country_code" CHAR(2),
    ADD COLUMN "region_id" UUID,
    ADD COLUMN "service_area_id" UUID,
    ADD COLUMN "merchant_id" UUID;

ALTER TABLE "policy_revisions" ADD CONSTRAINT "policy_revisions_country_code_fkey" FOREIGN KEY ("country_code") REFERENCES "countries"("code") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "policy_revisions" ADD CONSTRAINT "policy_revisions_region_id_fkey" FOREIGN KEY ("region_id") REFERENCES "regions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "policy_revisions" ADD CONSTRAINT "policy_revisions_service_area_id_fkey" FOREIGN KEY ("service_area_id") REFERENCES "service_areas"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "policy_revisions" ADD CONSTRAINT "policy_revisions_merchant_id_fkey" FOREIGN KEY ("merchant_id") REFERENCES "merchants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- A country has no UUID: its subject_id is derived from the two letters of its code.
ALTER TABLE "policy_revisions" DROP CONSTRAINT "policy_revisions_subject_check";
ALTER TABLE "policy_revisions"
    ADD CONSTRAINT "policy_revisions_subject_check" CHECK (
        CASE "scope"
            WHEN 'PLATFORM' THEN "subject_id" = '00000000-0000-0000-0000-000000000000'
                AND num_nonnulls("country_code", "market_id", "region_id", "city_id", "service_area_id", "merchant_id", "store_id", "courier_id") = 0
            WHEN 'COUNTRY' THEN "country_code" IS NOT NULL
                AND "subject_id" = ('00000000-0000-0000-0000-00000000'
                    || lpad(to_hex(ascii(substr("country_code", 1, 1))), 2, '0')
                    || lpad(to_hex(ascii(substr("country_code", 2, 1))), 2, '0'))::uuid
                AND num_nonnulls("market_id", "region_id", "city_id", "service_area_id", "merchant_id", "store_id", "courier_id") = 0
            WHEN 'MARKET' THEN "subject_id" IS NOT DISTINCT FROM "market_id"
                AND num_nonnulls("country_code", "region_id", "city_id", "service_area_id", "merchant_id", "store_id", "courier_id") = 0
            WHEN 'REGION' THEN "subject_id" IS NOT DISTINCT FROM "region_id"
                AND num_nonnulls("country_code", "market_id", "city_id", "service_area_id", "merchant_id", "store_id", "courier_id") = 0
            WHEN 'CITY' THEN "subject_id" IS NOT DISTINCT FROM "city_id"
                AND num_nonnulls("country_code", "market_id", "region_id", "service_area_id", "merchant_id", "store_id", "courier_id") = 0
            WHEN 'SERVICE_AREA' THEN "subject_id" IS NOT DISTINCT FROM "service_area_id"
                AND num_nonnulls("country_code", "market_id", "region_id", "city_id", "merchant_id", "store_id", "courier_id") = 0
            WHEN 'MERCHANT' THEN "subject_id" IS NOT DISTINCT FROM "merchant_id"
                AND num_nonnulls("country_code", "market_id", "region_id", "city_id", "service_area_id", "store_id", "courier_id") = 0
            WHEN 'STORE' THEN "subject_id" IS NOT DISTINCT FROM "store_id"
                AND num_nonnulls("country_code", "market_id", "region_id", "city_id", "service_area_id", "merchant_id", "courier_id") = 0
            WHEN 'COURIER' THEN "subject_id" IS NOT DISTINCT FROM "courier_id"
                AND num_nonnulls("country_code", "market_id", "region_id", "city_id", "service_area_id", "merchant_id", "store_id") = 0
            ELSE FALSE
        END);
