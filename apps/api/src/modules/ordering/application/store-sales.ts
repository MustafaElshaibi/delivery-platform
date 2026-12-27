import { Injectable } from '@nestjs/common';
import { Prisma } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import {
  MembershipAccess,
  type MemberPrincipal,
  StoreService,
} from '../../merchants/merchants.public.js';
import { averageMinor, type SalesPeriod } from '../domain/sales-period.js';

/** How many products the page names; the totals still count every order. */
const TOP_PRODUCTS = 10;

interface Bounds {
  start: Date;
  /** The moment of asking: the period ends now, not at midnight. */
  end: Date;
  previousStart: Date;
  previousEnd: Date;
}

interface Totals {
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
const LAST_REVISION = Prisma.sql`
  LEFT JOIN LATERAL (
    SELECT lines, items_subtotal_minor, merchant_discount_minor FROM order_revisions
     WHERE order_id = o.id ORDER BY revision_number DESC LIMIT 1
  ) r ON true`;

/** The goods of the delivered orders `o` after the store's own offers. */
const SALES = Prisma.sql`
  coalesce(sum(coalesce(r.items_subtotal_minor - r.merchant_discount_minor,
                        o.items_subtotal_minor - o.merchant_discount_minor))
           FILTER (WHERE o.status = 'COMPLETED'), 0)::bigint`;

/**
 * The sales of one branch for its owner and managers (T-MERCHANT-011, D-073b). Read only.
 *
 * - An order belongs to the day it was placed, so the figures of a period add up: placed =
 *   delivered + rejected + unanswered + cancelled + not delivered + still open. Orders that were
 *   never placed (unpaid online ones) do not count.
 * - **Sales** are the goods of delivered orders as finally agreed (the last revision) after the
 *   store's own offers. A platform code does not lower them. Delivery fees, the commission and
 *   later refunds are not in them: this is a business figure, not a statement.
 * - The period before has the same number of days and stops at the same time of day, so a day that
 *   has just begun is not compared with a whole one.
 */
@Injectable()
export class StoreSales {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: MembershipAccess,
    private readonly stores: StoreService,
  ) {}

  async forMember(who: MemberPrincipal, storeId: string, days: SalesPeriod) {
    await this.access.forStore(who, storeId, 'sales.view', { write: false });
    const { timezone, currency } = await this.stores.view(storeId);
    const b = await this.bounds(timezone, days);
    // One snapshot for every query, so an order that moves meanwhile cannot make them disagree.
    const read = await this.prisma.$transaction(
      [
        this.totals(storeId, b.start, b.end),
        this.totals(storeId, b.previousStart, b.previousEnd),
        this.byDay(storeId, b, timezone, days),
        this.byHour(storeId, b, timezone),
        this.products(storeId, b),
        this.rejections(storeId, b),
      ],
      { isolationLevel: 'RepeatableRead' },
    );
    const [[current], [previous], byDay, byHour, products, rejections] = read;
    return {
      days,
      timezone,
      currency,
      current: totalsView(current!),
      previous: totalsView(previous!),
      byDay: byDay.map(({ sales, ...d }) => ({ ...d, salesMinor: sales.toString() })),
      byHour,
      products: products.map(({ sales, ...p }) => ({ ...p, salesMinor: sales.toString() })),
      rejections,
    };
  }

  /** Whole calendar days of the branch, by the database clock. */
  private async bounds(timeZone: string, days: number): Promise<Bounds> {
    const [row] = await this.prisma.$queryRaw<Bounds[]>`
      SELECT (local::date - ${days - 1}::int)::timestamp AT TIME ZONE ${timeZone} AS start,
             now() AS end,
             (local::date - ${2 * days - 1}::int)::timestamp AT TIME ZONE ${timeZone}
               AS "previousStart",
             (local - make_interval(days => ${days}::int)) AT TIME ZONE ${timeZone}
               AS "previousEnd"
        FROM (SELECT now() AT TIME ZONE ${timeZone} AS local) clock`;
    return row!;
  }

  /** Average times cover the orders that got that far, also the ones that ended badly later. */
  private totals(storeId: string, from: Date, to: Date) {
    return this.prisma.$queryRaw<Totals[]>`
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
       WHERE ${placedIn(storeId, from, to)}`;
  }

  /** Every calendar day of the period, oldest first, also the days without an order. */
  private byDay(storeId: string, b: Bounds, timeZone: string, days: number) {
    return this.prisma.$queryRaw<
      { date: string; placed: number; delivered: number; sales: bigint }[]
    >`
      SELECT to_char(d.day, 'YYYY-MM-DD') AS date, coalesce(s.placed, 0) AS placed,
             coalesce(s.delivered, 0) AS delivered, coalesce(s.sales, 0)::bigint AS sales
        FROM (SELECT (${b.start}::timestamptz AT TIME ZONE ${timeZone})::date + n AS day
                FROM generate_series(0, ${days - 1}::int) AS n) d
        LEFT JOIN (
          SELECT (o.placed_at AT TIME ZONE ${timeZone})::date AS day, count(*)::int AS placed,
                 (count(*) FILTER (WHERE o.status = 'COMPLETED'))::int AS delivered,
                 ${SALES} AS sales
            FROM orders o
            ${LAST_REVISION}
           WHERE ${placedIn(storeId, b.start, b.end)}
           GROUP BY 1
        ) s ON s.day = d.day
       ORDER BY d.day`;
  }

  /** Orders placed by hour of the day, all 24 of them, on the branch's clock. */
  private byHour(storeId: string, b: Bounds, timeZone: string) {
    return this.prisma.$queryRaw<{ hour: number; placed: number }[]>`
      SELECT h.hour, coalesce(s.placed, 0) AS placed
        FROM generate_series(0, 23) AS h(hour)
        LEFT JOIN (
          SELECT extract(hour FROM o.placed_at AT TIME ZONE ${timeZone})::int AS hour,
                 count(*)::int AS placed
            FROM orders o
           WHERE ${placedIn(storeId, b.start, b.end)}
           GROUP BY 1
        ) s ON s.hour = h.hour
       ORDER BY h.hour`;
  }

  /**
   * The products most sold in delivered orders. A renamed product keeps one line, under the name
   * of its latest order. A line missing from the last revision was taken out of the order.
   */
  private products(storeId: string, b: Bounds) {
    return this.prisma.$queryRaw<
      { name: string; nameAr: string | null; quantity: number; sales: bigint }[]
    >`
      SELECT (array_agg(l.name ORDER BY l.placed_at DESC))[1] AS name,
             (array_agg(l.name_ar ORDER BY l.placed_at DESC))[1] AS "nameAr",
             sum(l.quantity)::int AS quantity,
             sum(l.total - l.offer)::bigint AS sales
        FROM (
          SELECT coalesce(i.product_id::text, i.product_name) AS product, o.placed_at,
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
           WHERE ${placedIn(storeId, b.start, b.end)} AND o.status = 'COMPLETED'
        ) l
       WHERE l.quantity > 0
       GROUP BY l.product
       ORDER BY quantity DESC, sales DESC, name
       LIMIT ${TOP_PRODUCTS}`;
  }

  /** Why the store itself said no. Why others cancelled is between them and support. */
  private rejections(storeId: string, b: Bounds) {
    return this.prisma.$queryRaw<{ reason: string; count: number }[]>`
      SELECT coalesce(o.closed_reason, 'OTHER') AS reason, count(*)::int AS count
        FROM orders o
       WHERE ${placedIn(storeId, b.start, b.end)} AND o.status = 'REJECTED'
       GROUP BY 1
       ORDER BY count DESC, reason`;
  }
}

function placedIn(storeId: string, from: Date, to: Date) {
  return Prisma.sql`o.store_id = ${storeId}::uuid
    AND o.placed_at >= ${from}::timestamptz AND o.placed_at <= ${to}::timestamptz`;
}

function totalsView({ sales, offers, ...counts }: Totals) {
  return {
    ...counts,
    salesMinor: sales.toString(),
    averageOrderMinor: averageMinor(sales, counts.delivered)?.toString() ?? null,
    ownOffersMinor: offers.toString(),
  };
}
