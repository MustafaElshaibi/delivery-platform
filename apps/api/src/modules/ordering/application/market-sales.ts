import { Injectable } from '@nestjs/common';
import type { CalendarPeriod } from '../../../platform/database/calendar-period.js';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import {
  inScope,
  LAST_REVISION,
  placedIn,
  SALES,
  SalesQueries,
  type SalesScope,
  totalsView,
  withSalesMinor,
} from './sales-queries.js';

/** How many branches each list names. */
const TOP_STORES = 10;

/** How long something took: the middle case, and what nine of ten stayed within. */
export interface DurationFigures {
  /** How many were measured. */
  count: number;
  medianSeconds: number | null;
  p90Seconds: number | null;
}

interface StoreRow {
  storeId: string;
  placed: number;
  delivered: number;
  lost: number;
  sales: bigint;
}

interface CustomerFigures {
  total: number;
  new: number;
  returning: number;
  repeat: number;
}

/**
 * The sales of a market, or of some of its branches, for staff (T-WEB-020). Read only, no
 * customer data. The caller checks the permission and names the branches.
 */
@Injectable()
export class MarketSales {
  constructor(
    private readonly prisma: PrismaService,
    private readonly queries: SalesQueries,
  ) {}

  async figures(scope: SalesScope, p: CalendarPeriod) {
    // One snapshot for every query, so an order that moves meanwhile cannot make them disagree.
    const read = await this.prisma.$transaction(
      [
        this.queries.totals(scope, p.start, p.end),
        this.queries.totals(scope, p.previousStart, p.previousEnd),
        this.queries.byDay(scope, p),
        this.queries.byHour(scope, p),
        this.queries.products(scope, p),
        this.queries.closures(scope, p.start, p.end),
        this.stores(scope, p),
        this.customers(scope, p.start, p.end),
        this.customers(scope, p.previousStart, p.previousEnd),
      ],
      { isolationLevel: 'RepeatableRead' },
    );
    const [[current], [previous], byDay, byHour, products, closures, stores, [now], [before]] =
      read;
    return {
      current: totalsView(current!),
      previous: totalsView(previous!),
      byDay: byDay.map(withSalesMinor),
      byHour,
      products: products.map(withSalesMinor),
      closures,
      bestStores: stores
        .filter((s) => s.delivered > 0)
        .sort((a, b) => compare(b.sales, a.sales) || b.delivered - a.delivered)
        .slice(0, TOP_STORES)
        .map(withSalesMinor),
      lostStores: stores
        .filter((s) => s.lost > 0)
        .sort((a, b) => b.lost - a.lost || b.lost / b.placed - a.lost / a.placed)
        .slice(0, TOP_STORES)
        .map(withSalesMinor),
      customers: { current: now!, previous: before! },
    };
  }

  /**
   * From placing to the customer's door. Orders for a later time are left out: they wait on
   * purpose.
   */
  async doorToDoor(scope: SalesScope, from: Date, to: Date): Promise<DurationFigures> {
    const [row] = await this.prisma.$queryRaw<DurationFigures[]>`
      SELECT count(s)::int AS count,
             round(percentile_cont(0.5) WITHIN GROUP (ORDER BY s))::int AS "medianSeconds",
             round(percentile_cont(0.9) WITHIN GROUP (ORDER BY s))::int AS "p90Seconds"
        FROM (SELECT extract(epoch FROM o.closed_at - o.placed_at) AS s
                FROM orders o
               WHERE ${placedIn(scope, from, to)} AND o.status = 'COMPLETED'
                 AND o.window_start IS NULL) t`;
    return row!;
  }

  /** Every branch with an order in the period. Lost = the store said no or did not answer. */
  private stores(scope: SalesScope, p: CalendarPeriod) {
    return this.prisma.$queryRaw<StoreRow[]>`
      SELECT o.store_id::text AS "storeId", count(*)::int AS placed,
             (count(*) FILTER (WHERE o.status = 'COMPLETED'))::int AS delivered,
             (count(*) FILTER (WHERE o.status IN ('REJECTED', 'EXPIRED')))::int AS lost,
             ${SALES} AS sales
        FROM orders o
        ${LAST_REVISION}
       WHERE ${placedIn(scope, p.start, p.end)}
       GROUP BY o.store_id
       ORDER BY o.store_id`;
  }

  /**
   * Customers who placed an order in the period. New: their first order in this scope falls in
   * it; the others are returning. Repeat: more than one order in the period.
   */
  private customers(scope: SalesScope, from: Date, to: Date) {
    return this.prisma.$queryRaw<CustomerFigures[]>`
      SELECT count(*)::int AS total,
             (count(*) FILTER (WHERE NOT known))::int AS new,
             (count(*) FILTER (WHERE known))::int AS returning,
             (count(*) FILTER (WHERE orders > 1))::int AS repeat
        FROM (SELECT c.orders,
                     EXISTS (SELECT 1 FROM orders e
                              WHERE e.customer_id = c.customer_id AND ${inScope(scope, 'e')}
                                AND e.placed_at < ${from}::timestamptz) AS known
                FROM (SELECT o.customer_id, count(*) AS orders FROM orders o
                       WHERE ${placedIn(scope, from, to)}
                       GROUP BY o.customer_id) c) t`;
  }
}

const compare = (a: bigint, b: bigint) => (a < b ? -1 : a > b ? 1 : 0);
