import type {
  PrismaService,
  TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { Prisma } from '../../../generated/prisma/client.js';
import type { OrderStatus } from '../domain/order-state.js';

export interface LateOrderRow {
  id: string;
  orderNumber: number;
  status: OrderStatus;
  storeId: string;
  /** The end of the arrival time the customer was shown. */
  latest: Date;
  minutesLate: number;
}

/**
 * Open orders past the arrival time their customer was shown (D-175), by the database clock. The
 * same rule as `orderArrival`: counted from the latest change to ACCEPTED, never for an order
 * for a later time. Only these statuses are open after an acceptance, and naming them lets the
 * status index skip every ended order.
 */
const LATE = Prisma.sql`
      FROM orders o
     CROSS JOIN LATERAL (
       SELECT h.created_at + make_interval(mins => o.arrival_to_minutes) AS latest
         FROM order_status_history h
        WHERE h.order_id = o.id AND h.to_status = 'ACCEPTED'
        ORDER BY h.created_at DESC
        LIMIT 1
     ) a
     WHERE o.status IN ('ACCEPTED', 'PREPARING', 'READY')
       AND o.window_start IS NULL AND o.arrival_to_minutes IS NOT NULL
       AND a.latest < now()`;

export async function lateOrderCount(db: PrismaService | TransactionClient): Promise<number> {
  const rows = await db.$queryRaw<{ count: number }[]>`SELECT count(*)::int AS count ${LATE}`;
  return rows[0]!.count;
}

/** The most late first. Only for staff with `orders.read`: it reads every branch. */
export function lateOrders(
  db: PrismaService | TransactionClient,
  limit: number,
): Promise<LateOrderRow[]> {
  return db.$queryRaw<LateOrderRow[]>`
    SELECT o.id::text AS id, o.order_number AS "orderNumber", o.status::text AS status,
           o.store_id::text AS "storeId", a.latest,
           ceil(extract(epoch FROM now() - a.latest) / 60)::int AS "minutesLate"
    ${LATE}
     ORDER BY a.latest, o.id
     LIMIT ${limit}`;
}
