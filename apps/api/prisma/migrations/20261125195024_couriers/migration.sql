-- CreateEnum
CREATE TYPE "CourierStatus" AS ENUM ('APPLIED', 'APPROVED', 'REJECTED', 'SUSPENDED');

-- CreateEnum
CREATE TYPE "CourierAvailability" AS ENUM ('OFFLINE', 'AVAILABLE');

-- CreateEnum
CREATE TYPE "VehicleType" AS ENUM ('MOTORCYCLE', 'CAR', 'BICYCLE', 'ON_FOOT');

-- CreateTable
CREATE TABLE "courier_profiles" (
    "user_id" UUID NOT NULL,
    "city_id" UUID NOT NULL,
    "status" "CourierStatus" NOT NULL DEFAULT 'APPLIED',
    "availability" "CourierAvailability" NOT NULL DEFAULT 'OFFLINE',
    "vehicle_type" "VehicleType" NOT NULL,
    "status_reason" TEXT,
    "decided_by" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "available_since" TIMESTAMPTZ(3),
    "version" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "courier_profiles_pkey" PRIMARY KEY ("user_id")
);

-- CreateTable
CREATE TABLE "courier_locations" (
    "courier_id" UUID NOT NULL,
    "latitude" DOUBLE PRECISION NOT NULL,
    "longitude" DOUBLE PRECISION NOT NULL,
    "recorded_at" TIMESTAMPTZ(3) NOT NULL,
    "received_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "courier_locations_pkey" PRIMARY KEY ("courier_id")
);

-- CreateTable
CREATE TABLE "courier_location_pings" (
    "id" UUID NOT NULL,
    "courier_id" UUID NOT NULL,
    "latitude" DOUBLE PRECISION NOT NULL,
    "longitude" DOUBLE PRECISION NOT NULL,
    "recorded_at" TIMESTAMPTZ(3) NOT NULL,
    "received_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "flag" TEXT,

    CONSTRAINT "courier_location_pings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "courier_profiles_city_id_status_availability_idx" ON "courier_profiles"("city_id", "status", "availability");

-- CreateIndex
CREATE INDEX "courier_location_pings_courier_id_received_at_idx" ON "courier_location_pings"("courier_id", "received_at");

-- AddForeignKey
ALTER TABLE "courier_profiles" ADD CONSTRAINT "courier_profiles_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "courier_profiles" ADD CONSTRAINT "courier_profiles_city_id_fkey" FOREIGN KEY ("city_id") REFERENCES "cities"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "courier_locations" ADD CONSTRAINT "courier_locations_courier_id_fkey" FOREIGN KEY ("courier_id") REFERENCES "courier_profiles"("user_id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ── Hand-written (T-DELIVERY-001/002; D-008, D-020, D-023) ──────────────────

ALTER TABLE "courier_profiles"
    ADD CONSTRAINT "courier_profiles_available_check"
        CHECK ("availability" = 'OFFLINE' OR "status" = 'APPROVED'),
    ADD CONSTRAINT "courier_profiles_reason_check"
        CHECK ("status_reason" IS NULL OR length("status_reason") BETWEEN 3 AND 500);

ALTER TABLE "courier_locations"
    ADD CONSTRAINT "courier_locations_point_check"
        CHECK ("latitude" BETWEEN -90 AND 90 AND "longitude" BETWEEN -180 AND 180);
ALTER TABLE "courier_location_pings"
    ADD CONSTRAINT "courier_location_pings_point_check"
        CHECK ("latitude" BETWEEN -90 AND 90 AND "longitude" BETWEEN -180 AND 180),
    ADD CONSTRAINT "courier_location_pings_flag_check"
        CHECK ("flag" IS NULL OR "flag" IN ('STALE', 'IMPLAUSIBLE_SPEED'));

-- Straight-line candidate search (D-020): GiST on the latest positions, as for stores.
CREATE INDEX "courier_locations_point_gist" ON "courier_locations" USING GIST (
    (extensions.ST_SetSRID(extensions.ST_MakePoint("longitude", "latitude"), 4326)::extensions.geography)
);
