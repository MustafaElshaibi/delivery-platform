-- T-DELIVERY-012 / T-DELIVERY-014: enum values only. A new value cannot be used in the
-- transaction that adds it, so the constraints naming these values are in later migrations.
ALTER TYPE "PayoutScope" ADD VALUE 'COURIER';
ALTER TYPE "FilePurpose" ADD VALUE 'INCIDENT_EVIDENCE';
