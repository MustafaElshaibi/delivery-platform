-- T-SETTLEMENT-008 (D-173): new enum values, on their own so that the next migration and the
-- application can use them after this one commits. Additive.

-- A platform staff member who owes money after a proven fault (D-173b) has their own account.
ALTER TYPE "LedgerOwnerType" ADD VALUE 'EMPLOYEE';

-- Evidence of an office cash record (private; read only through the payments module).
ALTER TYPE "FilePurpose" ADD VALUE 'OFFICE_CASH_EVIDENCE';
