-- T-CONFIG-005 (ADR-0028). New enum values must be committed before the next migration uses them.
ALTER TYPE "PolicyScope" ADD VALUE 'COUNTRY' AFTER 'PLATFORM';
ALTER TYPE "PolicyScope" ADD VALUE 'REGION' AFTER 'MARKET';
ALTER TYPE "PolicyScope" ADD VALUE 'SERVICE_AREA' AFTER 'CITY';
ALTER TYPE "PolicyScope" ADD VALUE 'MERCHANT' AFTER 'SERVICE_AREA';
