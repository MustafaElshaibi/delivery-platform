import { Inject, Injectable } from '@nestjs/common';
import { APP_ENV } from '../../../config/config.module.js';
import type { AppEnv } from '../../../config/env.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { OutboxWriter } from '../../../platform/messaging/outbox.writer.js';
import { type DeliveryStatus, dispatchAt } from '../domain/delivery-state.js';

export interface NewDeliveryInput {
  orderId: string;
  storeId: string;
  marketId: string;
  mode: 'PLATFORM_ONLY' | 'STORE_ONLY' | 'STORE_FIRST_THEN_PLATFORM';
  acceptedAt: Date;
  prepTimeMinutes: number;
  pickup: { lat: number; lng: number };
  dropoff: { lat: number; lng: number };
  /** Cash the courier collects (cash orders), 0 otherwise. */
  expectedCashMinor: bigint;
  currency: string;
}

/** What the branch needs to know about a failed delivery of one of its orders (D-009). */
export interface DeliveryIncidentSummary {
  cause: string;
  open: boolean;
  /** The branch already confirmed that the goods came back. */
  returnConfirmed: boolean;
  resolution: string | null;
}

/**
 * Deliveries (T-DELIVERY-003…007). Created in the order's acceptance transaction (row 7 of the
 * cross-domain matrix) with a dispatch time (D-008). Platform-courier deliveries are dispatched;
 * merchant-courier modes (STORE_ONLY, STORE_FIRST_THEN_PLATFORM) wait for merchant couriers
 * (D-014) and are never silently switched to platform couriers (fee ownership, payments §4.4).
 */
@Injectable()
export class DeliveryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: OutboxWriter,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  async createForOrder(tx: TransactionClient, input: NewDeliveryInput): Promise<string> {
    const at = dispatchAt(
      input.acceptedAt,
      input.prepTimeMinutes,
      this.env.COURIER_ARRIVAL_ESTIMATE_MINUTES,
    );
    const delivery = await tx.delivery.create({
      data: {
        orderId: input.orderId,
        storeId: input.storeId,
        marketId: input.marketId,
        mode: input.mode,
        dispatchAt: at,
        pickupLat: input.pickup.lat,
        pickupLng: input.pickup.lng,
        dropoffLat: input.dropoff.lat,
        dropoffLng: input.dropoff.lng,
        expectedCashMinor: input.expectedCashMinor,
        currency: input.currency,
      },
    });
    await tx.deliveryStatusHistory.create({
      data: { deliveryId: delivery.id, fromStatus: null, toStatus: 'PENDING', actorType: 'SYSTEM' },
    });
    await this.outbox.append(tx, {
      eventType: 'delivery.created',
      aggregateType: 'delivery',
      aggregateId: delivery.id,
      aggregateVersion: 0n,
      payload: {
        deliveryId: delivery.id,
        orderId: input.orderId,
        mode: input.mode,
        dispatchAt: at.toISOString(),
      },
    });
    return delivery.id;
  }

  /** Delivery status per order (customer-facing status needs it, order-lifecycle §6). */
  async statusByOrder(
    orderIds: readonly string[],
    db: TransactionClient = this.prisma,
  ): Promise<Map<string, DeliveryStatus>> {
    if (orderIds.length === 0) return new Map();
    const rows = await db.delivery.findMany({
      where: { orderId: { in: [...new Set(orderIds)] } },
      orderBy: { createdAt: 'asc' },
      select: { orderId: true, status: true },
    });
    // The latest delivery of an order wins (an earlier one may have failed).
    return new Map(rows.map((r) => [r.orderId, r.status]));
  }

  /**
   * The failed-delivery incident of each order, if any (the branch board shows whether it still
   * has to confirm that the goods came back). The latest incident of an order wins.
   */
  async incidentsByOrder(
    orderIds: readonly string[],
    db: TransactionClient = this.prisma,
  ): Promise<Map<string, DeliveryIncidentSummary>> {
    if (orderIds.length === 0) return new Map();
    const rows = await db.deliveryIncident.findMany({
      where: { delivery: { orderId: { in: [...new Set(orderIds)] } } },
      orderBy: { createdAt: 'asc' },
      select: {
        cause: true,
        status: true,
        storeConfirmedAt: true,
        resolution: true,
        delivery: { select: { orderId: true } },
      },
    });
    return new Map(
      rows.map((r) => [
        r.delivery.orderId,
        {
          cause: r.cause,
          open: r.status === 'OPEN',
          returnConfirmed: r.storeConfirmedAt !== null,
          resolution: r.resolution,
        },
      ]),
    );
  }

  /**
   * Whether the courier holds a delivery: an active one, or the goods of a failed one awaiting
   * resolution (D-009 custody). Both keep the assignment ACTIVE.
   */
  async hasActiveDelivery(
    courierId: string,
    db: TransactionClient = this.prisma,
  ): Promise<boolean> {
    const n = await db.deliveryAssignment.count({ where: { courierId, status: 'ACTIVE' } });
    return n > 0;
  }
}
