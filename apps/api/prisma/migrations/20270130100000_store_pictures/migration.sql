-- T-MERCHANT-008: a branch's logo (square) and cover (wide) pictures.
ALTER TYPE "FilePurpose" ADD VALUE 'STORE_LOGO';
ALTER TYPE "FilePurpose" ADD VALUE 'STORE_COVER';

-- The files are owned by the files module: no foreign key across modules.
ALTER TABLE "stores"
    ADD COLUMN "logo_file_id" UUID,
    ADD COLUMN "cover_file_id" UUID;

-- ── Hand-written ────────────────────────────────────────────────────────────
-- One file has one purpose, so it can never be both.
ALTER TABLE "stores"
    ADD CONSTRAINT "stores_pictures_check" CHECK (
        "logo_file_id" IS NULL OR "cover_file_id" IS NULL OR "logo_file_id" <> "cover_file_id");
