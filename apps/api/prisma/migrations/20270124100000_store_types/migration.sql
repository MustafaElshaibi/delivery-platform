-- T-MERCHANT-007 (D-068, ADR-0046): new document types. Alone in this migration because a new
-- enum value cannot be used in the transaction that adds it.
ALTER TYPE "MerchantDocumentType" ADD VALUE 'ACTIVITY_LICENCE';
ALTER TYPE "MerchantDocumentType" ADD VALUE 'FOOD_SAFETY';
