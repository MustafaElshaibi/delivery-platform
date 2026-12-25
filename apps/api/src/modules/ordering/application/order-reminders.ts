import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import { OutboxWriter } from '../../../platform/messaging/outbox.writer.js';
import { ORDER_REMINDER_DUE } from '../domain/order-reminder.js';

/**
 * The reminder to the store about an order it has not answered (T-ORDER-016, D-006): once per
 * order, when the `reminder_at` saved on it has passed. "Waiting for the store" is PLACED, before
 * the acceptance deadline, with no amendment waiting for the customer (D-120). The database clock
 * decides; the delayed job and the sweep only ask.
 */
@Injectable()
export class OrderReminders {
  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: OutboxWriter,
  ) {}

  /**
   * Records the reminder and its outbox event together, if it is due and not yet recorded. The
   * order row is locked first, so an answer arriving at the same moment either wins (nothing is
   * sent) or comes after the reminder; a second worker finds the row and does nothing.
   */
  async remindOne(orderId: string): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<{ storeId: string; version: number }[]>`
        SELECT store_id AS "storeId", version
          FROM orders
         WHERE id = ${orderId}::uuid AND status = 'PLACED'
           FOR UPDATE`;
      const order = locked[0];
      if (!order) return false;
      // A new statement after the lock: it sees what committed while this one waited, and
      // clock_timestamp() is the time now rather than when the transaction began.
      const inserted = await tx.$queryRaw<{ acceptanceDeadline: Date }[]>`
        WITH due AS (
          SELECT o.id, o.acceptance_deadline
            FROM orders o
           WHERE o.id = ${orderId}::uuid
             AND o.reminder_at <= clock_timestamp()
             AND o.acceptance_deadline > clock_timestamp()
             AND NOT EXISTS (SELECT 1 FROM order_amendments a
                              WHERE a.order_id = o.id AND a.status = 'PENDING')
        ), sent AS (
          INSERT INTO order_reminders (order_id, reminded_at)
          SELECT id, clock_timestamp() FROM due
          ON CONFLICT (order_id) DO NOTHING
          RETURNING order_id
        )
        SELECT due.acceptance_deadline AS "acceptanceDeadline"
          FROM due JOIN sent ON sent.order_id = due.id`;
      const row = inserted[0];
      if (!row) return false;
      await this.outbox.append(tx, {
        eventType: ORDER_REMINDER_DUE,
        aggregateType: 'order',
        aggregateId: orderId,
        aggregateVersion: BigInt(order.version),
        payload: {
          orderId,
          storeId: order.storeId,
          acceptanceDeadline: row.acceptanceDeadline.toISOString(),
        },
      });
      return true;
    });
  }

  /** Sweeper (safety net, ~30 s): every due reminder that no job sent, most urgent first. */
  async remindDue(limit = 100): Promise<number> {
    const due = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT o.id::text AS id
        FROM orders o
       WHERE o.status = 'PLACED' AND o.reminder_at <= now() AND o.acceptance_deadline > now()
         AND NOT EXISTS (SELECT 1 FROM order_reminders r WHERE r.order_id = o.id)
         AND NOT EXISTS (SELECT 1 FROM order_amendments a
                          WHERE a.order_id = o.id AND a.status = 'PENDING')
       ORDER BY o.acceptance_deadline
       LIMIT ${limit}`;
    let sent = 0;
    for (const { id } of due) {
      if (await this.remindOne(id)) sent += 1;
    }
    return sent;
  }
}
