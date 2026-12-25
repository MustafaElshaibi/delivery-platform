-- D-074: a store-first delivery may move to platform couriers because the store is at its debt
-- limit; the fee ownership change says so. Adds an enum value only; no data changes.
ALTER TYPE "LegChangeReason" ADD VALUE 'STORE_DEBT_LIMIT';
