-- Per-account hourly quotas count the account's own recent rows (ASVS 2.4.1).
-- Orders and stored files already have an index that starts with the account.

-- CreateIndex
CREATE INDEX "support_tickets_opened_by_created_at_idx" ON "support_tickets"("opened_by", "created_at");

-- CreateIndex
CREATE INDEX "support_ticket_messages_author_id_created_at_idx" ON "support_ticket_messages"("author_id", "created_at");
