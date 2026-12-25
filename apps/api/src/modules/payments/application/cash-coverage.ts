import type { TransactionClient } from '../../../platform/database/prisma.service.js';
import type { OpenCollection } from '../domain/cash-hand-in.js';

/** A collected platform cash payment of one courier, with what nothing covers yet. */
export interface OpenCashOrder extends OpenCollection {
  orderId: string;
  collectedMinor: bigint;
  collectedAt: Date;
}

/**
 * What a courier has not handed in (or been declared short) yet in one market, order by order,
 * oldest first. Their sum is the cash in hand of `PaymentsService.cashSummary`.
 */
export async function openCashOrders(
  db: TransactionClient,
  courierId: string,
  marketId: string,
): Promise<OpenCashOrder[]> {
  const rows = await db.$queryRaw<
    {
      paymentId: string;
      orderId: string;
      collectedMinor: bigint;
      openMinor: bigint;
      collectedAt: Date;
    }[]
  >`
    SELECT p.id AS "paymentId", p.order_id AS "orderId", p.collected_minor AS "collectedMinor",
           (p.collected_minor - COALESCE(SUM(c.amount_minor), 0))::bigint AS "openMinor",
           p.collected_at AS "collectedAt"
      FROM payments p
      LEFT JOIN courier_cash_coverage c ON c.payment_id = p.id
     WHERE p.collected_by = ${courierId}::uuid AND p.market_id = ${marketId}::uuid
       AND p.method = 'CASH' AND p.status = 'COLLECTED' AND p.cash_custody = 'PLATFORM'
     GROUP BY p.id
    HAVING p.collected_minor > COALESCE(SUM(c.amount_minor), 0)
     ORDER BY p.collected_at, p.id`;
  return rows;
}
