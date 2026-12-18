-- T-SETTLEMENT-004 R6 (ADR-0038, settlement-lifecycle §5, §6.5–§6.7): payout destinations, manual
-- payouts with reservations, allocations, collections and payout cases. Extends the R4 statement
-- and claim guards by replacing their functions; no applied migration is edited.

-- CreateTable
CREATE TABLE "payout_destinations" (
    "id" UUID NOT NULL,
    "party_type" TEXT NOT NULL,
    "party_id" UUID NOT NULL,
    "market_id" UUID NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "method" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING_VERIFICATION',
    "encrypted_details" TEXT NOT NULL,
    "masked_details" TEXT NOT NULL,
    "proposed_by" UUID NOT NULL,
    "verified_by" UUID,
    "verified_at" TIMESTAMPTZ(3),
    "closed_by" UUID,
    "closed_at" TIMESTAMPTZ(3),
    "close_reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payout_destinations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "settlement_payouts" (
    "id" UUID NOT NULL,
    "party_type" TEXT NOT NULL,
    "party_id" UUID NOT NULL,
    "market_id" UUID NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "stream" TEXT NOT NULL,
    "amount_minor" BIGINT NOT NULL,
    "method" TEXT NOT NULL,
    "destination_id" UUID NOT NULL,
    "destination_version" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PREPARED',
    "approval_hash" TEXT NOT NULL,
    "prepared_by" UUID NOT NULL,
    "approved_by" UUID,
    "approved_at" TIMESTAMPTZ(3),
    "executed_by" UUID,
    "confirmed_by" UUID,
    "closed_by" UUID,
    "close_reason" TEXT,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "processing_at" TIMESTAMPTZ(3),
    "outcome_at" TIMESTAMPTZ(3),
    "unknown_since" TIMESTAMPTZ(3),
    "idempotency_key" TEXT NOT NULL,
    "provider_config_id" UUID,
    "provider_ref" TEXT,
    "external_reference" TEXT,
    "evidence_reference" TEXT,
    "evidence_file_id" UUID,
    "failure_code" TEXT,
    "fee_minor" BIGINT NOT NULL DEFAULT 0,
    "fee_bearer" TEXT NOT NULL DEFAULT 'PLATFORM',
    "ledger_transaction_id" UUID,
    "retry_of_payout_id" UUID,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_txid" BIGINT NOT NULL DEFAULT txid_current(),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "settlement_payouts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "settlement_payout_allocations" (
    "payout_id" UUID NOT NULL,
    "statement_id" UUID NOT NULL,
    "amount_minor" BIGINT NOT NULL,

    CONSTRAINT "settlement_payout_allocations_pkey" PRIMARY KEY ("payout_id","statement_id")
);

-- CreateTable
CREATE TABLE "settlement_collections" (
    "id" UUID NOT NULL,
    "statement_id" UUID NOT NULL,
    "amount_minor" BIGINT NOT NULL,
    "channel" TEXT NOT NULL,
    "external_reference" TEXT NOT NULL,
    "evidence_file_id" UUID,
    "status" TEXT NOT NULL DEFAULT 'RECORDED',
    "recorded_by" UUID NOT NULL,
    "confirmed_by" UUID,
    "rejected_by" UUID,
    "reject_reason" TEXT,
    "decided_at" TIMESTAMPTZ(3),
    "ledger_transaction_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "settlement_collections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "settlement_payout_cases" (
    "id" UUID NOT NULL,
    "payout_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "checks" INTEGER NOT NULL DEFAULT 0,
    "next_check_at" TIMESTAMPTZ(3),
    "lease_until" TIMESTAMPTZ(3),
    "proposed_by" UUID,
    "approved_by" UUID,
    "resolution" TEXT,
    "evidence_file_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolved_at" TIMESTAMPTZ(3),

    CONSTRAINT "settlement_payout_cases_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "payout_destinations_party_method_version_key" ON "payout_destinations"("party_type", "party_id", "market_id", "method", "version");
CREATE UNIQUE INDEX "settlement_payouts_idempotency_key_key" ON "settlement_payouts"("idempotency_key");
CREATE UNIQUE INDEX "settlement_payouts_ledger_transaction_id_key" ON "settlement_payouts"("ledger_transaction_id");
CREATE UNIQUE INDEX "settlement_payouts_retry_of_payout_id_key" ON "settlement_payouts"("retry_of_payout_id");
CREATE INDEX "settlement_payouts_party_id_stream_market_id_idx" ON "settlement_payouts"("party_id", "stream", "market_id");
CREATE INDEX "settlement_payouts_market_id_status_idx" ON "settlement_payouts"("market_id", "status");
CREATE INDEX "settlement_payouts_status_expires_at_idx" ON "settlement_payouts"("status", "expires_at");
CREATE INDEX "settlement_payout_allocations_statement_id_idx" ON "settlement_payout_allocations"("statement_id");
CREATE UNIQUE INDEX "settlement_collections_ledger_transaction_id_key" ON "settlement_collections"("ledger_transaction_id");
CREATE INDEX "settlement_collections_statement_id_idx" ON "settlement_collections"("statement_id");
CREATE INDEX "settlement_payout_cases_payout_id_idx" ON "settlement_payout_cases"("payout_id");

-- AddForeignKey
ALTER TABLE "payout_destinations" ADD CONSTRAINT "payout_destinations_market_id_fkey" FOREIGN KEY ("market_id") REFERENCES "markets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "settlement_payouts" ADD CONSTRAINT "settlement_payouts_market_id_fkey" FOREIGN KEY ("market_id") REFERENCES "markets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "settlement_payouts" ADD CONSTRAINT "settlement_payouts_destination_id_fkey" FOREIGN KEY ("destination_id") REFERENCES "payout_destinations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "settlement_payouts" ADD CONSTRAINT "settlement_payouts_retry_of_payout_id_fkey" FOREIGN KEY ("retry_of_payout_id") REFERENCES "settlement_payouts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "settlement_payout_allocations" ADD CONSTRAINT "settlement_payout_allocations_payout_id_fkey" FOREIGN KEY ("payout_id") REFERENCES "settlement_payouts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "settlement_payout_allocations" ADD CONSTRAINT "settlement_payout_allocations_statement_id_fkey" FOREIGN KEY ("statement_id") REFERENCES "settlement_statements"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "settlement_collections" ADD CONSTRAINT "settlement_collections_statement_id_fkey" FOREIGN KEY ("statement_id") REFERENCES "settlement_statements"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "settlement_payout_cases" ADD CONSTRAINT "settlement_payout_cases_payout_id_fkey" FOREIGN KEY ("payout_id") REFERENCES "settlement_payouts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ── Values ──────────────────────────────────────────────────────────────────────────────────────
ALTER TABLE "payout_destinations"
    ADD CONSTRAINT "payout_destinations_values_check" CHECK (
        "party_type" IN ('MERCHANT', 'COURIER')
        AND "currency" ~ '^[A-Z]{3}$'
        AND "method" IN ('BANK_TRANSFER', 'CASH', 'PROVIDER')
        AND "status" IN ('PENDING_VERIFICATION', 'VERIFIED', 'REJECTED', 'RETIRED')
        AND "version" >= 1
        AND "encrypted_details" LIKE 'v1.%'),
    ADD CONSTRAINT "payout_destinations_four_eyes_check" CHECK (
        "verified_by" IS NULL OR "verified_by" <> "proposed_by"),
    ADD CONSTRAINT "payout_destinations_state_check" CHECK (
        ("verified_by" IS NULL) = ("verified_at" IS NULL)
        AND ("status" <> 'VERIFIED' OR "verified_by" IS NOT NULL)
        AND ("status" <> 'PENDING_VERIFICATION' OR "verified_by" IS NULL)
        AND (("status" IN ('REJECTED', 'RETIRED')) = ("closed_by" IS NOT NULL))
        AND (("closed_by" IS NULL) = ("closed_at" IS NULL)));

CREATE UNIQUE INDEX "payout_destinations_one_verified"
    ON "payout_destinations" ("party_type", "party_id", "market_id", "method")
    WHERE "status" = 'VERIFIED';

ALTER TABLE "settlement_payouts"
    ADD CONSTRAINT "settlement_payouts_values_check" CHECK (
        "party_type" IN ('MERCHANT', 'COURIER')
        AND "stream" IN ('MERCHANT', 'COURIER_EARNINGS')
        AND ("stream" = 'MERCHANT') = ("party_type" = 'MERCHANT')
        AND "currency" ~ '^[A-Z]{3}$'
        AND "method" IN ('BANK_TRANSFER', 'CASH', 'PROVIDER')
        AND "status" IN ('PREPARED', 'APPROVED', 'PROCESSING', 'UNKNOWN', 'SUCCEEDED', 'FAILED',
            'REJECTED', 'EXPIRED', 'CANCELLED', 'RETURNED')
        AND "amount_minor" > 0 AND "amount_minor" <= 1000000000000000
        AND "approval_hash" ~ '^[0-9a-f]{64}$'
        AND "destination_version" >= 1
        AND "fee_minor" >= 0
        -- D-041: only the platform bears a payout fee until the decision changes.
        AND "fee_bearer" = 'PLATFORM'
        AND "idempotency_key" = 'payout:' || "id"::text
        AND "version" >= 1),
    -- Four eyes by user id (D-017b, D-039); no role bypasses a CHECK.
    ADD CONSTRAINT "settlement_payouts_four_eyes_check" CHECK (
        ("approved_by" IS NULL OR "approved_by" <> "prepared_by")
        AND ("confirmed_by" IS NULL
             OR ("executed_by" IS NOT NULL AND "confirmed_by" <> "executed_by"))),
    ADD CONSTRAINT "settlement_payouts_state_check" CHECK (
        ("status" NOT IN ('APPROVED', 'PROCESSING', 'UNKNOWN', 'SUCCEEDED', 'FAILED', 'RETURNED')
            OR ("approved_by" IS NOT NULL AND "approved_at" IS NOT NULL))
        AND ("status" NOT IN ('PROCESSING', 'UNKNOWN', 'SUCCEEDED', 'FAILED', 'RETURNED')
            OR ("executed_by" IS NOT NULL AND "processing_at" IS NOT NULL))
        AND ("status" <> 'UNKNOWN' OR "unknown_since" IS NOT NULL)
        AND (("ledger_transaction_id" IS NOT NULL) = ("status" IN ('SUCCEEDED', 'RETURNED')))),
    -- A manual outcome is decided by a second person with evidence (D-039).
    ADD CONSTRAINT "settlement_payouts_evidence_check" CHECK (
        "method" = 'PROVIDER' OR "status" NOT IN ('SUCCEEDED', 'FAILED', 'RETURNED')
        OR ("confirmed_by" IS NOT NULL
            AND (length(btrim(coalesce("evidence_reference", ''))) >= 3
                 OR "evidence_file_id" IS NOT NULL)));

CREATE UNIQUE INDEX "settlement_payouts_provider_ref_key"
    ON "settlement_payouts" ("provider_config_id", "provider_ref")
    WHERE "provider_ref" IS NOT NULL;

ALTER TABLE "settlement_payout_allocations"
    ADD CONSTRAINT "settlement_payout_allocations_amount_check" CHECK ("amount_minor" > 0);

ALTER TABLE "settlement_collections"
    ADD CONSTRAINT "settlement_collections_values_check" CHECK (
        "amount_minor" > 0 AND "amount_minor" <= 1000000000000000
        AND "channel" IN ('BANK_TRANSFER', 'CASH')
        AND length(btrim("external_reference")) BETWEEN 3 AND 200
        AND "status" IN ('RECORDED', 'CONFIRMED', 'REJECTED')),
    ADD CONSTRAINT "settlement_collections_four_eyes_check" CHECK (
        "confirmed_by" IS NULL OR "confirmed_by" <> "recorded_by"),
    ADD CONSTRAINT "settlement_collections_state_check" CHECK (
        (("status" = 'CONFIRMED') = ("confirmed_by" IS NOT NULL))
        AND (("status" = 'CONFIRMED') = ("ledger_transaction_id" IS NOT NULL))
        AND (("status" = 'REJECTED') = ("rejected_by" IS NOT NULL))
        AND (("status" = 'REJECTED') = ("reject_reason" IS NOT NULL))
        AND (("status" = 'RECORDED') = ("decided_at" IS NULL)));

ALTER TABLE "settlement_payout_cases"
    ADD CONSTRAINT "settlement_payout_cases_values_check" CHECK (
        "kind" IN ('UNKNOWN_OUTCOME', 'PROCESSING_STALE', 'AMOUNT_MISMATCH', 'NOT_FOUND_PROPOSED',
            'RETURN_REPORTED')
        AND "status" IN ('OPEN', 'RESOLVED')
        AND "checks" >= 0),
    ADD CONSTRAINT "settlement_payout_cases_four_eyes_check" CHECK (
        "approved_by" IS NULL OR ("proposed_by" IS NOT NULL AND "approved_by" <> "proposed_by"));

CREATE UNIQUE INDEX "settlement_payout_cases_one_open"
    ON "settlement_payout_cases" ("payout_id", "kind") WHERE "status" = 'OPEN';

-- ── Guards. Triggers fire for every role, the table owner included. ─────────────────────────────
CREATE TRIGGER "payout_destinations_no_truncate" BEFORE TRUNCATE ON "payout_destinations"
    FOR EACH STATEMENT EXECUTE FUNCTION "settlement_no_truncate"();
CREATE TRIGGER "settlement_payouts_no_truncate" BEFORE TRUNCATE ON "settlement_payouts"
    FOR EACH STATEMENT EXECUTE FUNCTION "settlement_no_truncate"();
CREATE TRIGGER "settlement_payout_allocations_no_truncate" BEFORE TRUNCATE ON "settlement_payout_allocations"
    FOR EACH STATEMENT EXECUTE FUNCTION "settlement_no_truncate"();
CREATE TRIGGER "settlement_collections_no_truncate" BEFORE TRUNCATE ON "settlement_collections"
    FOR EACH STATEMENT EXECUTE FUNCTION "settlement_no_truncate"();
CREATE TRIGGER "settlement_payout_cases_no_truncate" BEFORE TRUNCATE ON "settlement_payout_cases"
    FOR EACH STATEMENT EXECUTE FUNCTION "settlement_no_truncate"();

CREATE FUNCTION "settlement_no_delete"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION '% records are never deleted', TG_TABLE_NAME
        USING ERRCODE = 'insufficient_privilege';
END;
$$;
CREATE TRIGGER "settlement_payout_cases_no_delete" BEFORE DELETE ON "settlement_payout_cases"
    FOR EACH ROW EXECUTE FUNCTION "settlement_no_delete"();

CREATE FUNCTION "payout_destinations_guard"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'payout destinations are never deleted' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF TG_OP = 'INSERT' THEN
        IF NEW."status" <> 'PENDING_VERIFICATION' THEN
            RAISE EXCEPTION 'a payout destination starts unverified' USING ERRCODE = 'check_violation';
        END IF;
        IF NOT EXISTS (SELECT 1 FROM "markets" m
                        WHERE m."id" = NEW."market_id" AND m."currency_code" = NEW."currency") THEN
            RAISE EXCEPTION 'destination currency must be its market''s currency'
                USING ERRCODE = 'check_violation';
        END IF;
        RETURN NEW;
    END IF;
    IF (to_jsonb(NEW) - ARRAY['status', 'verified_by', 'verified_at', 'closed_by', 'closed_at', 'close_reason'])
       IS DISTINCT FROM
       (to_jsonb(OLD) - ARRAY['status', 'verified_by', 'verified_at', 'closed_by', 'closed_at', 'close_reason']) THEN
        RAISE EXCEPTION 'payout destination details are immutable; propose a new version'
            USING ERRCODE = 'check_violation';
    END IF;
    IF NOT ((OLD."status" = 'PENDING_VERIFICATION' AND NEW."status" IN ('VERIFIED', 'REJECTED', 'RETIRED'))
         OR (OLD."status" = 'VERIFIED' AND NEW."status" = 'RETIRED')) THEN
        RAISE EXCEPTION 'destination transition % -> % is not allowed', OLD."status", NEW."status"
            USING ERRCODE = 'check_violation';
    END IF;
    IF OLD."verified_by" IS NOT NULL
       AND (NEW."verified_by", NEW."verified_at") IS DISTINCT FROM (OLD."verified_by", OLD."verified_at") THEN
        RAISE EXCEPTION 'a verification is never rewritten' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "payout_destinations_guard" BEFORE INSERT OR UPDATE OR DELETE ON "payout_destinations"
    FOR EACH ROW EXECUTE FUNCTION "payout_destinations_guard"();

CREATE FUNCTION "settlement_payouts_guard"() RETURNS trigger
    LANGUAGE plpgsql AS $$
DECLARE
    allowed text[];
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'payouts are never deleted' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF TG_OP = 'INSERT' THEN
        IF NEW."status" <> 'PREPARED' OR NEW."version" <> 1 OR NEW."created_txid" <> txid_current()
           OR NEW."approved_by" IS NOT NULL OR NEW."executed_by" IS NOT NULL
           OR NEW."confirmed_by" IS NOT NULL OR NEW."ledger_transaction_id" IS NOT NULL THEN
            RAISE EXCEPTION 'a payout starts as a plain PREPARED proposal'
                USING ERRCODE = 'check_violation';
        END IF;
        IF NOT EXISTS (
            SELECT 1 FROM "payout_destinations" d
             WHERE d."id" = NEW."destination_id" AND d."version" = NEW."destination_version"
               AND d."status" = 'VERIFIED' AND d."party_type" = NEW."party_type"
               AND d."party_id" = NEW."party_id" AND d."market_id" = NEW."market_id"
               AND d."currency" = NEW."currency" AND d."method" = NEW."method") THEN
            RAISE EXCEPTION 'a payout names the verified destination of its party, market and method'
                USING ERRCODE = 'check_violation';
        END IF;
        RETURN NEW;
    END IF;

    IF OLD."status" = 'PREPARED' AND NEW."status" = 'APPROVED' THEN
        allowed := ARRAY['approved_by', 'approved_at'];
    ELSIF OLD."status" = 'PREPARED' AND NEW."status" IN ('REJECTED', 'CANCELLED') THEN
        allowed := ARRAY['closed_by', 'close_reason', 'failure_code', 'outcome_at'];
    ELSIF OLD."status" = 'PREPARED' AND NEW."status" = 'EXPIRED' THEN
        allowed := ARRAY['outcome_at'];
        IF OLD."expires_at" > now() THEN
            RAISE EXCEPTION 'a proposal expires only after its expiry time' USING ERRCODE = 'check_violation';
        END IF;
    ELSIF OLD."status" = 'APPROVED' AND NEW."status" = 'CANCELLED' THEN
        allowed := ARRAY['closed_by', 'close_reason', 'failure_code', 'outcome_at'];
    ELSIF OLD."status" = 'APPROVED' AND NEW."status" = 'PROCESSING' THEN
        allowed := ARRAY['executed_by', 'processing_at', 'external_reference'];
    ELSIF OLD."status" = 'PROCESSING' AND NEW."status" = 'UNKNOWN' THEN
        allowed := ARRAY['unknown_since'];
    ELSIF OLD."status" IN ('PROCESSING', 'UNKNOWN') AND NEW."status" = 'SUCCEEDED' THEN
        allowed := ARRAY['confirmed_by', 'outcome_at', 'evidence_reference', 'evidence_file_id',
            'ledger_transaction_id'];
    ELSIF OLD."status" IN ('PROCESSING', 'UNKNOWN') AND NEW."status" = 'FAILED' THEN
        allowed := ARRAY['confirmed_by', 'outcome_at', 'evidence_reference', 'evidence_file_id',
            'failure_code'];
    ELSE
        RAISE EXCEPTION 'payout transition % -> % is not allowed', OLD."status", NEW."status"
            USING ERRCODE = 'check_violation';
    END IF;
    -- Approving and sending need the destination the terms name to be verified still.
    IF NEW."status" IN ('APPROVED', 'PROCESSING') AND NOT EXISTS (
        SELECT 1 FROM "payout_destinations" d
         WHERE d."id" = OLD."destination_id" AND d."version" = OLD."destination_version"
           AND d."status" = 'VERIFIED') THEN
        RAISE EXCEPTION 'a payout is approved and sent only to a verified destination'
            USING ERRCODE = 'check_violation';
    END IF;
    allowed := allowed || ARRAY['status', 'version'];
    IF (to_jsonb(NEW) - allowed) IS DISTINCT FROM (to_jsonb(OLD) - allowed) THEN
        RAISE EXCEPTION 'payout terms are immutable' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "settlement_payouts_guard" BEFORE INSERT OR UPDATE OR DELETE ON "settlement_payouts"
    FOR EACH ROW EXECUTE FUNCTION "settlement_payouts_guard"();

-- At commit, a new payout's amount equals the sum of its allocations.
CREATE FUNCTION "settlement_payouts_complete"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF NEW."amount_minor" <> coalesce(
        (SELECT sum("amount_minor") FROM "settlement_payout_allocations" WHERE "payout_id" = NEW."id"),
        0) THEN
        RAISE EXCEPTION 'payout amount differs from its allocations' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER "settlement_payouts_complete" AFTER INSERT ON "settlement_payouts"
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "settlement_payouts_complete"();

CREATE FUNCTION "settlement_payout_allocations_guard"() RETURNS trigger
    LANGUAGE plpgsql AS $$
DECLARE
    po record;
    st record;
BEGIN
    IF TG_OP <> 'INSERT' THEN
        RAISE EXCEPTION 'payout allocations are never changed (% not allowed)', TG_OP
            USING ERRCODE = 'insufficient_privilege';
    END IF;
    SELECT * INTO po FROM "settlement_payouts" WHERE "id" = NEW."payout_id";
    SELECT * INTO st FROM "settlement_statements" WHERE "id" = NEW."statement_id" FOR UPDATE;
    IF po."id" IS NULL OR st."id" IS NULL THEN
        RAISE EXCEPTION 'allocation for an unknown payout or statement'
            USING ERRCODE = 'foreign_key_violation';
    END IF;
    IF po."status" <> 'PREPARED' OR po."created_txid" <> txid_current() THEN
        RAISE EXCEPTION 'allocations are written only when their payout is prepared'
            USING ERRCODE = 'check_violation';
    END IF;
    IF st."party_type" <> po."party_type" OR st."party_id" <> po."party_id"
       OR st."stream" <> po."stream" OR st."market_id" <> po."market_id"
       OR st."currency" <> po."currency" THEN
        RAISE EXCEPTION 'an allocation stays within one party, stream, market and currency'
            USING ERRCODE = 'check_violation';
    END IF;
    -- PAYOUT_UNKNOWN takes no new payout until the unknown one is resolved.
    IF st."status" NOT IN ('APPROVED', 'PAYOUT_PROCESSING', 'PARTIALLY_PAID', 'PAYOUT_FAILED')
       OR st."payable_minor" <= 0 THEN
        RAISE EXCEPTION 'only an approved payable without an unknown payout is paid'
            USING ERRCODE = 'check_violation';
    END IF;
    IF EXISTS (SELECT 1 FROM "settlement_carries" c WHERE c."from_statement_id" = st."id") THEN
        RAISE EXCEPTION 'a statement being carried takes no payout' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "settlement_payout_allocations_guard" BEFORE INSERT OR UPDATE OR DELETE ON "settlement_payout_allocations"
    FOR EACH ROW EXECUTE FUNCTION "settlement_payout_allocations_guard"();

-- ── Counters: the only writers of reserved_minor, paid_minor and collected_minor. ───────────────
CREATE FUNCTION "settlement_payout_allocations_reserve"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    PERFORM set_config('settlement.counter_update', 'on', true);
    UPDATE "settlement_statements" SET "reserved_minor" = "reserved_minor" + NEW."amount_minor"
     WHERE "id" = NEW."statement_id";
    PERFORM set_config('settlement.counter_update', '', true);
    RETURN NULL;
END;
$$;
CREATE TRIGGER "settlement_payout_allocations_reserve" AFTER INSERT ON "settlement_payout_allocations"
    FOR EACH ROW EXECUTE FUNCTION "settlement_payout_allocations_reserve"();

CREATE FUNCTION "settlement_payouts_counters"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    PERFORM set_config('settlement.counter_update', 'on', true);
    IF NEW."status" IN ('REJECTED', 'EXPIRED', 'CANCELLED', 'FAILED') THEN
        UPDATE "settlement_statements" s SET "reserved_minor" = s."reserved_minor" - a."amount_minor"
          FROM "settlement_payout_allocations" a
         WHERE a."payout_id" = NEW."id" AND s."id" = a."statement_id";
    ELSIF NEW."status" = 'SUCCEEDED' THEN
        UPDATE "settlement_statements" s
           SET "reserved_minor" = s."reserved_minor" - a."amount_minor",
               "paid_minor" = s."paid_minor" + a."amount_minor"
          FROM "settlement_payout_allocations" a
         WHERE a."payout_id" = NEW."id" AND s."id" = a."statement_id";
    END IF;
    PERFORM set_config('settlement.counter_update', '', true);
    RETURN NULL;
END;
$$;
CREATE TRIGGER "settlement_payouts_counters" AFTER UPDATE OF "status" ON "settlement_payouts"
    FOR EACH ROW WHEN (NEW."status" <> OLD."status")
    EXECUTE FUNCTION "settlement_payouts_counters"();

CREATE FUNCTION "settlement_collections_guard"() RETURNS trigger
    LANGUAGE plpgsql AS $$
DECLARE
    st record;
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'collections are never deleted' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF TG_OP = 'INSERT' AND NEW."status" <> 'RECORDED' THEN
        RAISE EXCEPTION 'a collection starts as RECORDED' USING ERRCODE = 'check_violation';
    END IF;
    IF TG_OP = 'UPDATE' THEN
        IF OLD."status" <> 'RECORDED' OR NEW."status" NOT IN ('CONFIRMED', 'REJECTED') THEN
            RAISE EXCEPTION 'collection transition % -> % is not allowed', OLD."status", NEW."status"
                USING ERRCODE = 'check_violation';
        END IF;
        IF (to_jsonb(NEW) - ARRAY['status', 'confirmed_by', 'rejected_by', 'reject_reason', 'decided_at', 'ledger_transaction_id'])
           IS DISTINCT FROM
           (to_jsonb(OLD) - ARRAY['status', 'confirmed_by', 'rejected_by', 'reject_reason', 'decided_at', 'ledger_transaction_id']) THEN
            RAISE EXCEPTION 'a recorded receipt is immutable' USING ERRCODE = 'check_violation';
        END IF;
        IF NEW."status" = 'REJECTED' THEN
            RETURN NEW;
        END IF;
    END IF;
    SELECT * INTO st FROM "settlement_statements" WHERE "id" = NEW."statement_id" FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'collection for an unknown statement' USING ERRCODE = 'foreign_key_violation';
    END IF;
    IF st."party_type" <> 'MERCHANT' OR st."status" <> 'APPROVED'
       OR NEW."amount_minor" > st."receivable_minor" - st."collected_minor" THEN
        RAISE EXCEPTION 'only the outstanding receivable of an approved merchant statement is collected'
            USING ERRCODE = 'check_violation';
    END IF;
    -- A carry fixes the remainder; collecting afterwards would count it twice.
    IF EXISTS (SELECT 1 FROM "settlement_carries" c WHERE c."from_statement_id" = st."id") THEN
        RAISE EXCEPTION 'a statement being carried takes no collection' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "settlement_collections_guard" BEFORE INSERT OR UPDATE OR DELETE ON "settlement_collections"
    FOR EACH ROW EXECUTE FUNCTION "settlement_collections_guard"();

CREATE FUNCTION "settlement_collections_counters"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    PERFORM set_config('settlement.counter_update', 'on', true);
    UPDATE "settlement_statements" SET "collected_minor" = "collected_minor" + NEW."amount_minor"
     WHERE "id" = NEW."statement_id";
    PERFORM set_config('settlement.counter_update', '', true);
    RETURN NULL;
END;
$$;
CREATE TRIGGER "settlement_collections_counters" AFTER UPDATE OF "status" ON "settlement_collections"
    FOR EACH ROW WHEN (NEW."status" = 'CONFIRMED' AND OLD."status" <> 'CONFIRMED')
    EXECUTE FUNCTION "settlement_collections_counters"();

-- ── R4 guards, replaced ─────────────────────────────────────────────────────────────────────────
-- Statement transitions: the R4 edges plus PAYOUT_PROCESSING -> APPROVED, which the §4.1
-- derivation needs when the only live payout is rejected, expired or cancelled with nothing paid.
CREATE OR REPLACE FUNCTION "settlement_statements_guard"() RETURNS trigger
    LANGUAGE plpgsql AS $$
DECLARE
    counters CONSTANT text[] := ARRAY['reserved_minor', 'paid_minor', 'collected_minor'];
    allowed text[];
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'settlement statements are never deleted'
            USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF TG_OP = 'INSERT' THEN
        IF NEW."status" <> 'DRAFT' OR NEW."version" <> 1 OR NEW."created_txid" <> txid_current()
           OR NEW."reserved_minor" <> 0 OR NEW."paid_minor" <> 0 OR NEW."collected_minor" <> 0
           OR NEW."submitted_by" IS NOT NULL OR NEW."submitted_at" IS NOT NULL
           OR NEW."normalisation_transaction_id" IS NOT NULL OR NEW."returned_reason" IS NOT NULL THEN
            RAISE EXCEPTION 'a settlement statement starts as a plain DRAFT'
                USING ERRCODE = 'check_violation';
        END IF;
        IF NOT EXISTS (SELECT 1 FROM "markets" m
                        WHERE m."id" = NEW."market_id" AND m."currency_code" = NEW."currency") THEN
            RAISE EXCEPTION 'statement currency must be its market''s currency'
                USING ERRCODE = 'check_violation';
        END IF;
        IF NOT EXISTS (SELECT 1 FROM "settlement_runs" r
                        WHERE r."id" = NEW."run_id" AND r."market_id" = NEW."market_id"
                          AND r."stream" = NEW."stream" AND r."cutoff_at" = NEW."period_end") THEN
            RAISE EXCEPTION 'statement market, stream and period end must be its run''s'
                USING ERRCODE = 'check_violation';
        END IF;
        RETURN NEW;
    END IF;

    IF (NEW."reserved_minor", NEW."paid_minor", NEW."collected_minor")
       IS DISTINCT FROM (OLD."reserved_minor", OLD."paid_minor", OLD."collected_minor")
       AND NOT (coalesce(current_setting('settlement.counter_update', true), '') = 'on'
                AND pg_trigger_depth() > 1) THEN
        RAISE EXCEPTION 'statement counters are maintained by payout and collection triggers only'
            USING ERRCODE = 'check_violation';
    END IF;

    IF NEW."status" = OLD."status" THEN
        allowed := ARRAY[]::text[];
    ELSIF OLD."status" = 'DRAFT' AND NEW."status" = 'PENDING_APPROVAL' THEN
        allowed := ARRAY['submitted_by', 'submitted_at', 'returned_reason'];
    ELSIF OLD."status" = 'DRAFT' AND NEW."status" = 'VOIDED' THEN
        allowed := ARRAY['voided_by', 'void_reason'];
    ELSIF OLD."status" = 'PENDING_APPROVAL' AND NEW."status" = 'DRAFT' THEN
        allowed := ARRAY['submitted_by', 'submitted_at', 'returned_reason'];
    ELSIF OLD."status" = 'PENDING_APPROVAL' AND NEW."status" = 'APPROVED' THEN
        allowed := ARRAY['approved_by', 'approved_at', 'approved_hash', 'normalisation_transaction_id'];
    ELSIF OLD."status" IN ('APPROVED', 'PAYOUT_FAILED', 'PARTIALLY_PAID')
          AND NEW."status" = 'CARRIED_FORWARD' THEN
        allowed := ARRAY['carried_to_statement_id'];
        -- Only once the carrier holding this remainder is itself approved, with nothing reserved.
        IF OLD."reserved_minor" <> 0 OR NOT EXISTS (
            SELECT 1 FROM "settlement_carries" c
              JOIN "settlement_statements" t ON t."id" = c."to_statement_id"
             WHERE c."from_statement_id" = OLD."id" AND t."id" = NEW."carried_to_statement_id"
               AND t."status" NOT IN ('DRAFT', 'PENDING_APPROVAL', 'VOIDED')) THEN
            RAISE EXCEPTION 'a statement is carried only into an approved statement holding its carry'
                USING ERRCODE = 'check_violation';
        END IF;
    ELSIF (OLD."status" = 'APPROVED' AND NEW."status" IN ('PAYOUT_PROCESSING', 'PAID'))
       OR (OLD."status" = 'PAYOUT_PROCESSING'
           AND NEW."status" IN ('APPROVED', 'PAID', 'PARTIALLY_PAID', 'PAYOUT_FAILED', 'PAYOUT_UNKNOWN'))
       OR (OLD."status" IN ('PAYOUT_UNKNOWN', 'PAYOUT_FAILED', 'PARTIALLY_PAID')
           AND NEW."status" = 'PAYOUT_PROCESSING') THEN
        allowed := ARRAY[]::text[];
    ELSE
        RAISE EXCEPTION 'statement transition % -> % is not allowed', OLD."status", NEW."status"
            USING ERRCODE = 'check_violation';
    END IF;
    -- Every edge into PAID: nothing left to pay, to collect or in flight.
    IF NEW."status" = 'PAID' AND OLD."status" <> 'PAID' AND NOT (
        NEW."paid_minor" = NEW."payable_minor" AND NEW."collected_minor" = NEW."receivable_minor"
        AND NEW."reserved_minor" = 0) THEN
        RAISE EXCEPTION 'a statement is paid only when nothing is left to pay or collect'
            USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."status" <> OLD."status" THEN
        allowed := allowed || ARRAY['status', 'version'];
    END IF;
    -- Everything else (party, market, currency, period, amounts, hash, line count) is immutable.
    IF (to_jsonb(NEW) - (allowed || counters)) IS DISTINCT FROM (to_jsonb(OLD) - (allowed || counters)) THEN
        RAISE EXCEPTION 'settlement statement snapshot is immutable'
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;

-- Claims: R4 checks plus the payout and collection postings of the statement (OWN_POSTING).
CREATE OR REPLACE FUNCTION "settlement_entry_claims_guard"() RETURNS trigger
    LANGUAGE plpgsql AS $$
DECLARE
    st record;
    en record;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        RAISE EXCEPTION 'entry claims are never changed' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF TG_OP = 'DELETE' THEN
        IF NOT EXISTS (SELECT 1 FROM "settlement_statements"
                        WHERE "id" = OLD."statement_id" AND "status" = 'VOIDED') THEN
            RAISE EXCEPTION 'only a voided statement releases its claims'
                USING ERRCODE = 'check_violation';
        END IF;
        RETURN OLD;
    END IF;
    SELECT * INTO st FROM "settlement_statements" WHERE "id" = NEW."statement_id" FOR SHARE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'claim for an unknown statement' USING ERRCODE = 'foreign_key_violation';
    END IF;
    SELECT a."owner_type"::text AS owner_type, a."owner_id", a."code", a."market_id", a."currency",
           t."id" AS transaction_id, t."occurred_at", t."kind", t."source_type", t."source_id",
           e."direction"::text AS direction, e."amount_minor"
      INTO en
      FROM "ledger_entries" e
      JOIN "ledger_accounts" a ON a."id" = e."account_id"
      JOIN "ledger_transactions" t ON t."id" = e."transaction_id"
     WHERE e."id" = NEW."ledger_entry_id";
    IF NOT FOUND THEN
        RAISE EXCEPTION 'claim for an unknown ledger entry' USING ERRCODE = 'foreign_key_violation';
    END IF;
    IF en."currency" <> st."currency" THEN
        RAISE EXCEPTION 'claimed entry has another currency' USING ERRCODE = 'check_violation';
    END IF;
    IF en."market_id" IS DISTINCT FROM st."market_id" THEN
        RAISE EXCEPTION 'claimed entry belongs to another market' USING ERRCODE = 'check_violation';
    END IF;
    IF en."owner_type" <> st."party_type" OR en."owner_id" IS DISTINCT FROM st."party_id" THEN
        RAISE EXCEPTION 'claimed entry belongs to another party' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT ((st."stream" = 'MERCHANT' AND en."code" IN ('merchant_payable', 'merchant_receivable'))
         OR (st."stream" = 'COURIER_EARNINGS' AND en."code" = 'courier_payable')) THEN
        RAISE EXCEPTION 'claimed entry is not on an account of the statement''s stream'
            USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."claim_type" = 'PERIOD' THEN
        -- A settlement's own posting is claimed by its statement only, so it is never counted
        -- twice. A reversal (kind ledger.reversal, a returned payout) is taken as a period line.
        IF en."kind" IN ('payout.settled', 'settlement.collection_received', 'settlement.normalised') THEN
            RAISE EXCEPTION 'a settlement posting is never a period line'
                USING ERRCODE = 'check_violation';
        END IF;
        -- No lower bound: a late-committing entry from before the period is taken by the next one.
        IF st."status" <> 'DRAFT' OR st."created_txid" <> txid_current()
           OR en."occurred_at" > st."period_end" THEN
            RAISE EXCEPTION 'period claims are made while the statement is built, up to its cutoff'
                USING ERRCODE = 'check_violation';
        END IF;
    ELSIF en."kind" = 'settlement.normalised' AND en."source_type" = 'settlement_statement' THEN
        IF en."source_id" <> st."id"::text THEN
            RAISE EXCEPTION 'not a posting of this statement' USING ERRCODE = 'check_violation';
        END IF;
    ELSIF en."kind" = 'payout.settled' AND en."source_type" = 'settlement_payout' THEN
        -- One debit per allocation: this statement's amount, claimed once.
        IF en."direction" <> 'DEBIT' OR NOT EXISTS (
            SELECT 1 FROM "settlement_payout_allocations" al
             WHERE al."payout_id"::text = en."source_id" AND al."statement_id" = st."id"
               AND al."amount_minor" = en."amount_minor")
           OR EXISTS (
            SELECT 1 FROM "settlement_entry_claims" c
              JOIN "ledger_entries" o ON o."id" = c."ledger_entry_id"
             WHERE c."statement_id" = st."id" AND o."transaction_id" = en."transaction_id") THEN
            RAISE EXCEPTION 'not the payout line of this statement' USING ERRCODE = 'check_violation';
        END IF;
    ELSIF en."kind" = 'settlement.collection_received' AND en."source_type" = 'settlement_collection' THEN
        IF en."direction" <> 'CREDIT' OR en."code" <> 'merchant_receivable' OR NOT EXISTS (
            SELECT 1 FROM "settlement_collections" col
             WHERE col."id"::text = en."source_id" AND col."statement_id" = st."id"
               AND col."amount_minor" = en."amount_minor") THEN
            RAISE EXCEPTION 'not the collection of this statement' USING ERRCODE = 'check_violation';
        END IF;
    ELSE
        RAISE EXCEPTION 'not a posting of this statement' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;

-- Carries: the R4 checks, and no carry while a collection is undecided.
CREATE OR REPLACE FUNCTION "settlement_carries_guard"() RETURNS trigger
    LANGUAGE plpgsql AS $$
DECLARE
    src record;
    dst record;
    remainder bigint;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        RAISE EXCEPTION 'carries are never changed' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF TG_OP = 'DELETE' THEN
        IF NOT EXISTS (SELECT 1 FROM "settlement_statements"
                        WHERE "id" = OLD."to_statement_id" AND "status" = 'VOIDED') THEN
            RAISE EXCEPTION 'only a voided statement releases its carries'
                USING ERRCODE = 'check_violation';
        END IF;
        RETURN OLD;
    END IF;
    SELECT * INTO src FROM "settlement_statements" WHERE "id" = NEW."from_statement_id" FOR UPDATE;
    SELECT * INTO dst FROM "settlement_statements" WHERE "id" = NEW."to_statement_id" FOR SHARE;
    IF src."id" IS NULL OR dst."id" IS NULL THEN
        RAISE EXCEPTION 'carry between unknown statements' USING ERRCODE = 'foreign_key_violation';
    END IF;
    IF src."party_id" <> dst."party_id" OR src."stream" <> dst."stream"
       OR src."market_id" <> dst."market_id" OR src."currency" <> dst."currency" THEN
        RAISE EXCEPTION 'a carry stays within one party, stream, market and currency'
            USING ERRCODE = 'check_violation';
    END IF;
    IF src."status" NOT IN ('APPROVED', 'PARTIALLY_PAID', 'PAYOUT_FAILED') OR src."reserved_minor" <> 0 THEN
        RAISE EXCEPTION 'only an approved remainder with no live payout is carried'
            USING ERRCODE = 'check_violation';
    END IF;
    -- A receipt awaiting confirmation could no longer be confirmed once the remainder moved.
    IF EXISTS (SELECT 1 FROM "settlement_collections" col
                WHERE col."statement_id" = src."id" AND col."status" = 'RECORDED') THEN
        RAISE EXCEPTION 'a statement with an undecided collection is not carried'
            USING ERRCODE = 'check_violation';
    END IF;
    IF dst."status" <> 'DRAFT' OR dst."created_txid" <> txid_current()
       OR dst."period_end" <= src."period_end" THEN
        RAISE EXCEPTION 'a remainder is carried into a later statement while it is built'
            USING ERRCODE = 'check_violation';
    END IF;
    remainder := CASE WHEN src."net_minor" >= 0 THEN src."payable_minor" - src."paid_minor"
                      ELSE -(src."receivable_minor" - src."collected_minor") END;
    IF NEW."amount_minor" <> remainder THEN
        RAISE EXCEPTION 'a carry equals the source''s whole remainder' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;

-- ── Runtime role (ADR-0007): default privileges grant all four, so take back what is not needed. ─
REVOKE DELETE, TRUNCATE ON "payout_destinations", "settlement_payouts", "settlement_collections",
    "settlement_payout_cases" FROM app_runtime;
REVOKE UPDATE, DELETE, TRUNCATE ON "settlement_payout_allocations" FROM app_runtime;
