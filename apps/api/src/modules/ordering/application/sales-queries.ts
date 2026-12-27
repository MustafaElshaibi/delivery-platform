import { Injectable } from '@nestjs/common';
import { Prisma } from '../../../generated/prisma/client.js';
import type { CalendarPeriod } from '../../../platform/database/calendar-period.js';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import { averageMinor } from '../domain/sales-period.js';

/** How many products are named; the totals still count every order. */
const TOP_PRODUCTS = 10;

/** Whose orders count: a whole market, or some of its branches. */
export interface SalesScope {
  marketId?: string;
  /** Only these branches; an empty list matches nothing. */
  storeIds?: readonly string[];
}

export interface SalesTotals {
  placed: number;
  delivered: number;
  rejected: number;
  unanswered: number;
  cancelled: number;
  notDelivered: number;
  open: number;
  sales: bigint;
  offers: bigint;
  answerSeconds: number | null;
  prepareSeconds: number | null;
}

/** The last revision of order `o` (D-015), or nulls when it stayed as it was placed. */
export const LAST_REVISION = Prisma.sql`
  LEFT JOIN LATERAL (
    SELECT lines, items_subtotal_minor, merchant_discount_minor FROM order_revisions
     WHERE order_id = o.id ORDER BY revision_number DESC LIMIT 1
  ) r ON true`;

/** The goods of the delivered orders `o` after the store's own offers. */
export const SALES = Prisma.sql`
  coalesce(sum(coalesce(r.items_subtotal_minor - r.merchant_discount_minor,
                        o.items_subtotal_minor - o.merchant_discount_minor))
           FILTER (WHERE o.status = 'COMPLETED'), 0)::bigint`;

/**
 * How orders are counted, the same for a branch's own page and for staff.
 *
 * - An order belongs to the day it was placed, so the figures of a period add up: placed =
 *   delivered + rejected + unanswered + cancelled + not delivered + still open. Orders that were
 *   never placed (unpaid online ones) do not count.
 * - **Sales** are the goods of delivered orders as finally agreed (the last revision) after the
 *   store's own offers. A platform code does not lower them. Delivery fees, the commission and
 *   later refunds are not in them: this is a business figure, not a statement.
 *
 * Every method is one query, for a caller to run in one snapshot.
 */
@Injectable()
export class SalesQueries {
  constructor(private readonly prisma: PrismaService) {}

  /** Average times cover the orders that got that far, also the ones that ended badly later. */
  totals(scope: SalesScope, from: Date, to: Date) {
    return this.prisma.$queryRaw<SalesTotals[]>`
      SELECT count(*)::int AS placed,
             (count(*) FILTER (WHERE o.status = 'COMPLETED'))::int AS delivered,
             (count(*) FILTER (WHERE o.status = 'REJECTED'))::int AS rejected,
             (count(*) FILTER (WHERE o.status = 'EXPIRED'))::int AS unanswered,
             (count(*) FILTER (WHERE o.status = 'CANCELLED'))::int AS cancelled,
             (count(*) FILTER (WHERE o.status = 'FULFILLMENT_FAILED'))::int AS "notDelivered",
             (count(*) FILTER (WHERE o.status IN
               ('PLACED', 'ACCEPTED', 'PREPARING', 'READY')))::int AS open,
             ${SALES} AS sales,
             coalesce(sum(coalesce(r.merchant_discount_minor, o.merchant_discount_minor))
                      FILTER (WHERE o.status = 'COMPLETED'), 0)::bigint AS offers,
             round(avg(extract(epoch FROM h.accepted_at - o.placed_at)))::int AS "answerSeconds",
             round(avg(extract(epoch FROM h.ready_at - h.preparing_at)))::int AS "prepareSeconds"
        FROM orders o
        ${LAST_REVISION}
        LEFT JOIN LATERAL (
          SELECT min(created_at) FILTER (WHERE to_status = 'ACCEPTED') AS accepted_at,
                 min(created_at) FILTER (WHERE to_status = 'PREPARING') AS preparing_at,
                 min(created_at) FILTER (WHERE to_status = 'READY') AS ready_at
            FROM order_status_history WHERE order_id = o.id
        ) h ON true
       WHERE ${placedIn(scope, from, to)}`;
  }

  /** Every calendar day of the period, oldest first, also the days without an order. */
  byDay(scope: SalesScope, b: CalendarPeriod) {
    return this.prisma.$queryRaw<
      { date: string; placed: number; delivered: number; sales: bigint }[]
    >`
      SELECT to_char(d.day, 'YYYY-MM-DD') AS date, coalesce(s.placed, 0) AS placed,
             coalesce(s.delivered, 0) AS delivered, coalesce(s.sales, 0)::bigint AS sales
        FROM (SELECT (${b.start}::timestamptz AT TIME ZONE ${b.timezone})::date + n AS day
                FROM generate_series(0, ${b.days - 1}::int) AS n) d
        LEFT JOIN (
          SELECT (o.placed_at AT TIME ZONE ${b.timezone})::date AS day, count(*)::int AS placed,
                 (count(*) FILTER (WHERE o.status = 'COMPLETED'))::int AS delivered,
                 ${SALES} AS sales
            FROM orders o
            ${LAST_REVISION}
           WHERE ${placedIn(scope, b.start, b.end)}
           GROUP BY 1
        ) s ON s.day = d.day
       ORDER BY d.day`;
  }

  /** Orders placed by hour of the day, all 24 of them, on that clock. */
  byHour(scope: SalesScope, b: CalendarPeriod) {
    return this.prisma.$queryRaw<{ hour: number; placed: number }[]>`
      SELECT h.hour, coalesce(s.placed, 0) AS placed
        FROM generate_series(0, 23) AS h(hour)
        LEFT JOIN (
          SELECT extract(hour FROM o.placed_at AT TIME ZONE ${b.timezone})::int AS hour,
                 count(*)::int AS placed
            FROM orders o
           WHERE ${placedIn(scope, b.start, b.end)}
           GROUP BY 1
        ) s ON s.hour = h.hour
       ORDER BY h.hour`;
  }

  /**
   * The products most sold in delivered orders. A renamed product keeps one line, under the name
   * of its latest order. A line missing from the last revision was taken out of the order.
   */
  products(scope: SalesScope, b: CalendarPeriod) {
    return this.prisma.$queryRaw<
      {
        storeId: string;
        name: string;
        nameAr: string | null;
        quantity: number;
        sales: bigint;
      }[]
    >`
      SELECT l.store_id::text AS "storeId",
             (array_agg(l.name ORDER BY l.placed_at DESC))[1] AS name,
             (array_agg(l.name_ar ORDER BY l.placed_at DESC))[1] AS "nameAr",
             sum(l.quantity)::int AS quantity,
             sum(l.total - l.offer)::bigint AS sales
        FROM (
          SELECT coalesce(i.product_id::text, i.product_name) AS product, o.store_id,
                 o.placed_at,
                 i.product_name AS name, i.product_name_ar AS name_ar,
                 CASE WHEN r.lines IS NULL THEN i.quantity
                      ELSE coalesce((e.line->>'quantity')::int, 0) END AS quantity,
                 CASE WHEN r.lines IS NULL THEN i.line_total_minor
                      ELSE coalesce((e.line->>'lineTotalMinor')::bigint, 0) END AS total,
                 -- A line's share of a discount lowers the sale only when the store gave it.
                 CASE WHEN coalesce(r.merchant_discount_minor, o.merchant_discount_minor) = 0
                      THEN 0
                      WHEN r.lines IS NULL THEN i.discount_share_minor
                      ELSE coalesce((e.line->>'discountShareMinor')::bigint, 0) END AS offer
            FROM orders o
            JOIN order_items i ON i.order_id = o.id
            ${LAST_REVISION}
            LEFT JOIN LATERAL (
              SELECT line FROM jsonb_array_elements(r.lines) AS line
               WHERE line->>'orderItemId' = i.id::text LIMIT 1
            ) e ON true
           WHERE ${placedIn(scope, b.start, b.end)} AND o.status = 'COMPLETED'
        ) l
       WHERE l.quantity > 0
       GROUP BY l.store_id, l.product
       ORDER BY quantity DESC, sales DESC, name, l.store_id
       LIMIT ${TOP_PRODUCTS}`;
  }

  /** Why orders ended without a delivery, most frequent first. */
  closures(scope: SalesScope, from: Date, to: Date) {
    return this.prisma.$queryRaw<{ status: ClosedStatus; reason: string; count: number }[]>`
      SELECT o.status::text AS status, coalesce(o.closed_reason, 'OTHER') AS reason,
             count(*)::int AS count
        FROM orders o
       WHERE ${placedIn(scope, from, to)}
         AND o.status IN ('REJECTED', 'EXPIRED', 'CANCELLED', 'FULFILLMENT_FAILED')
       GROUP BY 1, 2
       ORDER BY count DESC, status, reason`;
  }
}

export type ClosedStatus = 'REJECTED' | 'EXPIRED' | 'CANCELLED' | 'FULFILLMENT_FAILED';

/** The orders `o` of the scope placed from `from` until before `to`. */
export function placedIn(scope: SalesScope, from: Date, to: Date): Prisma.Sql {
  return Prisma.sql`${inScope(scope, 'o')}
    AND o.placed_at >= ${from}::timestamptz AND o.placed_at < ${to}::timestamptz`;
}

/** The scope as a condition on the orders under `alias`. */
export function inScope(scope: SalesScope, alias: 'o' | 'e'): Prisma.Sql {
  const column = (name: string) => Prisma.raw(`${alias}.${name}`);
  const parts: Prisma.Sql[] = [];
  if (scope.marketId) parts.push(Prisma.sql`${column('market_id')} = ${scope.marketId}::uuid`);
  if (scope.storeIds) {
    parts.push(Prisma.sql`${column('store_id')} = ANY(${[...scope.storeIds]}::uuid[])`);
  }
  if (parts.length === 0) throw new Error('A sales scope needs a market or branches');
  return Prisma.join(parts, ' AND ');
}

export function totalsView({ sales, offers, ...counts }: SalesTotals) {
  return {
    ...counts,
    salesMinor: sales.toString(),
    averageOrderMinor: averageMinor(sales, counts.delivered)?.toString() ?? null,
    ownOffersMinor: offers.toString(),
  };
}

/** An amount as the API writes it. */
export function withSalesMinor<T extends { sales: bigint }>({ sales, ...rest }: T) {
  return { ...rest, salesMinor: sales.toString() };
}
