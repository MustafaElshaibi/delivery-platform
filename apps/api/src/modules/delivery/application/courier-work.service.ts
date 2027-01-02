import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import { IdempotencyService } from '../../../platform/idempotency/idempotency.service.js';
import { hashRequest } from '../../../platform/idempotency/request-hash.js';
import { MarketQueries } from '../../geo/geo.public.js';
import { MerchantQueries, type WindowView } from '../../merchants/merchants.public.js';
import { AdditionRates, type AdditionTermsView } from './addition-rates.js';
import { CourierAdditionsService } from './courier-additions.service.js';
import { DispatchService } from './dispatch.service.js';
import { type ArrivalDue, FulfilmentRegistry } from './fulfilment-port.js';
import { changeFor } from '../domain/change.js';
import { tripDistance } from './payout-resolver.js';
import { straightLineDistance } from '../../../common/geo/distance.js';

/**
 * What a courier sees of an offer (D-023): before assignment only the store, the straight-line
 * distances (estimates, never road distance), the cash to collect and the time left. No customer
 * name, phone or address. The pay for the delivery is shown before accepting (D-011) and is
 * exactly what the assignment will carry.
 */
export interface OfferView {
  offerId: string;
  deliveryId: string;
  storeName: string;
  pickup: { lat: number; lng: number };
  distanceToStoreM: number;
  /** Straight-line store → drop-off distance, in metres. */
  tripDistanceM: number;
  cashToCollectMinor: string;
  paymentMethod: 'CASH' | 'ONLINE';
  /** The note the customer said they will pay with, while it still covers the total. */
  customerPaysWithMinor: string | null;
  /** Change to bring for that note; null when not said. */
  changeNeededMinor: string | null;
  currency: string;
  /** Minor digits of [currency] (YER 2, KWD 3), so the app formats without guessing. */
  currencyExponent: number;
  /**
   * Courier pay for this delivery (minor units), fixed when offered; null on the store leg (the
   * merchant pays its couriers) and for old offers.
   */
  payoutMinor: string | null;
  /**
   * Extra pay that could apply to this delivery, at the rates it will be calculated with if
   * accepted (D-011); null when no rate is set.
   */
  additions: AdditionTermsView | null;
  /** STORE: offered by the courier's own merchant; PLATFORM: by the platform (D-014). */
  leg: 'STORE' | 'PLATFORM';
  /** The merchant the courier works for, on the store leg. */
  employerName: string | null;
  expiresAt: Date;
  secondsLeft: number;
  /** Set when the order is for a later time (T-ORDER-011). */
  deliveryWindow: WindowView | null;
  /** When the customer expects it (D-175). */
  arrival: ArrivalDue | null;
}

/** Deliveries the courier completed since a time, with the pay fixed on each (D-011). */
export interface EarningsView {
  since: Date;
  currency: string;
  currencyExponent: number;
  /** Sum of the listed pay (minor units). */
  totalMinor: string;
  count: number;
  deliveries: {
    deliveryId: string;
    storeName: string;
    deliveredAt: Date;
    /** Null only for deliveries accepted before payout rules existed. */
    payoutMinor: string | null;
  }[];
  /** Approved extra pay (waiting, failed delivery, return trip, bonus) created since (T-DELIVERY-012). */
  additionsMinor: string;
  additions: {
    id: string;
    deliveryId: string;
    kind: string;
    amountMinor: string;
    createdAt: Date;
    /** Reversed by Finance: listed, not part of additionsMinor. */
    reversed: boolean;
  }[];
}

/** Earnings look back at most this far (the app asks for "today" or "the last 7 days"). */
export const EARNINGS_MAX_DAYS = 31;
const EARNINGS_MAX_ROWS = 200;

@Injectable()
export class CourierWorkService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly dispatch: DispatchService,
    private readonly idempotency: IdempotencyService,
    private readonly merchants: MerchantQueries,
    private readonly markets: MarketQueries,
    private readonly additionsService: CourierAdditionsService,
    private readonly rates: AdditionRates,
    private readonly fulfilment: FulfilmentRegistry,
  ) {}

  async currentOffer(courierId: string): Promise<OfferView | null> {
    const rows = await this.prisma.$queryRaw<
      {
        id: string;
        deliveryId: string;
        distanceM: number;
        payoutMinor: bigint | null;
        waitingRuleId: string | null;
        failedDeliveryRuleId: string | null;
        returnTripRuleId: string | null;
        expiresAt: Date;
        secondsLeft: number;
      }[]
    >`
      SELECT id, delivery_id AS "deliveryId", distance_m AS "distanceM",
             payout_minor AS "payoutMinor", expires_at AS "expiresAt",
             waiting_rule_id AS "waitingRuleId",
             failed_delivery_rule_id AS "failedDeliveryRuleId",
             return_trip_rule_id AS "returnTripRuleId",
             GREATEST(0, floor(EXTRACT(EPOCH FROM expires_at - now())))::int AS "secondsLeft"
        FROM delivery_offers
       WHERE courier_id = ${courierId}::uuid AND status = 'PENDING' AND expires_at > now()
       LIMIT 1`;
    const o = rows[0];
    if (!o) return null;
    const d = await this.prisma.delivery.findUniqueOrThrow({ where: { id: o.deliveryId } });
    const names = await this.merchants.storeNames([d.storeId]);
    const market = await this.markets.get(d.marketId);
    const paysWith = await this.fulfilment.get().paysWith(this.prisma, d.orderId);
    return {
      deliveryWindow: paysWith.deliveryWindow,
      arrival: paysWith.arrival,
      offerId: o.id,
      deliveryId: d.id,
      storeName: names.get(d.storeId) ?? '',
      pickup: { lat: d.pickupLat, lng: d.pickupLng },
      distanceToStoreM: straightLineDistance(o.distanceM).meters,
      tripDistanceM: tripDistance(
        { lat: d.pickupLat, lng: d.pickupLng },
        { lat: d.dropoffLat, lng: d.dropoffLng },
      ).meters,
      cashToCollectMinor: d.expectedCashMinor.toString(),
      paymentMethod: paysWith.paymentMethod,
      ...changeFor(
        paysWith.customerPaysWithMinor,
        d.expectedCashMinor,
        paysWith.originalPayableMinor,
      ),
      currency: d.currency,
      currencyExponent: market?.currencyExponent ?? 0,
      payoutMinor: o.payoutMinor?.toString() ?? null,
      additions: await this.rates.view(o),
      leg: d.leg,
      employerName: await this.employerOf(d),
      expiresAt: o.expiresAt,
      secondsLeft: o.secondsLeft,
    };
  }

  private async employerOf(d: { leg: string; storeId: string }): Promise<string | null> {
    if (d.leg !== 'STORE') return null;
    const store = await this.merchants.storeContext(d.storeId);
    if (!store) return null;
    return (await this.merchants.merchantNames([store.merchantId])).get(store.merchantId) ?? null;
  }

  /**
   * Pay of the deliveries this courier delivered since `since` (at most 31 days back), and the
   * approved pay additions created since then. The delivery list counts only deliveries handed to
   * the customer, on the platform leg: a merchant courier earns nothing from the platform (D-014).
   * Compensation is not listed here; what was paid out is on the courier's settlement statements.
   */
  async earnings(courierId: string, since: Date): Promise<EarningsView> {
    const now = Date.now();
    if (
      Number.isNaN(since.getTime()) ||
      since.getTime() > now ||
      since.getTime() < now - EARNINGS_MAX_DAYS * 86_400_000
    ) {
      throw new DomainError('INVALID_INPUT', 'VALIDATION_FAILED', 'Some fields are not valid.', [
        { field: 'since', issue: `within the last ${EARNINGS_MAX_DAYS} days` },
      ]);
    }
    const profile = await this.prisma.courierProfile.findUnique({
      where: { userId: courierId },
      select: { marketId: true },
    });
    const market = profile ? await this.markets.get(profile.marketId) : null;
    const where = {
      courierId,
      status: 'COMPLETED' as const,
      endReason: 'DELIVERED',
      leg: 'PLATFORM' as const,
      endedAt: { gte: since },
    };
    const [rows, sum, count] = await Promise.all([
      this.prisma.deliveryAssignment.findMany({
        where,
        orderBy: [{ endedAt: 'desc' }, { id: 'desc' }],
        take: EARNINGS_MAX_ROWS,
        select: {
          deliveryId: true,
          endedAt: true,
          payoutMinor: true,
          delivery: { select: { storeId: true } },
        },
      }),
      this.prisma.deliveryAssignment.aggregate({ where, _sum: { payoutMinor: true } }),
      this.prisma.deliveryAssignment.count({ where }),
    ]);
    const names = await this.merchants.storeNames([
      ...new Set(rows.map((r) => r.delivery.storeId)),
    ]);
    const extra = await this.additionsService.approvedSince(courierId, since);
    return {
      since,
      currency: market?.currencyCode ?? '',
      currencyExponent: market?.currencyExponent ?? 0,
      totalMinor: (sum._sum.payoutMinor ?? 0n).toString(),
      count,
      deliveries: rows.map((r) => ({
        deliveryId: r.deliveryId,
        storeName: names.get(r.delivery.storeId) ?? '',
        deliveredAt: r.endedAt!,
        payoutMinor: r.payoutMinor?.toString() ?? null,
      })),
      additionsMinor: extra.totalMinor,
      additions: extra.rows,
    };
  }

  /** Idempotent: a retried accept returns the first answer (exactly one courier wins). */
  async accept(courierId: string, offerId: string, key: string) {
    const result = await this.idempotency.execute<{ deliveryId: string }>(
      {
        scope: `user:${courierId}`,
        operation: `POST /api/v1/courier/offers/${offerId}/accept`,
        key,
        requestHash: hashRequest({}),
      },
      async (tx) => ({ status: 200, body: await this.dispatch.acceptInTx(tx, courierId, offerId) }),
    );
    return result.body;
  }

  decline(courierId: string, offerId: string) {
    return this.dispatch.decline(courierId, offerId);
  }
}
