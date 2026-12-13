-- T-ORDER-008 / ADR-0019 follow-up (ADR-0036 §4.3, S6): the payment consequences an online order
-- can end with. Enum values only; nothing is backfilled (online orders could not be cancelled).
ALTER TYPE "CancellationPaymentConsequence" ADD VALUE IF NOT EXISTS 'ONLINE_VOIDED';
ALTER TYPE "CancellationPaymentConsequence" ADD VALUE IF NOT EXISTS 'ONLINE_REFUND_REQUESTED';
ALTER TYPE "CancellationPaymentConsequence" ADD VALUE IF NOT EXISTS 'ONLINE_PENDING_RECONCILIATION';
