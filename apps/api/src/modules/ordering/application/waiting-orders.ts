import type {
  PrismaService,
  TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { Prisma } from '../../../generated/prisma/client.js';

export interface WaitingOrderRow {
  id: string;
  orderNumber: number;
  storeId: string;
  marketId: string;
  placedAt: Date;
  /** By the database clock; positive (an order past its deadline no longer waits). */
  secondsToAccept: number;
  /** Seconds until the saved reminder time; 0 once it has passed. */
  secondsToReminder: number;
  /** Set for an order for a later time (T-ORDER-011). */
  windowStart: Date | null;
  windowEnd: Date | null;
  windowTimeZone: string | null;
  travelAllowanceMinutes: number | null;
  prepTimeMinutes: number;
}

/** PLACED, deadline not passed, no amendment waiting for the customer (D-120). */
const WAITING = Prisma.sql`o.status = 'PLACED' AND o.acceptance_deadline > now()
       AND NOT EXISTS (SELECT 1 FROM order_amendments a
                        WHERE a.order_id = o.id AND a.status = 'PENDING')`;

/** How many orders [waitingOrders] would list for staff, and how many are past their reminder. */
export async function waitingOrderCount(
  db: PrismaService | TransactionClient,
): Promise<{ count: number; urgent: number }> {
  const rows = await db.$queryRaw<{ count: number; urgent: number }[]>`
    SELECT count(*)::int AS count,
           (count(*) FILTER (WHERE coalesce(o.reminder_at, o.acceptance_deadline) <= now()))::int
             AS urgent
      FROM orders o
     WHERE ${WAITING}`;
  return rows[0]!;
}

/**
 * The orders waiting for their store's answer (PLACED, deadline not passed, no amendment waiting
 * for the customer, D-120): those past their reminder time first, then by the earliest deadline.
 * [storeIds] limits the read to branches the caller was checked for; null means every branch and
 * is only for staff with `orders.read`.
 */
export function waitingOrders(
  db: PrismaService | TransactionClient,
  storeIds: string[] | null,
  limit: number,
): Promise<WaitingOrderRow[]> {
  return db.$queryRaw<WaitingOrderRow[]>`
    SELECT o.id::text AS id, o.order_number AS "orderNumber", o.store_id::text AS "storeId",
           o.market_id::text AS "marketId", o.placed_at AS "placedAt",
           floor(extract(epoch FROM o.acceptance_deadline - now()))::int AS "secondsToAccept",
           greatest(0, ceil(extract(epoch FROM coalesce(o.reminder_at, o.acceptance_deadline)
                                                - now())))::int AS "secondsToReminder",
           o.window_start AS "windowStart", o.window_end AS "windowEnd",
           o.window_time_zone AS "windowTimeZone",
           o.travel_allowance_minutes AS "travelAllowanceMinutes",
           o.prep_time_minutes AS "prepTimeMinutes"
      FROM orders o
     WHERE ${WAITING}
       AND (${storeIds === null} OR o.store_id = ANY(${storeIds ?? []}::uuid[]))
     ORDER BY (o.reminder_at <= now()) DESC NULLS LAST, o.acceptance_deadline, o.id
     LIMIT ${limit}`;
}
