import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import { IdempotencyService } from '../../../platform/idempotency/idempotency.service.js';
import { hashRequest } from '../../../platform/idempotency/request-hash.js';
import { MarketQueries } from '../../geo/geo.public.js';
import { MerchantQueries } from '../../merchants/merchants.public.js';
import { haversineKm } from '../domain/location-rules.js';
import { DispatchService } from './dispatch.service.js';

/**
 * What a courier sees of an offer (D-023): before assignment only the store, the straight-line
 * distances (estimates, never road distance), the cash to collect and the time left. No customer
 * name, phone or address.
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
  currency: string;
  /** Minor digits of [currency] (YER 2, KWD 3), so the app formats without guessing. */
  currencyExponent: number;
  expiresAt: Date;
  secondsLeft: number;
}

@Injectable()
export class CourierWorkService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly dispatch: DispatchService,
    private readonly idempotency: IdempotencyService,
    private readonly merchants: MerchantQueries,
    private readonly markets: MarketQueries,
  ) {}

  async currentOffer(courierId: string): Promise<OfferView | null> {
    const rows = await this.prisma.$queryRaw<
      { id: string; deliveryId: string; distanceM: number; expiresAt: Date; secondsLeft: number }[]
    >`
      SELECT id, delivery_id AS "deliveryId", distance_m AS "distanceM", expires_at AS "expiresAt",
             GREATEST(0, floor(EXTRACT(EPOCH FROM expires_at - now())))::int AS "secondsLeft"
        FROM delivery_offers
       WHERE courier_id = ${courierId}::uuid AND status = 'PENDING' AND expires_at > now()
       LIMIT 1`;
    const o = rows[0];
    if (!o) return null;
    const d = await this.prisma.delivery.findUniqueOrThrow({ where: { id: o.deliveryId } });
    const names = await this.merchants.storeNames([d.storeId]);
    const market = await this.markets.get(d.marketId);
    return {
      offerId: o.id,
      deliveryId: d.id,
      storeName: names.get(d.storeId) ?? '',
      pickup: { lat: d.pickupLat, lng: d.pickupLng },
      distanceToStoreM: o.distanceM,
      tripDistanceM: Math.round(
        haversineKm(
          { lat: d.pickupLat, lng: d.pickupLng },
          { lat: d.dropoffLat, lng: d.dropoffLng },
        ) * 1000,
      ),
      cashToCollectMinor: d.expectedCashMinor.toString(),
      currency: d.currency,
      currencyExponent: market?.currencyExponent ?? 0,
      expiresAt: o.expiresAt,
      secondsLeft: o.secondsLeft,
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
