-- AlterTable
ALTER TABLE "cities" ADD COLUMN     "region_id" UUID;

-- AlterTable
ALTER TABLE "markets" ADD COLUMN     "country_code" CHAR(2);

-- CreateTable
CREATE TABLE "countries" (
    "code" CHAR(2) NOT NULL,
    "name_en" TEXT NOT NULL,
    "name_ar" TEXT NOT NULL,
    "dial_code" TEXT NOT NULL,
    "default_language" CHAR(2) NOT NULL,
    "status" "GeoStatus" NOT NULL DEFAULT 'INACTIVE',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "countries_pkey" PRIMARY KEY ("code")
);

-- CreateTable
CREATE TABLE "regions" (
    "id" UUID NOT NULL,
    "country_code" CHAR(2) NOT NULL,
    "code" TEXT NOT NULL,
    "name_en" TEXT NOT NULL,
    "name_ar" TEXT NOT NULL,
    "status" "GeoStatus" NOT NULL DEFAULT 'INACTIVE',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "regions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "regions_country_code_code_key" ON "regions"("country_code", "code");

-- CreateIndex
CREATE INDEX "cities_region_id_idx" ON "cities"("region_id");

-- AddForeignKey
ALTER TABLE "regions" ADD CONSTRAINT "regions_country_code_fkey" FOREIGN KEY ("country_code") REFERENCES "countries"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cities" ADD CONSTRAINT "cities_region_id_fkey" FOREIGN KEY ("region_id") REFERENCES "regions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "markets" ADD CONSTRAINT "markets_country_code_fkey" FOREIGN KEY ("country_code") REFERENCES "countries"("code") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ── Hand-written (D-004 hierarchy: country → region → city → service area) ─────────

ALTER TABLE "countries"
    ADD CONSTRAINT "countries_code_check" CHECK ("code" ~ '^[A-Z]{2}$'),
    ADD CONSTRAINT "countries_names_check"
        CHECK (length(btrim("name_en")) BETWEEN 1 AND 100 AND length(btrim("name_ar")) BETWEEN 1 AND 100),
    ADD CONSTRAINT "countries_dial_code_check" CHECK ("dial_code" ~ '^[1-9][0-9]{0,3}$'),
    ADD CONSTRAINT "countries_language_check" CHECK ("default_language" ~ '^[a-z]{2}$');

ALTER TABLE "regions"
    ADD CONSTRAINT "regions_code_check" CHECK ("code" ~ '^[a-z][a-z0-9-]{1,49}$'),
    ADD CONSTRAINT "regions_names_check"
        CHECK (length(btrim("name_en")) BETWEEN 1 AND 100 AND length(btrim("name_ar")) BETWEEN 1 AND 100);

-- Required for every NEW or UPDATED row; rows created before the hierarchy stay valid until edited
-- (an edit must set them, once).
ALTER TABLE "markets" ADD CONSTRAINT "markets_country_required" CHECK ("country_code" IS NOT NULL) NOT VALID;
ALTER TABLE "cities" ADD CONSTRAINT "cities_region_required" CHECK ("region_id" IS NOT NULL) NOT VALID;

-- A city's region is in its market's country.
CREATE FUNCTION "cities_region_in_market_country"() RETURNS trigger
    LANGUAGE plpgsql AS $$
DECLARE
    region_country char(2);
    market_country char(2);
BEGIN
    IF NEW."region_id" IS NULL OR NEW."market_id" IS NULL THEN
        RETURN NEW;
    END IF;
    SELECT "country_code" INTO region_country FROM "regions" WHERE "id" = NEW."region_id";
    SELECT "country_code" INTO market_country FROM "markets" WHERE "id" = NEW."market_id";
    IF market_country IS NULL OR region_country <> market_country THEN
        RAISE EXCEPTION 'city region (%) is not in the market country (%)', region_country, market_country
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "cities_region_in_market_country" BEFORE INSERT OR UPDATE OF "region_id", "market_id" ON "cities"
    FOR EACH ROW EXECUTE FUNCTION "cities_region_in_market_country"();

-- A region never moves to another country.
CREATE FUNCTION "regions_country_fixed"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF NEW."country_code" <> OLD."country_code" THEN
        RAISE EXCEPTION 'a region cannot move to another country' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "regions_country_fixed" BEFORE UPDATE OF "country_code" ON "regions"
    FOR EACH ROW EXECUTE FUNCTION "regions_country_fixed"();

-- A market's country is set once, then fixed.
CREATE FUNCTION "markets_country_fixed"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF OLD."country_code" IS NOT NULL AND NEW."country_code" IS DISTINCT FROM OLD."country_code" THEN
        RAISE EXCEPTION 'a market cannot change its country' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "markets_country_fixed" BEFORE UPDATE OF "country_code" ON "markets"
    FOR EACH ROW EXECUTE FUNCTION "markets_country_fixed"();

-- Reference data (ISO 3166-1 and ITU dialling codes), all INACTIVE: nothing becomes active without
-- valid configuration (D-004). Yemen is the intended launch country.
INSERT INTO "countries" ("code", "name_en", "name_ar", "dial_code", "default_language", "updated_at") VALUES
    ('YE', 'Yemen', 'اليمن', '967', 'ar', now()),
    ('SA', 'Saudi Arabia', 'المملكة العربية السعودية', '966', 'ar', now()),
    ('AE', 'United Arab Emirates', 'الإمارات العربية المتحدة', '971', 'ar', now()),
    ('OM', 'Oman', 'عُمان', '968', 'ar', now()),
    ('QA', 'Qatar', 'قطر', '974', 'ar', now()),
    ('KW', 'Kuwait', 'الكويت', '965', 'ar', now()),
    ('BH', 'Bahrain', 'البحرين', '973', 'ar', now());

-- ISO 4217 currencies of those countries (minor-unit digits per ISO 4217: BHD, KWD, OMR use 3).
INSERT INTO "currencies" ("code", "exponent", "name") VALUES
    ('AED', 2, 'UAE dirham'),
    ('OMR', 3, 'Omani rial'),
    ('QAR', 2, 'Qatari riyal'),
    ('KWD', 3, 'Kuwaiti dinar'),
    ('BHD', 3, 'Bahraini dinar')
ON CONFLICT ("code") DO NOTHING;
