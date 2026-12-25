-- T-ORDER-016 (D-006, D-116): the one reminder to a store about an order it has not answered.
-- The row is the proof that it was sent: it is written with the outbox event, in one transaction,
-- so two workers, a retried job or a restart cannot send it twice.

-- CreateTable
CREATE TABLE "order_reminders" (
    "order_id" UUID NOT NULL,
    "reminded_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "order_reminders_pkey" PRIMARY KEY ("order_id")
);

-- AddForeignKey
ALTER TABLE "order_reminders" ADD CONSTRAINT "order_reminders_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- The sweep looks only at orders still waiting for their store.
CREATE INDEX "orders_waiting_reminder_idx" ON "orders" ("reminder_at") WHERE "status" = 'PLACED';

-- A sent reminder is never changed or taken back.
REVOKE UPDATE, DELETE, TRUNCATE ON "order_reminders" FROM app_runtime;
