-- CreateEnum
CREATE TYPE "FilePurpose" AS ENUM ('BRANDING_ASSET', 'COURIER_DOCUMENT');

-- CreateEnum
CREATE TYPE "FileStatus" AS ENUM ('PENDING', 'READY', 'REJECTED', 'EXPIRED', 'DELETED');

-- CreateTable
CREATE TABLE "stored_files" (
    "id" UUID NOT NULL,
    "purpose" "FilePurpose" NOT NULL,
    "is_public" BOOLEAN NOT NULL,
    "status" "FileStatus" NOT NULL DEFAULT 'PENDING',
    "object_key" TEXT NOT NULL,
    "content_type" TEXT NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "sha256" TEXT,
    "original_name" TEXT,
    "owner_id" UUID NOT NULL,
    "created_by_id" UUID NOT NULL,
    "upload_expires_at" TIMESTAMPTZ(3) NOT NULL,
    "completed_at" TIMESTAMPTZ(3),
    "rejected_reason" TEXT,
    "deleted_at" TIMESTAMPTZ(3),
    "deleted_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "stored_files_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "stored_files_object_key_key" ON "stored_files"("object_key");

-- CreateIndex
CREATE INDEX "stored_files_owner_id_purpose_idx" ON "stored_files"("owner_id", "purpose");

-- CreateIndex
CREATE INDEX "stored_files_status_upload_expires_at_idx" ON "stored_files"("status", "upload_expires_at");

-- ── Hand-written (T-STORAGE-001, ADR-0022) ──────────────────────────────────
ALTER TABLE "stored_files"
    -- Sizes the purposes allow (largest 10 MiB) with room for future purposes, never zero.
    ADD CONSTRAINT "stored_files_size_check" CHECK ("size_bytes" BETWEEN 1 AND 52428800),
    ADD CONSTRAINT "stored_files_type_check" CHECK ("content_type" ~ '^[a-z]+/[a-z0-9.+-]+$'),
    ADD CONSTRAINT "stored_files_key_check" CHECK (
        "object_key" ~ '^[a-z0-9-]+/[0-9a-f-]{36}\.[a-z0-9]{2,5}$'),
    ADD CONSTRAINT "stored_files_name_check" CHECK (
        "original_name" IS NULL OR length("original_name") BETWEEN 1 AND 120),
    -- Each status carries exactly the facts it needs.
    ADD CONSTRAINT "stored_files_state_check" CHECK (
        ("status" = 'PENDING' AND "completed_at" IS NULL AND "sha256" IS NULL
            AND "deleted_at" IS NULL AND "rejected_reason" IS NULL)
        OR ("status" = 'READY' AND "completed_at" IS NOT NULL AND "sha256" ~ '^[0-9a-f]{64}$'
            AND "deleted_at" IS NULL)
        OR ("status" = 'REJECTED' AND "rejected_reason" IS NOT NULL AND "sha256" IS NULL)
        OR ("status" = 'EXPIRED' AND "completed_at" IS NULL AND "sha256" IS NULL)
        OR ("status" = 'DELETED' AND "completed_at" IS NOT NULL AND "deleted_at" IS NOT NULL
            AND "deleted_by_id" IS NOT NULL));

-- What a file is and who owns it never changes; a final state is final.
CREATE FUNCTION "stored_files_guard"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF OLD."status" IN ('REJECTED', 'EXPIRED', 'DELETED') THEN
        RAISE EXCEPTION 'a % file is final', OLD."status" USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."id" IS DISTINCT FROM OLD."id"
        OR NEW."purpose" IS DISTINCT FROM OLD."purpose"
        OR NEW."is_public" IS DISTINCT FROM OLD."is_public"
        OR NEW."object_key" IS DISTINCT FROM OLD."object_key"
        OR NEW."content_type" IS DISTINCT FROM OLD."content_type"
        OR NEW."size_bytes" IS DISTINCT FROM OLD."size_bytes"
        OR NEW."owner_id" IS DISTINCT FROM OLD."owner_id"
        OR NEW."created_by_id" IS DISTINCT FROM OLD."created_by_id"
        OR NEW."created_at" IS DISTINCT FROM OLD."created_at"
        OR (OLD."status" = 'READY' AND NEW."status" NOT IN ('READY', 'DELETED'))
        OR (OLD."sha256" IS NOT NULL AND NEW."sha256" IS DISTINCT FROM OLD."sha256") THEN
        RAISE EXCEPTION 'stored file facts cannot change' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "stored_files_guard" BEFORE UPDATE ON "stored_files"
    FOR EACH ROW EXECUTE FUNCTION "stored_files_guard"();

-- File records are kept (deletion is a status); the runtime role cannot remove them.
REVOKE DELETE, TRUNCATE ON "stored_files" FROM app_runtime;
