-- Support tickets (T-SUPPORT-001, ADR-0040). A ticket links to an order and an account and
-- never changes them. Messages and events are append-only.

-- CreateEnum
CREATE TYPE "SupportTicketCategory" AS ENUM ('ORDER', 'DELIVERY', 'PAYMENT', 'ACCOUNT', 'MERCHANT', 'COURIER', 'OTHER');

-- CreateEnum
CREATE TYPE "SupportTicketPriority" AS ENUM ('LOW', 'NORMAL', 'HIGH', 'URGENT');

-- CreateEnum
CREATE TYPE "SupportTicketStatus" AS ENUM ('OPEN', 'IN_PROGRESS', 'WAITING_REQUESTER', 'RESOLVED', 'CLOSED');

-- CreateEnum
CREATE TYPE "SupportAuthorType" AS ENUM ('REQUESTER', 'STAFF', 'SYSTEM');

-- CreateEnum
CREATE TYPE "SupportMessageVisibility" AS ENUM ('PUBLIC', 'INTERNAL');

-- CreateEnum
CREATE TYPE "SupportEventKind" AS ENUM ('STATUS', 'ASSIGNEE', 'PRIORITY');

-- CreateTable
CREATE TABLE "support_tickets" (
    "id" UUID NOT NULL,
    "number" BIGSERIAL NOT NULL,
    "requester_id" UUID,
    "requester_app" "ClientType",
    "opened_by" UUID NOT NULL,
    "market_id" UUID,
    "order_id" UUID,
    "category" "SupportTicketCategory" NOT NULL,
    "priority" "SupportTicketPriority" NOT NULL DEFAULT 'NORMAL',
    "status" "SupportTicketStatus" NOT NULL DEFAULT 'OPEN',
    "subject" TEXT NOT NULL,
    "assignee_id" UUID,
    "resolution_note" TEXT,
    "resolved_by" UUID,
    "resolved_at" TIMESTAMPTZ(3),
    "closed_at" TIMESTAMPTZ(3),
    "last_message_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "version" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "support_tickets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "support_ticket_messages" (
    "id" UUID NOT NULL,
    "ticket_id" UUID NOT NULL,
    "author_type" "SupportAuthorType" NOT NULL,
    "author_id" UUID,
    "visibility" "SupportMessageVisibility" NOT NULL,
    "body" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "support_ticket_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "support_ticket_events" (
    "id" UUID NOT NULL,
    "ticket_id" UUID NOT NULL,
    "kind" "SupportEventKind" NOT NULL,
    "from_value" TEXT,
    "to_value" TEXT,
    "actor_type" "SupportAuthorType" NOT NULL,
    "actor_id" UUID,
    "reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "support_ticket_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "support_tickets_number_key" ON "support_tickets"("number");

-- CreateIndex
CREATE INDEX "support_tickets_requester_id_requester_app_id_idx" ON "support_tickets"("requester_id", "requester_app", "id" DESC);

-- CreateIndex
CREATE INDEX "support_tickets_priority_last_message_at_id_idx" ON "support_tickets"("priority" DESC, "last_message_at", "id");

-- CreateIndex
CREATE INDEX "support_tickets_assignee_id_id_idx" ON "support_tickets"("assignee_id", "id" DESC);

-- CreateIndex
CREATE INDEX "support_tickets_order_id_id_idx" ON "support_tickets"("order_id", "id" DESC);

-- CreateIndex
CREATE INDEX "support_ticket_messages_ticket_id_created_at_id_idx" ON "support_ticket_messages"("ticket_id", "created_at", "id");

-- CreateIndex
CREATE INDEX "support_ticket_events_ticket_id_created_at_id_idx" ON "support_ticket_events"("ticket_id", "created_at", "id");

-- AddForeignKey
ALTER TABLE "support_tickets" ADD CONSTRAINT "support_tickets_requester_id_fkey" FOREIGN KEY ("requester_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "support_tickets" ADD CONSTRAINT "support_tickets_opened_by_fkey" FOREIGN KEY ("opened_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "support_tickets" ADD CONSTRAINT "support_tickets_market_id_fkey" FOREIGN KEY ("market_id") REFERENCES "markets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "support_tickets" ADD CONSTRAINT "support_tickets_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "support_tickets" ADD CONSTRAINT "support_tickets_assignee_id_fkey" FOREIGN KEY ("assignee_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "support_tickets" ADD CONSTRAINT "support_tickets_resolved_by_fkey" FOREIGN KEY ("resolved_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "support_ticket_messages" ADD CONSTRAINT "support_ticket_messages_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "support_tickets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "support_ticket_messages" ADD CONSTRAINT "support_ticket_messages_author_id_fkey" FOREIGN KEY ("author_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "support_ticket_events" ADD CONSTRAINT "support_ticket_events_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "support_tickets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "support_ticket_events" ADD CONSTRAINT "support_ticket_events_actor_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ── Hand-written (T-SUPPORT-001) ─────────────────────────────────────────────
ALTER TABLE "support_tickets"
    -- A ticket belongs to an account AND an application (DC-002), or to nobody (staff note).
    ADD CONSTRAINT "support_tickets_requester_check"
        CHECK (("requester_id" IS NULL) = ("requester_app" IS NULL)
               AND "requester_app" IS DISTINCT FROM 'ADMIN_WEB'),
    ADD CONSTRAINT "support_tickets_subject_check"
        CHECK (char_length("subject") BETWEEN 3 AND 140 AND "subject" = btrim("subject")),
    ADD CONSTRAINT "support_tickets_resolution_check" CHECK (
        ("status" IN ('RESOLVED', 'CLOSED')) = ("resolved_at" IS NOT NULL)
        AND ("resolved_at" IS NULL) = ("resolved_by" IS NULL)
        AND ("resolved_at" IS NULL) = ("resolution_note" IS NULL)),
    ADD CONSTRAINT "support_tickets_resolution_note_check"
        CHECK ("resolution_note" IS NULL OR char_length("resolution_note") BETWEEN 3 AND 1000),
    ADD CONSTRAINT "support_tickets_closed_check"
        CHECK (("status" = 'CLOSED') = ("closed_at" IS NOT NULL)),
    ADD CONSTRAINT "support_tickets_waiting_check"
        CHECK ("status" <> 'WAITING_REQUESTER' OR "requester_id" IS NOT NULL),
    ADD CONSTRAINT "support_tickets_version_check" CHECK ("version" >= 0);

-- The closing job looks only at resolved tickets, oldest first.
CREATE INDEX "support_tickets_resolved_idx" ON "support_tickets"("resolved_at")
    WHERE "status" = 'RESOLVED';

ALTER TABLE "support_ticket_messages"
    ADD CONSTRAINT "support_ticket_messages_body_check"
        CHECK (char_length("body") BETWEEN 1 AND 4000 AND btrim("body", E' \t\r\n') <> ''),
    -- A requester never writes an internal note; only the system writes without an author.
    ADD CONSTRAINT "support_ticket_messages_visibility_check"
        CHECK ("author_type" <> 'REQUESTER' OR "visibility" = 'PUBLIC'),
    ADD CONSTRAINT "support_ticket_messages_author_check"
        CHECK (("author_type" = 'SYSTEM') = ("author_id" IS NULL));

ALTER TABLE "support_ticket_events"
    ADD CONSTRAINT "support_ticket_events_actor_check"
        CHECK (("actor_type" = 'SYSTEM') = ("actor_id" IS NULL)),
    ADD CONSTRAINT "support_ticket_events_value_check"
        CHECK ("kind" = 'ASSIGNEE' OR "to_value" IS NOT NULL),
    ADD CONSTRAINT "support_ticket_events_reason_check"
        CHECK ("reason" IS NULL OR char_length("reason") BETWEEN 1 AND 1000);

-- ── Guards. Triggers fire for every role, the table owner included. ─────────
CREATE FUNCTION "support_records_append_only"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION '% is append-only (% not allowed)', TG_TABLE_NAME, TG_OP
        USING ERRCODE = 'insufficient_privilege';
END;
$$;
CREATE TRIGGER "support_ticket_messages_append_only"
    BEFORE UPDATE OR DELETE ON "support_ticket_messages"
    FOR EACH ROW EXECUTE FUNCTION "support_records_append_only"();
CREATE TRIGGER "support_ticket_messages_no_truncate"
    BEFORE TRUNCATE ON "support_ticket_messages"
    FOR EACH STATEMENT EXECUTE FUNCTION "support_records_append_only"();
CREATE TRIGGER "support_ticket_events_append_only"
    BEFORE UPDATE OR DELETE ON "support_ticket_events"
    FOR EACH ROW EXECUTE FUNCTION "support_records_append_only"();
CREATE TRIGGER "support_ticket_events_no_truncate"
    BEFORE TRUNCATE ON "support_ticket_events"
    FOR EACH STATEMENT EXECUTE FUNCTION "support_records_append_only"();

-- A ticket is never deleted, what it is about never changes, and a closed one is frozen.
CREATE FUNCTION "support_tickets_guard"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'support tickets are never deleted' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF OLD."status" = 'CLOSED' THEN
        RAISE EXCEPTION 'a closed support ticket does not change' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."id" IS DISTINCT FROM OLD."id"
        OR NEW."number" IS DISTINCT FROM OLD."number"
        OR NEW."requester_id" IS DISTINCT FROM OLD."requester_id"
        OR NEW."requester_app" IS DISTINCT FROM OLD."requester_app"
        OR NEW."opened_by" IS DISTINCT FROM OLD."opened_by"
        OR NEW."market_id" IS DISTINCT FROM OLD."market_id"
        OR NEW."order_id" IS DISTINCT FROM OLD."order_id"
        OR NEW."category" IS DISTINCT FROM OLD."category"
        OR NEW."subject" IS DISTINCT FROM OLD."subject"
        OR NEW."created_at" IS DISTINCT FROM OLD."created_at" THEN
        RAISE EXCEPTION 'the facts of a support ticket never change' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER "support_tickets_guard" BEFORE UPDATE OR DELETE ON "support_tickets"
    FOR EACH ROW EXECUTE FUNCTION "support_tickets_guard"();
CREATE FUNCTION "support_tickets_no_truncate"() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'support tickets are never truncated' USING ERRCODE = 'insufficient_privilege';
END;
$$;
CREATE TRIGGER "support_tickets_no_truncate" BEFORE TRUNCATE ON "support_tickets"
    FOR EACH STATEMENT EXECUTE FUNCTION "support_tickets_no_truncate"();

REVOKE DELETE, TRUNCATE ON "support_tickets" FROM app_runtime;
REVOKE UPDATE, DELETE, TRUNCATE ON "support_ticket_messages", "support_ticket_events" FROM app_runtime;

-- ─── Audit log reading (T-WEB-009) ──────────────────────────────────────────
-- A search by request id alone has no time window, so it must not scan the whole trail. The other
-- filters are served by the existing indexes (checked with EXPLAIN on 60 000 rows).
CREATE INDEX "audit_logs_request_id_idx"
    ON "audit_logs" ("request_id")
    WHERE "request_id" IS NOT NULL;
