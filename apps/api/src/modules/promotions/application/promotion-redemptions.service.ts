import { Injectable } from '@nestjs/common';
import type { TransactionClient } from '../../../platform/database/prisma.service.js';

/**
 * The budget of a promotion (ADR-0048). Every call runs inside the caller's order transaction,
 * which already holds the order row; the promotion row is always locked last. The counters and
 * the budget CHECK are kept by database triggers.
 */
@Injectable()
export class PromotionRedemptions {
  /**
   * Reserves the discount of a new order. False when the promotion is no longer running, the
   * customer has used it up or the budget cannot cover the whole amount.
   */
  async reserve(
    tx: TransactionClient,
    input: {
      promotionId: string;
      orderId: string;
      storeId: string;
      customerId: string;
      amountMinor: bigint;
    },
  ): Promise<boolean> {
    // NO KEY UPDATE: the order rows that reference the promotion do not block on this lock.
    const [row] = await tx.$queryRaw<
      {
        running: boolean;
        left: bigint | null;
        perCustomerLimit: number | null;
      }[]
    >`
      SELECT (status = 'ACTIVE' AND starts_at <= clock_timestamp() AND ends_at > clock_timestamp())
               AS running,
             budget_minor - reserved_minor - spent_minor AS "left",
             per_customer_limit AS "perCustomerLimit"
        FROM promotions WHERE id = ${input.promotionId}::uuid FOR NO KEY UPDATE`;
    if (!row?.running) return false;
    if (row.left !== null && input.amountMinor > row.left) return false;
    if (row.perCustomerLimit !== null) {
      const uses = await tx.promotionRedemption.count({
        where: {
          promotionId: input.promotionId,
          customerId: input.customerId,
          status: { in: ['RESERVED', 'SPENT'] },
        },
      });
      if (uses >= row.perCustomerLimit) return false;
    }
    await tx.promotionRedemption.create({ data: input });
    return true;
  }

  /** A revision removed items: the reservation falls to the new discount. */
  async reduce(tx: TransactionClient, orderId: string, amountMinor: bigint): Promise<void> {
    await tx.promotionRedemption.updateMany({
      where: { orderId, status: 'RESERVED', amountMinor: { gt: amountMinor } },
      data: { amountMinor },
    });
  }

  /** The order completed. A repeat changes nothing. */
  async spend(tx: TransactionClient, orderId: string): Promise<void> {
    await this.settle(tx, orderId, 'SPENT');
  }

  /** The order ended without completing: budget and the customer's use come back, once. */
  async release(tx: TransactionClient, orderId: string): Promise<void> {
    await this.settle(tx, orderId, 'RELEASED');
  }

  private async settle(
    tx: TransactionClient,
    orderId: string,
    status: 'SPENT' | 'RELEASED',
  ): Promise<void> {
    await tx.promotionRedemption.updateMany({
      where: { orderId, status: 'RESERVED' },
      data: { status, settledAt: new Date() },
    });
  }
}
