-- CreateEnum
CREATE TYPE "IncidentCause" AS ENUM ('CUSTOMER_UNREACHABLE', 'INCORRECT_ADDRESS', 'CUSTOMER_REFUSED', 'COURIER_PROBLEM', 'MERCHANT_ERROR', 'GOODS_DAMAGED_OR_MISSING', 'PLATFORM_FAILURE', 'SAFETY_INCIDENT');

-- CreateEnum
CREATE TYPE "IncidentStatus" AS ENUM ('OPEN', 'RESOLVED');

-- CreateEnum
CREATE TYPE "IncidentResolution" AS ENUM ('RETURNED_TO_STORE', 'DISPOSED', 'LOST');

-- CreateEnum
CREATE TYPE "ResponsibleParty" AS ENUM ('CUSTOMER', 'COURIER', 'MERCHANT', 'PLATFORM', 'UNDETERMINED');

-- CreateTable
CREATE TABLE "delivery_incidents" (
    "id" UUID NOT NULL,
    "delivery_id" UUID NOT NULL,
    "cause" "IncidentCause" NOT NULL,
    "status" "IncidentStatus" NOT NULL DEFAULT 'OPEN',
    "reported_by" UUID NOT NULL,
    "contact_attempts" INTEGER NOT NULL DEFAULT 0,
    "note" TEXT,
    "store_confirmed_at" TIMESTAMPTZ(3),
    "store_confirmed_by" UUID,
    "resolution" "IncidentResolution",
    "responsible_party" "ResponsibleParty",
    "resolution_note" TEXT,
    "resolved_by" UUID,
    "resolved_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "delivery_incidents_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "delivery_incidents_delivery_id_key" ON "delivery_incidents"("delivery_id");

-- CreateIndex
CREATE INDEX "delivery_incidents_status_created_at_idx" ON "delivery_incidents"("status", "created_at");

-- AddForeignKey
ALTER TABLE "delivery_incidents" ADD CONSTRAINT "delivery_incidents_delivery_id_fkey" FOREIGN KEY ("delivery_id") REFERENCES "deliveries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ── Hand-written (T-DELIVERY-007; D-009) ─────────────────────────────────────

ALTER TABLE "delivery_incidents"
    ADD CONSTRAINT "delivery_incidents_attempts_check" CHECK ("contact_attempts" BETWEEN 0 AND 50),
    ADD CONSTRAINT "delivery_incidents_text_check" CHECK (
        ("note" IS NULL OR length("note") <= 1000)
        AND ("resolution_note" IS NULL OR length("resolution_note") <= 1000)),
    -- Resolved incidents say how, who is responsible, by whom and when; open ones say none of it.
    ADD CONSTRAINT "delivery_incidents_resolution_check" CHECK (
        ("status" = 'RESOLVED')
        = ("resolution" IS NOT NULL AND "responsible_party" IS NOT NULL
           AND "resolved_by" IS NOT NULL AND "resolved_at" IS NOT NULL)),
    -- Goods count as returned only after the branch confirmed receipt (D-009).
    ADD CONSTRAINT "delivery_incidents_return_check" CHECK (
        "resolution" IS DISTINCT FROM 'RETURNED_TO_STORE' OR "store_confirmed_at" IS NOT NULL);

REVOKE DELETE, TRUNCATE ON "delivery_incidents" FROM app_runtime;
