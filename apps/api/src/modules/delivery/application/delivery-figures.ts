import { Injectable } from '@nestjs/common';
import { Prisma } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../../platform/database/prisma.service.js';

/** The couriers with most deliveries that are listed by name. */
const COURIERS = 50;

/** Whose deliveries count: a market, or some of its branches. */
export interface DeliveryScope {
  marketId: string;
  storeIds?: readonly string[];
}

export interface DeliveryTotals {
  deliveries: number;
  delivered: number;
  /** Not handed to the customer, whether or not the goods went back. */
  failed: number;
  cancelled: number;
  open: number;
  /** No courier took it in time, so staff were asked to help. */
  escalated: number;
  offers: number;
  accepted: number;
  /** From the start of the search until a courier had it. */
  searchCount: number;
  searchMedianSeconds: number | null;
  searchP90Seconds: number | null;
  /** The courier at the store, waiting for the goods. */
  storeWaitCount: number;
  storeWaitMedianSeconds: number | null;
  storeWaitP90Seconds: number | null;
  /** From picking up to the customer's door. */
  rideCount: number;
  rideMedianSeconds: number | null;
  rideP90Seconds: number | null;
}

export interface CourierFigures {
  courierId: string;
  delivered: number;
  failed: number;
  offers: number;
  accepted: number;
  declined: number;
  /** The offer ran out without an answer. */
  unanswered: number;
  rideMedianSeconds: number | null;
}

/** The moments of delivery `d`. A delivery given to another courier counts its last hand-overs. */
const MOMENTS = Prisma.sql`
  LEFT JOIN LATERAL (
    SELECT min(created_at) FILTER (WHERE to_status = 'SEARCHING') AS searching_at,
           max(created_at) FILTER (WHERE to_status = 'ASSIGNED') AS assigned_at,
           max(created_at) FILTER (WHERE to_status = 'AT_STORE') AS at_store_at,
           min(created_at) FILTER (WHERE to_status = 'PICKED_UP') AS picked_up_at,
           min(created_at) FILTER (WHERE to_status = 'DELIVERED') AS delivered_at
      FROM delivery_status_history WHERE delivery_id = d.id
  ) h ON true`;

/** Count, median and ninth decile of a duration in seconds, under the names of DeliveryTotals. */
function duration(name: 'search' | 'storeWait' | 'ride', from: string, to: string): Prisma.Sql {
  const seconds = Prisma.raw(`extract(epoch FROM h.${to} - h.${from})`);
  const as = (suffix: string) => Prisma.raw(`"${name}${suffix}"`);
  return Prisma.sql`count(${seconds})::int AS ${as('Count')},
    round(percentile_cont(0.5) WITHIN GROUP (ORDER BY ${seconds}))::int AS ${as('MedianSeconds')},
    round(percentile_cont(0.9) WITHIN GROUP (ORDER BY ${seconds}))::int AS ${as('P90Seconds')}`;
}

/**
 * How deliveries went, for staff (T-WEB-020). Read only: no money, no places, no customer data.
 * A delivery belongs to the moment it was created, which is when the store accepted the order.
 */
@Injectable()
export class DeliveryFigures {
  constructor(private readonly prisma: PrismaService) {}

  async totals(scope: DeliveryScope, from: Date, to: Date): Promise<DeliveryTotals> {
    const [row] = await this.prisma.$queryRaw<DeliveryTotals[]>`
      SELECT count(*)::int AS deliveries,
             (count(*) FILTER (WHERE d.status = 'DELIVERED'))::int AS delivered,
             (count(*) FILTER (WHERE d.status IN ('FAILED', 'RETURNED')))::int AS failed,
             (count(*) FILTER (WHERE d.status = 'CANCELLED'))::int AS cancelled,
             (count(*) FILTER (WHERE d.status NOT IN
               ('DELIVERED', 'FAILED', 'RETURNED', 'CANCELLED')))::int AS open,
             count(d.escalated_at)::int AS escalated,
             coalesce(sum(f.offers), 0)::int AS offers,
             coalesce(sum(f.accepted), 0)::int AS accepted,
             ${duration('search', 'searching_at', 'assigned_at')},
             ${duration('storeWait', 'at_store_at', 'picked_up_at')},
             ${duration('ride', 'picked_up_at', 'delivered_at')}
        FROM deliveries d
        ${MOMENTS}
        LEFT JOIN LATERAL (
          SELECT count(*) AS offers, count(*) FILTER (WHERE status = 'ACCEPTED') AS accepted
            FROM delivery_offers WHERE delivery_id = d.id
        ) f ON true
       WHERE ${createdIn(scope, from, to)}`;
    return row!;
  }

  /** Each courier who had an offer or carried a delivery in the period, most deliveries first. */
  async couriers(
    scope: DeliveryScope,
    from: Date,
    to: Date,
  ): Promise<{ total: number; items: CourierFigures[] }> {
    const rows = await this.prisma.$queryRaw<(CourierFigures & { total: number })[]>`
      WITH d AS (SELECT d.id, d.courier_id, d.status FROM deliveries d
                  WHERE ${createdIn(scope, from, to)}),
      carried AS (
        SELECT d.courier_id, (count(*) FILTER (WHERE d.status = 'DELIVERED'))::int AS delivered,
               (count(*) FILTER (WHERE d.status IN ('FAILED', 'RETURNED')))::int AS failed,
               round(percentile_cont(0.5) WITHIN GROUP
                 (ORDER BY extract(epoch FROM h.delivered_at - h.picked_up_at)))::int AS ride
          FROM d ${MOMENTS}
         WHERE d.courier_id IS NOT NULL GROUP BY d.courier_id
      ), offered AS (
        SELECT f.courier_id, count(*)::int AS offers,
               (count(*) FILTER (WHERE f.status = 'ACCEPTED'))::int AS accepted,
               (count(*) FILTER (WHERE f.status = 'DECLINED'))::int AS declined,
               (count(*) FILTER (WHERE f.status = 'EXPIRED'))::int AS unanswered
          FROM d JOIN delivery_offers f ON f.delivery_id = d.id GROUP BY f.courier_id
      )
      SELECT courier_id::text AS "courierId", coalesce(c.delivered, 0) AS delivered,
             coalesce(c.failed, 0) AS failed, coalesce(o.offers, 0) AS offers,
             coalesce(o.accepted, 0) AS accepted, coalesce(o.declined, 0) AS declined,
             coalesce(o.unanswered, 0) AS unanswered, c.ride AS "rideMedianSeconds",
             (count(*) OVER ())::int AS total
        FROM carried c FULL JOIN offered o USING (courier_id)
       ORDER BY delivered DESC, offers DESC, courier_id
       LIMIT ${COURIERS}`;
    return { total: rows[0]?.total ?? 0, items: rows.map(({ total: _total, ...row }) => row) };
  }
}

function createdIn(scope: DeliveryScope, from: Date, to: Date): Prisma.Sql {
  const branches = scope.storeIds
    ? Prisma.sql`AND d.store_id = ANY(${[...scope.storeIds]}::uuid[])`
    : Prisma.empty;
  return Prisma.sql`d.market_id = ${scope.marketId}::uuid ${branches}
    AND d.created_at >= ${from}::timestamptz AND d.created_at < ${to}::timestamptz`;
}
