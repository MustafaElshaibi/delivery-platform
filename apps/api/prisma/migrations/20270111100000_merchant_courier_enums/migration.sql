-- T-DELIVERY-011: a new enum value cannot be used in the transaction that adds it, and the next
-- migration uses it in a CHECK.
ALTER TYPE "DiscrepancyResolution" ADD VALUE 'NO_LEDGER_EFFECT';
