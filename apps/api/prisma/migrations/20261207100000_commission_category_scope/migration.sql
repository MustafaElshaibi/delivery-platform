-- T-PRICING-004. A new enum value cannot be used in the transaction that adds it, so it has its
-- own migration.
ALTER TYPE "PricingScope" ADD VALUE 'CATEGORY' BEFORE 'MARKET';
