-- T-AUTH-019 (D-022): a verification code that proves the invited mailbox when an existing
-- account accepts a merchant invitation. Only adds the value (a new enum value cannot be used in
-- the transaction that adds it).
-- AlterEnum
ALTER TYPE "ChallengePurpose" ADD VALUE 'ACCEPT_INVITATION';
