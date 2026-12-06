-- CreateEnum
CREATE TYPE "RetentionHoldScope" AS ENUM ('PLATFORM', 'COUNTRY', 'MARKET', 'USER');

-- CreateEnum
CREATE TYPE "RetentionRunMode" AS ENUM ('DRY_RUN', 'PURGE');

-- CreateEnum
CREATE TYPE "RetentionRunTrigger" AS ENUM ('SCHEDULED', 'MANUAL');

-- CreateEnum
CREATE TYPE "RetentionRunStatus" AS ENUM ('RUNNING', 'COMPLETED', 'BLOCKED', 'FAILED');

-- CreateTable
CREATE TABLE "retention_holds" (
    "id" UUID NOT NULL,
    "category" TEXT,
    "scope" "RetentionHoldScope" NOT NULL,
    "country_code" CHAR(2),
    "market_id" UUID,
    "user_id" UUID,
    "reason" TEXT NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "released_by" UUID,
    "released_at" TIMESTAMPTZ(3),
    "release_reason" TEXT,

    CONSTRAINT "retention_holds_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "retention_runs" (
    "id" UUID NOT NULL,
    "category" TEXT NOT NULL,
    "mode" "RetentionRunMode" NOT NULL,
    "trigger" "RetentionRunTrigger" NOT NULL,
    "status" "RetentionRunStatus" NOT NULL DEFAULT 'RUNNING',
    "requested_by" UUID,
    "started_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMPTZ(3),
    "eligible_count" INTEGER NOT NULL DEFAULT 0,
    "held_count" INTEGER NOT NULL DEFAULT 0,
    "deleted_count" INTEGER NOT NULL DEFAULT 0,
    "details" JSONB NOT NULL DEFAULT '[]',
    "error" TEXT,

    CONSTRAINT "retention_runs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "retention_runs_category_started_at_idx" ON "retention_runs"("category", "started_at" DESC);

-- CreateIndex
CREATE INDEX "courier_location_pings_received_at_idx" ON "courier_location_pings"("received_at");

-- AddForeignKey
ALTER TABLE "retention_holds" ADD CONSTRAINT "retention_holds_country_code_fkey" FOREIGN KEY ("country_code") REFERENCES "countries"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "retention_holds" ADD CONSTRAINT "retention_holds_market_id_fkey" FOREIGN KEY ("market_id") REFERENCES "markets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "retention_holds" ADD CONSTRAINT "retention_holds_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ─── Hand-written SQL (T-OPS-006, ADR-0029) ─────────────────────────────────

-- A hold names exactly the subject of its scope; released fields are all set or all empty.
ALTER TABLE "retention_holds"
    ADD CONSTRAINT "retention_holds_subject_check" CHECK (
        ("scope" = 'PLATFORM' AND num_nonnulls("country_code", "market_id", "user_id") = 0)
        OR ("scope" = 'COUNTRY' AND "country_code" IS NOT NULL AND num_nonnulls("market_id", "user_id") = 0)
        OR ("scope" = 'MARKET' AND "market_id" IS NOT NULL AND num_nonnulls("country_code", "user_id") = 0)
        OR ("scope" = 'USER' AND "user_id" IS NOT NULL AND num_nonnulls("country_code", "market_id") = 0)
    ),
    ADD CONSTRAINT "retention_holds_reason_check" CHECK (length(btrim("reason")) BETWEEN 3 AND 500),
    ADD CONSTRAINT "retention_holds_release_check" CHECK (
        num_nonnulls("released_at", "released_by", "release_reason") IN (0, 3)
    );

ALTER TABLE "retention_runs"
    ADD CONSTRAINT "retention_runs_counts_check"
        CHECK ("eligible_count" >= 0 AND "held_count" >= 0 AND "deleted_count" >= 0),
    ADD CONSTRAINT "retention_runs_dry_run_check"
        CHECK ("mode" = 'PURGE' OR "deleted_count" = 0);

-- The only change to a hold is releasing it, once. Rows are never deleted.
CREATE FUNCTION "retention_holds_guard"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF OLD."released_at" IS NULL AND NEW."released_at" IS NOT NULL
           AND (to_jsonb(NEW) - 'released_at' - 'released_by' - 'release_reason')
             = (to_jsonb(OLD) - 'released_at' - 'released_by' - 'release_reason') THEN
            RETURN NEW;
        END IF;
    END IF;
    RAISE EXCEPTION 'retention_holds only allows releasing a hold (% not allowed)', TG_OP
        USING ERRCODE = 'insufficient_privilege';
END;
$$;

CREATE TRIGGER "retention_holds_release_only"
    BEFORE UPDATE OR DELETE ON "retention_holds"
    FOR EACH ROW EXECUTE FUNCTION "retention_holds_guard"();

CREATE TRIGGER "retention_holds_no_truncate"
    BEFORE TRUNCATE ON "retention_holds"
    FOR EACH STATEMENT EXECUTE FUNCTION "retention_holds_guard"();

REVOKE DELETE, TRUNCATE ON "retention_holds" FROM app_runtime;

-- The contract other modules use inside their purge statements: is this row's subject held?
CREATE FUNCTION "retention_hold_active"(p_category text, p_country text, p_market uuid, p_user uuid)
    RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT EXISTS (
        SELECT 1 FROM retention_holds h
         WHERE h.released_at IS NULL
           AND (h.category IS NULL OR h.category = p_category)
           AND (h.scope = 'PLATFORM'
                OR (h.scope = 'COUNTRY' AND h.country_code = p_country)
                OR (h.scope = 'MARKET' AND h.market_id = p_market)
                OR (h.scope = 'USER' AND h.user_id = p_user)))
$$;
