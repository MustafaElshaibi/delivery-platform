-- Geography (T-GEO-001). PostGIS is installed into a dedicated `extensions` schema so Prisma,
-- which manages only `public`, never sees spatial_ref_sys or PostGIS functions as drift.
-- IF NOT EXISTS: a Prisma dev reset drops only `public`, so the schema/extension may survive it.
CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS postgis SCHEMA extensions;
GRANT USAGE ON SCHEMA extensions TO app_runtime;

-- CreateEnum
CREATE TYPE "GeoStatus" AS ENUM ('ACTIVE', 'INACTIVE');

-- CreateTable
CREATE TABLE "cities" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name_ar" TEXT NOT NULL,
    "name_en" TEXT NOT NULL,
    "timezone" TEXT NOT NULL,
    "status" "GeoStatus" NOT NULL DEFAULT 'INACTIVE',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "cities_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "service_areas" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "city_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "boundary" extensions.geography(MultiPolygon,4326) NOT NULL,
    "status" "GeoStatus" NOT NULL DEFAULT 'INACTIVE',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "service_areas_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "cities_code_key" ON "cities"("code");

-- CreateIndex
CREATE INDEX "service_areas_city_id_idx" ON "service_areas"("city_id");

-- CreateIndex
CREATE UNIQUE INDEX "service_areas_city_id_name_key" ON "service_areas"("city_id", "name");

-- AddForeignKey
ALTER TABLE "service_areas" ADD CONSTRAINT "service_areas_city_id_fkey" FOREIGN KEY ("city_id") REFERENCES "cities"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ─── Hand-written SQL: geography invariants ────────────────────────────────

ALTER TABLE "cities"
    ADD CONSTRAINT "cities_code_check" CHECK ("code" ~ '^[a-z][a-z0-9-]{1,49}$'),
    ADD CONSTRAINT "cities_names_check"
        CHECK (length(btrim("name_ar")) BETWEEN 1 AND 100 AND length(btrim("name_en")) BETWEEN 1 AND 100);

-- Timezone must be a real IANA zone (a CHECK cannot query pg_timezone_names).
CREATE FUNCTION "cities_valid_timezone"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = NEW.timezone) THEN
        RAISE EXCEPTION 'unknown time zone %', NEW.timezone USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "cities_valid_timezone"
    BEFORE INSERT OR UPDATE OF "timezone" ON "cities"
    FOR EACH ROW EXECUTE FUNCTION "cities_valid_timezone"();

ALTER TABLE "service_areas"
    ADD CONSTRAINT "service_areas_name_check" CHECK (length(btrim("name")) BETWEEN 1 AND 100),
    -- Backstop for the application's ST_IsValidReason check (self-intersections, bad rings).
    ADD CONSTRAINT "service_areas_boundary_valid_check"
        CHECK (extensions.ST_IsValid("boundary"::extensions.geometry)
               AND NOT extensions.ST_IsEmpty("boundary"::extensions.geometry));

-- Point-in-area lookups.
CREATE INDEX "service_areas_boundary_gist" ON "service_areas" USING GIST ("boundary");
