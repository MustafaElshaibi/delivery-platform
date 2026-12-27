import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import type { OrderStatus } from '../domain/order-state.js';

/** The orders placed on one calendar day of a market, by how they stand now. */
export interface OrderDay {
  /** `YYYY-MM-DD` on the market's clock. */
  date: string;
  placed: number;
  completed: number;
  /** Rejected, expired, cancelled or not delivered. */
  unsuccessful: number;
}

export interface MarketOrderFigures {
  /** Placed and not finished yet, whatever the day. */
  open: number;
  /** Oldest first; the last one is today. */
  days: OrderDay[];
}

const OPEN: OrderStatus[] = ['PLACED', 'ACCEPTED', 'PREPARING', 'READY'];

/** Read-only order counts for the staff overview (T-WEB-018). No amounts and no customer data. */
@Injectable()
export class OrderFigures {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Every market of `zones` with its last [days] calendar days, today included. An order belongs
   * to the day it was placed, so the figures of one day add up: placed = completed +
   * unsuccessful + still open. Orders that were never placed (unpaid online ones) do not count.
   */
  async byMarket(
    zones: readonly { marketId: string; timezone: string }[],
    days: number,
  ): Promise<Map<string, MarketOrderFigures>> {
    const ids = zones.map((z) => z.marketId);
    const rows = await this.prisma.$queryRaw<(OrderDay & { marketId: string })[]>`
      WITH z AS (
        SELECT * FROM unnest(${ids}::uuid[], ${zones.map((z) => z.timezone)}::text[])
                      AS t(market_id, tz)
      ), d AS (
        SELECT z.market_id, z.tz, (now() AT TIME ZONE z.tz)::date - n AS day
          FROM z CROSS JOIN generate_series(0, ${days - 1}::int) AS n
      )
      SELECT d.market_id::text AS "marketId", to_char(d.day, 'YYYY-MM-DD') AS date,
             count(o.id)::int AS placed,
             (count(o.id) FILTER (WHERE o.status = 'COMPLETED'))::int AS completed,
             (count(o.id) FILTER (WHERE o.status IN
               ('REJECTED', 'EXPIRED', 'CANCELLED', 'FULFILLMENT_FAILED')))::int AS unsuccessful
        FROM d
        LEFT JOIN orders o
          ON o.market_id = d.market_id
         AND o.placed_at >= d.day::timestamp AT TIME ZONE d.tz
         AND o.placed_at < (d.day + 1)::timestamp AT TIME ZONE d.tz
       GROUP BY d.market_id, d.day
       ORDER BY d.market_id, d.day`;
    const open = await this.prisma.order.groupBy({
      by: ['marketId'],
      where: { marketId: { in: ids }, status: { in: OPEN }, placedAt: { not: null } },
      _count: { _all: true },
    });
    const openOf = new Map(open.map((r) => [r.marketId, r._count._all]));
    const figures = new Map<string, MarketOrderFigures>(
      ids.map((id) => [id, { open: openOf.get(id) ?? 0, days: [] }]),
    );
    for (const { marketId, ...day } of rows) figures.get(marketId)?.days.push(day);
    return figures;
  }
}
