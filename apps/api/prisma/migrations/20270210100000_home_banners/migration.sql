-- T-CONTENT-001 (D-070): home banners per market. A picture, its alternative text in Arabic and
-- English, an optional link to one store or one store type, a period and a position.
ALTER TYPE "FilePurpose" ADD VALUE 'HOME_BANNER';

CREATE TABLE "banners" (
    "id" UUID NOT NULL,
    "market_id" UUID NOT NULL,
    "image_file_id" UUID NOT NULL,
    "alt_ar" TEXT NOT NULL,
    "alt_en" TEXT NOT NULL,
    "store_id" UUID,
    "store_type_code" TEXT,
    "starts_at" TIMESTAMPTZ(3) NOT NULL,
    "ends_at" TIMESTAMPTZ(3) NOT NULL,
    "position" INTEGER NOT NULL,
    "enabled" BOOLEAN NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "removed_at" TIMESTAMPTZ(3),
    "created_by_id" UUID NOT NULL,
    "updated_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "banners_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "banners_image_file_id_key" ON "banners"("image_file_id");
CREATE INDEX "banners_market_id_position_idx" ON "banners"("market_id", "position");

-- The file is owned by the files module: no foreign key across modules.
ALTER TABLE "banners"
    ADD CONSTRAINT "banners_market_id_fkey" FOREIGN KEY ("market_id")
        REFERENCES "markets"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "banners_store_id_fkey" FOREIGN KEY ("store_id")
        REFERENCES "stores"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "banners_store_type_code_fkey" FOREIGN KEY ("store_type_code")
        REFERENCES "store_types"("code") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- ── Hand-written ────────────────────────────────────────────────────────────
ALTER TABLE "banners"
    ADD CONSTRAINT "banners_alt_check" CHECK (
        length(btrim("alt_ar")) BETWEEN 1 AND 150 AND length(btrim("alt_en")) BETWEEN 1 AND 150),
    ADD CONSTRAINT "banners_link_check" CHECK (num_nonnulls("store_id", "store_type_code") <= 1),
    ADD CONSTRAINT "banners_period_check" CHECK ("ends_at" > "starts_at"),
    ADD CONSTRAINT "banners_position_check" CHECK ("position" BETWEEN 0 AND 100000),
    ADD CONSTRAINT "banners_version_check" CHECK ("version" >= 0);

-- A banner belongs to one market for life, and a removed banner is history: it never changes.
CREATE FUNCTION "banners_guard"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF OLD."removed_at" IS NOT NULL THEN
        RAISE EXCEPTION 'a removed banner cannot change' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."id" IS DISTINCT FROM OLD."id" OR NEW."market_id" IS DISTINCT FROM OLD."market_id" THEN
        RAISE EXCEPTION 'a banner cannot move to another market' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "banners_guard" BEFORE UPDATE ON "banners"
    FOR EACH ROW EXECUTE FUNCTION "banners_guard"();

-- Removing keeps the row.
REVOKE DELETE, TRUNCATE ON "banners" FROM app_runtime;
