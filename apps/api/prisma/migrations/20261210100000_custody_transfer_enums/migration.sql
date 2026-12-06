-- T-DELIVERY-007: added on their own, because PostgreSQL cannot use a new enum value in the
-- transaction that adds it.
ALTER TYPE "AssignmentStatus" ADD VALUE 'TRANSFERRED';
ALTER TYPE "IncidentResolution" ADD VALUE 'DELIVERED_LATER_BY_SUPPORT';
