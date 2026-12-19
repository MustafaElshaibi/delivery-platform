
-- AlterEnum
ALTER TYPE "FilePurpose" ADD VALUE 'PAYOUT_EVIDENCE';

-- AlterTable
ALTER TABLE "settlement_payout_cases" ADD COLUMN     "escalated_at" TIMESTAMPTZ(3),
ADD COLUMN     "evidence_reference" TEXT,
ADD COLUMN     "lease_token" UUID,
ADD COLUMN     "observed_amount_minor" BIGINT,
ADD COLUMN     "observed_currency" CHAR(3),
ADD COLUMN     "proposed_at" TIMESTAMPTZ(3);

-- AlterTable
ALTER TABLE "settlement_payouts" ADD COLUMN     "fee_confirmed_by" UUID,
ADD COLUMN     "fee_ledger_transaction_id" UUID,
ADD COLUMN     "fee_reference" TEXT,
ADD COLUMN     "provider_call_at" TIMESTAMPTZ(3),
ADD COLUMN     "provider_key" TEXT,
ADD COLUMN     "return_approved_by" UUID,
ADD COLUMN     "return_evidence_file_id" UUID,
ADD COLUMN     "return_evidence_reference" TEXT,
ADD COLUMN     "return_ledger_transaction_id" UUID,
ADD COLUMN     "return_proposed_by" UUID,
ADD COLUMN     "returned_at" TIMESTAMPTZ(3);

-- CreateTable
CREATE TABLE "settlement_payout_case_checks" (
    "id" UUID NOT NULL,
    "case_id" UUID NOT NULL,
    "result" TEXT NOT NULL,
    "code" TEXT,
    "checked_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "settlement_payout_case_checks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payout_webhook_events" (
    "id" UUID NOT NULL,
    "provider_key" TEXT NOT NULL,
    "provider_event_id" TEXT NOT NULL,
    "event_type" TEXT NOT NULL,
    "livemode" BOOLEAN NOT NULL,
    "provider_created_at" TIMESTAMPTZ(3),
    "payload" JSONB NOT NULL,
    "payload_sha256" TEXT NOT NULL,
    "received_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processed_at" TIMESTAMPTZ(3),
    "outcome" TEXT,

    CONSTRAINT "payout_webhook_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "settlement_payout_case_checks_case_id_checked_at_idx" ON "settlement_payout_case_checks"("case_id", "checked_at");

-- CreateIndex
CREATE INDEX "payout_webhook_events_processed_at_received_at_idx" ON "payout_webhook_events"("processed_at", "received_at");

-- CreateIndex
CREATE UNIQUE INDEX "payout_webhook_events_provider_event_key" ON "payout_webhook_events"("provider_key", "provider_event_id");

-- CreateIndex
CREATE INDEX "settlement_payout_cases_status_next_check_at_idx" ON "settlement_payout_cases"("status", "next_check_at");

-- CreateIndex
CREATE UNIQUE INDEX "settlement_payouts_fee_ledger_transaction_id_key" ON "settlement_payouts"("fee_ledger_transaction_id");

-- CreateIndex
CREATE UNIQUE INDEX "settlement_payouts_return_ledger_transaction_id_key" ON "settlement_payouts"("return_ledger_transaction_id");

-- AddForeignKey
ALTER TABLE "settlement_payout_case_checks" ADD CONSTRAINT "settlement_payout_case_checks_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "settlement_payout_cases"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ── R7 (T-SETTLEMENT-004, settlement-lifecycle §5.2, §5.3, §6.6): payout provider port, execution,
-- reconciliation, returns (D-036) and the payout fee (D-041). The new enum value is only used as
-- text inside function bodies and in the application, never in this migration.

-- ── Values ──────────────────────────────────────────────────────────────────────────────────────
-- A provider payout names the provider it was sent to; no other method does.
ALTER TABLE "settlement_payouts"
    ADD CONSTRAINT "settlement_payouts_provider_check" CHECK (
        "method" = 'PROVIDER'
        OR ("provider_key" IS NULL AND "provider_ref" IS NULL AND "provider_call_at" IS NULL)),
    ADD CONSTRAINT "settlement_payouts_provider_state_check" CHECK (
        ("provider_call_at" IS NULL OR "status" NOT IN ('PREPARED', 'APPROVED', 'REJECTED', 'EXPIRED'))
        AND ("provider_ref" IS NULL OR "provider_call_at" IS NOT NULL)),
    -- N14 is posted only from a confirmed fee: a fee, its reference and its posting go together,
    -- on a succeeded payout that moved through a bank or a provider (cash has no fee).
    ADD CONSTRAINT "settlement_payouts_fee_check" CHECK (
        ("fee_minor" > 0) = ("fee_ledger_transaction_id" IS NOT NULL)
        AND ("fee_minor" = 0
             OR ("status" IN ('SUCCEEDED', 'RETURNED') AND "method" <> 'CASH'
                 AND "fee_minor" <= 1000000000000000 AND "fee_minor" <= "amount_minor"
                 AND length(btrim(coalesce("fee_reference", ''))) >= 3))
        -- A person who records the fee is not the person who sent the payout (four eyes).
        AND ("fee_confirmed_by" IS NULL
             OR ("fee_minor" > 0 AND "fee_confirmed_by" IS DISTINCT FROM "executed_by"))),
    -- A return is proposed by one person and approved by another, with evidence (D-036).
    ADD CONSTRAINT "settlement_payouts_return_check" CHECK (
        (("status" = 'RETURNED') = ("returned_at" IS NOT NULL))
        AND (("status" = 'RETURNED') = ("return_ledger_transaction_id" IS NOT NULL))
        AND (("status" = 'RETURNED') = ("return_proposed_by" IS NOT NULL))
        AND (("status" = 'RETURNED') = ("return_approved_by" IS NOT NULL))
        AND ("status" <> 'RETURNED' OR "method" <> 'CASH')
        AND ("status" <> 'RETURNED'
             OR ("return_approved_by" <> "return_proposed_by"
                 AND (length(btrim(coalesce("return_evidence_reference", ''))) >= 3
                      OR "return_evidence_file_id" IS NOT NULL)))
        AND ("status" = 'RETURNED'
             OR ("return_evidence_reference" IS NULL AND "return_evidence_file_id" IS NULL)));

CREATE UNIQUE INDEX "settlement_payouts_provider_key_ref_key"
    ON "settlement_payouts" ("provider_key", "provider_ref")
    WHERE "provider_ref" IS NOT NULL;

ALTER TABLE "settlement_payout_cases"
    DROP CONSTRAINT "settlement_payout_cases_values_check",
    ADD CONSTRAINT "settlement_payout_cases_values_check" CHECK (
        "kind" IN ('UNKNOWN_OUTCOME', 'PROCESSING_STALE', 'AMOUNT_MISMATCH', 'NOT_FOUND_PROPOSED',
            'RETURN_REPORTED', 'CONTRADICTORY_EVIDENCE')
        AND "status" IN ('OPEN', 'RESOLVED')
        AND "checks" >= 0
        AND ("observed_amount_minor" IS NULL OR "observed_amount_minor" >= 0)
        AND (("status" = 'RESOLVED') = ("resolved_at" IS NOT NULL))),
    -- A proposal names its proposer and time.
    ADD CONSTRAINT "settlement_payout_cases_proposal_check" CHECK (
        ("proposed_by" IS NULL) = ("proposed_at" IS NULL));

ALTER TABLE "settlement_payout_case_checks"
    ADD CONSTRAINT "settlement_payout_case_checks_result_check" CHECK (
        "result" IN ('CONFIRMED', 'PENDING', 'NOT_FOUND', 'INCONCLUSIVE', 'ERROR', 'MISMATCH')
        AND ("code" IS NULL OR "code" ~ '^[A-Za-z0-9_.:-]{1,64}$'));

ALTER TABLE "payout_webhook_events"
    ADD CONSTRAINT "payout_webhook_events_values_check" CHECK (
        length("provider_key") BETWEEN 1 AND 64 AND length("provider_event_id") BETWEEN 1 AND 255
        AND "payload_sha256" ~ '^[0-9a-f]{64}$'
        AND (("processed_at" IS NULL) = ("outcome" IS NULL)));

-- ── Guards ──────────────────────────────────────────────────────────────────────────────────────
CREATE TRIGGER "settlement_payout_case_checks_no_truncate" BEFORE TRUNCATE ON "settlement_payout_case_checks"
    FOR EACH STATEMENT EXECUTE FUNCTION "settlement_no_truncate"();
CREATE TRIGGER "payout_webhook_events_no_truncate" BEFORE TRUNCATE ON "payout_webhook_events"
    FOR EACH STATEMENT EXECUTE FUNCTION "settlement_no_truncate"();
CREATE TRIGGER "settlement_payout_case_checks_no_delete" BEFORE DELETE ON "settlement_payout_case_checks"
    FOR EACH ROW EXECUTE FUNCTION "settlement_no_delete"();
CREATE TRIGGER "payout_webhook_events_no_delete" BEFORE DELETE ON "payout_webhook_events"
    FOR EACH ROW EXECUTE FUNCTION "settlement_no_delete"();

CREATE FUNCTION "settlement_append_only"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION '% records are never changed', TG_TABLE_NAME
        USING ERRCODE = 'insufficient_privilege';
END;
$$;
CREATE TRIGGER "settlement_payout_case_checks_no_update" BEFORE UPDATE ON "settlement_payout_case_checks"
    FOR EACH ROW EXECUTE FUNCTION "settlement_append_only"();

-- A stored webhook event keeps what the provider said; only its processing result is written.
CREATE FUNCTION "payout_webhook_events_guard"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF OLD."processed_at" IS NOT NULL
       OR (to_jsonb(NEW) - ARRAY['processed_at', 'outcome'])
          IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['processed_at', 'outcome']) THEN
        RAISE EXCEPTION 'a stored payout webhook event only gets its processing result, once'
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "payout_webhook_events_guard" BEFORE UPDATE ON "payout_webhook_events"
    FOR EACH ROW EXECUTE FUNCTION "payout_webhook_events_guard"();

-- A case never changes kind or payout, a resolved case is final and a proposer is never replaced.
CREATE FUNCTION "settlement_payout_cases_guard"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF OLD."status" = 'RESOLVED'
       OR NEW."payout_id" <> OLD."payout_id" OR NEW."kind" <> OLD."kind"
       OR NEW."created_at" <> OLD."created_at"
       OR (OLD."proposed_by" IS NOT NULL AND NEW."proposed_by" IS DISTINCT FROM OLD."proposed_by")
       OR (OLD."approved_by" IS NOT NULL AND NEW."approved_by" IS DISTINCT FROM OLD."approved_by")
       OR NEW."checks" < OLD."checks" THEN
        RAISE EXCEPTION 'a payout case is only moved forward' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "settlement_payout_cases_guard" BEFORE UPDATE ON "settlement_payout_cases"
    FOR EACH ROW EXECUTE FUNCTION "settlement_payout_cases_guard"();

-- The R6 guard plus the R7 edges (settlement-lifecycle §5.1):
--   * PROVIDER APPROVED → PROCESSING names the provider;
--   * PROCESSING/UNKNOWN keep their state while the provider call is marked and the reference stored;
--   * UNKNOWN → PROCESSING when the provider says it is still pending;
--   * PROCESSING → CANCELLED only while NO provider call was ever marked (a changed destination);
--   * SUCCEEDED/RETURNED take a confirmed fee once;
--   * SUCCEEDED → RETURNED with its own evidence and reversal (D-036).
CREATE OR REPLACE FUNCTION "settlement_payouts_guard"() RETURNS trigger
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
           OR NEW."confirmed_by" IS NOT NULL OR NEW."ledger_transaction_id" IS NOT NULL
           OR NEW."provider_key" IS NOT NULL OR NEW."provider_ref" IS NOT NULL
           OR NEW."provider_call_at" IS NOT NULL OR NEW."fee_minor" <> 0
           OR NEW."fee_ledger_transaction_id" IS NOT NULL
           OR NEW."return_ledger_transaction_id" IS NOT NULL THEN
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

    IF OLD."provider_ref" IS NOT NULL AND NEW."provider_ref" IS DISTINCT FROM OLD."provider_ref" THEN
        RAISE EXCEPTION 'the provider reference of a payout never changes' USING ERRCODE = 'check_violation';
    END IF;
    IF OLD."provider_key" IS NOT NULL AND NEW."provider_key" IS DISTINCT FROM OLD."provider_key" THEN
        RAISE EXCEPTION 'the provider of a payout never changes' USING ERRCODE = 'check_violation';
    END IF;
    IF OLD."provider_call_at" IS NOT NULL AND NEW."provider_call_at" IS DISTINCT FROM OLD."provider_call_at" THEN
        RAISE EXCEPTION 'the provider call mark never changes' USING ERRCODE = 'check_violation';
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
        allowed := ARRAY['executed_by', 'processing_at', 'external_reference', 'provider_key'];
        IF (NEW."method" = 'PROVIDER') <> (NEW."provider_key" IS NOT NULL) THEN
            RAISE EXCEPTION 'only a provider payout names a provider' USING ERRCODE = 'check_violation';
        END IF;
    ELSIF OLD."status" = NEW."status" AND OLD."status" IN ('PROCESSING', 'UNKNOWN') THEN
        IF OLD."method" <> 'PROVIDER' THEN
            RAISE EXCEPTION 'only a provider payout records a provider call' USING ERRCODE = 'check_violation';
        END IF;
        allowed := ARRAY['provider_call_at', 'provider_ref'];
    ELSIF OLD."status" = 'PROCESSING' AND NEW."status" = 'CANCELLED' THEN
        -- Nothing was ever sent to the provider, so nothing can be in flight (X7, §5.1).
        IF OLD."method" <> 'PROVIDER' OR OLD."provider_call_at" IS NOT NULL OR OLD."provider_ref" IS NOT NULL THEN
            RAISE EXCEPTION 'a payout whose provider call was started is reconciled, not cancelled'
                USING ERRCODE = 'check_violation';
        END IF;
        allowed := ARRAY['closed_by', 'close_reason', 'failure_code', 'outcome_at'];
    ELSIF OLD."status" = 'PROCESSING' AND NEW."status" = 'UNKNOWN' THEN
        allowed := ARRAY['unknown_since', 'provider_ref'];
    ELSIF OLD."status" = 'UNKNOWN' AND NEW."status" = 'PROCESSING' THEN
        IF OLD."method" <> 'PROVIDER' THEN
            RAISE EXCEPTION 'only a provider payout returns from unknown by itself' USING ERRCODE = 'check_violation';
        END IF;
        allowed := ARRAY['provider_ref'];
    ELSIF OLD."status" IN ('PROCESSING', 'UNKNOWN') AND NEW."status" = 'SUCCEEDED' THEN
        allowed := ARRAY['confirmed_by', 'outcome_at', 'evidence_reference', 'evidence_file_id',
            'ledger_transaction_id', 'provider_ref', 'fee_minor', 'fee_reference',
            'fee_ledger_transaction_id'];
    ELSIF OLD."status" IN ('PROCESSING', 'UNKNOWN') AND NEW."status" = 'FAILED' THEN
        allowed := ARRAY['confirmed_by', 'outcome_at', 'evidence_reference', 'evidence_file_id',
            'failure_code', 'provider_ref'];
    ELSIF OLD."status" = NEW."status" AND OLD."status" IN ('SUCCEEDED', 'RETURNED') THEN
        -- A confirmed fee is recorded once.
        IF OLD."fee_ledger_transaction_id" IS NOT NULL OR OLD."method" = 'CASH' THEN
            RAISE EXCEPTION 'a payout fee is confirmed once, and never for cash' USING ERRCODE = 'check_violation';
        END IF;
        allowed := ARRAY['fee_minor', 'fee_reference', 'fee_confirmed_by', 'fee_ledger_transaction_id'];
    ELSIF OLD."status" = 'SUCCEEDED' AND NEW."status" = 'RETURNED' THEN
        IF OLD."method" = 'CASH' THEN
            RAISE EXCEPTION 'a cash payout is not returned through a bank' USING ERRCODE = 'check_violation';
        END IF;
        allowed := ARRAY['returned_at', 'return_proposed_by', 'return_approved_by',
            'return_evidence_reference', 'return_evidence_file_id', 'return_ledger_transaction_id'];
    ELSE
        RAISE EXCEPTION 'payout transition % -> % is not allowed', OLD."status", NEW."status"
            USING ERRCODE = 'check_violation';
    END IF;
    -- Approving and sending need the destination the terms name to be verified still.
    IF OLD."status" IN ('PREPARED', 'APPROVED') AND NEW."status" IN ('APPROVED', 'PROCESSING') AND NOT EXISTS (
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

-- ── Runtime role (ADR-0007): the log tables are never deleted or truncated. ─────────────────────
REVOKE DELETE, TRUNCATE ON "settlement_payout_case_checks", "payout_webhook_events" FROM app_runtime;
REVOKE UPDATE ON "settlement_payout_case_checks" FROM app_runtime;
