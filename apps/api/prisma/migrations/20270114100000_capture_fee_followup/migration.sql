-- AlterTable
ALTER TABLE "payment_attempts" ADD COLUMN     "fee_check_count" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "fee_followup_ended_at" TIMESTAMPTZ(3),
ADD COLUMN     "fee_followup_started_at" TIMESTAMPTZ(3),
ADD COLUMN     "fee_next_check_at" TIMESTAMPTZ(3);

-- ── Hand-written (T-PAYMENT-007, docs/payment-lifecycle.md §4.7) ────────────────────────────────

-- The bookkeeping of the follow-up reads for a capture's processing fee. The fee itself stays
-- set-once (payment_attempts_guard, payment_attempts_fee_check).
ALTER TABLE "payment_attempts"
    ADD CONSTRAINT "payment_attempts_fee_followup_check" CHECK (
        "fee_check_count" >= 0
        AND ("fee_check_count" = 0) = ("fee_followup_started_at" IS NULL));

-- The sweep's work list.
CREATE INDEX "payment_attempts_fee_followup" ON "payment_attempts" ("fee_next_check_at", "created_at")
    WHERE "status" = 'CAPTURED' AND "fee_followup_ended_at" IS NULL
      AND ("fee_minor" IS NULL OR "capture_role" = 'UNAPPLIED');

-- One more case kind: the provider never reported the fee within the bounds.
ALTER TABLE "payment_reconciliation_cases"
    DROP CONSTRAINT "payment_reconciliation_cases_values_check",
    ADD CONSTRAINT "payment_reconciliation_cases_values_check" CHECK (
        "kind" IN ('REFUND_PENDING_S4', 'ATTEMPT_CREATE_UNKNOWN', 'ATTEMPT_UNKNOWN', 'REFUND_UNKNOWN',
                   'UNAPPLIED_CAPTURE', 'AMOUNT_MISMATCH', 'STATE_CONFLICT', 'WEBHOOK_UNMATCHED',
                   'REFUND_FAILED', 'REFUND_FAILED_AFTER_SUCCESS', 'FEE_CURRENCY_MISMATCH',
                   'FEE_NOT_REPORTED', 'PROVIDER_DISPUTE')
        AND "subject_type" IN ('ATTEMPT', 'REFUND', 'WEBHOOK_EVENT')
        AND "status" IN ('OPEN', 'ESCALATED', 'RESOLUTION_PROPOSED', 'RESOLVED')
        AND ("resolution" IS NULL OR "resolution" IN
             ('PROVIDER_CONFIRMED', 'PROVIDER_NOT_FOUND', 'REFUNDED', 'INFORMATIONAL_CLOSED'))
        AND "check_count" >= 0
        AND jsonb_typeof("evidence") = 'array' AND jsonb_array_length("evidence") <= 50);
