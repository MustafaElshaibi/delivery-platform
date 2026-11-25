-- Courier market snapshot (D-004): couriers serve deliveries of their city's market only.
-- Added nullable, backfilled from the operating city, then made required.
ALTER TABLE "courier_profiles" ADD COLUMN "market_id" UUID;

UPDATE "courier_profiles" cp
   SET "market_id" = c."market_id"
  FROM "cities" c
 WHERE c."id" = cp."city_id";

ALTER TABLE "courier_profiles" ALTER COLUMN "market_id" SET NOT NULL;

CREATE INDEX "courier_profiles_dispatch_idx" ON "courier_profiles" ("market_id", "status", "availability");
