-- CreateEnum
CREATE TYPE "StoreCoverageMode" AS ENUM ('CITY_WIDE', 'SELECTED_AREAS');

-- CreateEnum
CREATE TYPE "StoreCoverageKind" AS ENUM ('INCLUDE', 'EXCLUDE');

-- AlterTable
ALTER TABLE "stores" ADD COLUMN     "coverage_mode" "StoreCoverageMode" NOT NULL DEFAULT 'SELECTED_AREAS',
ADD COLUMN     "max_delivery_meters" INTEGER;

-- CreateTable
CREATE TABLE "store_coverage_areas" (
    "store_id" UUID NOT NULL,
    "service_area_id" UUID NOT NULL,
    "kind" "StoreCoverageKind" NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "store_coverage_areas_pkey" PRIMARY KEY ("store_id","service_area_id")
);

-- CreateIndex
CREATE INDEX "store_coverage_areas_service_area_id_idx" ON "store_coverage_areas"("service_area_id");

-- AddForeignKey
ALTER TABLE "store_coverage_areas" ADD CONSTRAINT "store_coverage_areas_store_id_fkey" FOREIGN KEY ("store_id") REFERENCES "stores"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "store_coverage_areas" ADD CONSTRAINT "store_coverage_areas_service_area_id_fkey" FOREIGN KEY ("service_area_id") REFERENCES "service_areas"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ── Hand-written (T-GEO-008, DC-003) ────────────────────────────────────────
-- Existing branches keep what they served until now: every active area of their city.
-- New branches start with SELECTED_AREAS and no areas (coverage is an explicit choice).
UPDATE "stores" SET "coverage_mode" = 'CITY_WIDE';

ALTER TABLE "stores"
    ADD CONSTRAINT "stores_max_delivery_meters_check"
    CHECK ("max_delivery_meters" IS NULL OR "max_delivery_meters" BETWEEN 100 AND 100000);

-- A branch covers areas of its own city only.
CREATE FUNCTION "store_coverage_area_in_city"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM "stores" s JOIN "service_areas" a ON a."city_id" = s."city_id"
         WHERE s."id" = NEW."store_id" AND a."id" = NEW."service_area_id") THEN
        RAISE EXCEPTION 'the service area is not in the branch''s city'
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "store_coverage_area_in_city"
    BEFORE INSERT OR UPDATE ON "store_coverage_areas"
    FOR EACH ROW EXECUTE FUNCTION "store_coverage_area_in_city"();

-- Moving a branch to another city would leave areas of the old city in its coverage.
CREATE FUNCTION "stores_city_keeps_coverage"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF NEW."city_id" IS DISTINCT FROM OLD."city_id"
       AND EXISTS (SELECT 1 FROM "store_coverage_areas" WHERE "store_id" = NEW."id") THEN
        RAISE EXCEPTION 'clear the branch''s coverage areas before changing its city'
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "stores_city_keeps_coverage"
    BEFORE UPDATE OF "city_id" ON "stores"
    FOR EACH ROW EXECUTE FUNCTION "stores_city_keeps_coverage"();
