-- T-GEO-009: typed address fields. Existing rows stay as they are.
ALTER TABLE "addresses"
  ADD COLUMN "country_code" CHAR(2),
  ADD COLUMN "region" TEXT,
  ADD COLUMN "city" TEXT,
  ADD COLUMN "district" TEXT,
  ADD COLUMN "street" TEXT,
  ADD COLUMN "building" TEXT,
  ADD COLUMN "floor" TEXT,
  ADD COLUMN "unit" TEXT,
  ADD COLUMN "postal_code" TEXT,
  ADD COLUMN "landmark" TEXT;
