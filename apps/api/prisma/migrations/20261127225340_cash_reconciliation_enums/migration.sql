-- New enum values in their own migration: PostgreSQL refuses to use a value added in the same
-- transaction (the CHECKs in the next migration use them). T-SETTLEMENT-003.

-- CreateEnum
CREATE TYPE "DiscrepancyResolution" AS ENUM ('COURIER_RESPONSIBLE', 'WRITE_OFF');

-- AlterEnum
ALTER TYPE "DiscrepancyKind" ADD VALUE 'COURIER_REMITTANCE_SHORTAGE';

-- AlterEnum
ALTER TYPE "DiscrepancyStatus" ADD VALUE 'PROPOSED';
