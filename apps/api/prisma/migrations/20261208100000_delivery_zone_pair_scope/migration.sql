-- T-PRICING-005. A new enum value cannot be used in the transaction that adds it.
ALTER TYPE "PricingScope" ADD VALUE 'ZONE_PAIR' BEFORE 'SERVICE_AREA';
