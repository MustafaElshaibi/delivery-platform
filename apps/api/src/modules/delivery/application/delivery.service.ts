import { Injectable } from '@nestjs/common';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { OutboxWriter } from '../../../platform/messaging/outbox.writer.js';
import { PolicyResolver } from '../../configuration/configuration.public.js';
import { type DeliveryStatus, dispatchAt } from '../domain/delivery-state.js';
import { DeliveryPinService } from './delivery-pin.service.js';

export interface NewDeliveryInput {
  orderId: string;
  storeId: string;
  marketId: string;
  /** The branch's city (policy scope). */
  cityId: string;
  /** Delivery zone of the drop-off (the order's service area): courier pay by zone (D-011). */
  serviceAreaId: string | null;
  mode: 'PLATFORM_ONLY' | 'STORE_ONLY' | 'STORE_FIRST_THEN_PLATFORM';
  acceptedAt: Date;
  prepTimeMinutes: number;
  pickup: { lat: number; lng: number };
  dropoff: { lat: number; lng: number };
  /** Cash the courier collects (cash orders), 0 otherwise. */
  expectedCashMinor: bigint;
  /** Decides whether the handover needs the customer's PIN (D-025). */
  paymentMethod: 'CASH' | 'ONLINE';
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
    private readonly policies: PolicyResolver,
    private readonly pins: DeliveryPinService,
  ) {}

  /** The dispatch time is computed once, here, and stored (DC-004: later policy edits keep it). */
  async createForOrder(tx: TransactionClient, input: NewDeliveryInput): Promise<string> {
    const timing = await this.policies.require(
      'dispatch.timing',
      { marketId: input.marketId, cityId: input.cityId, storeId: input.storeId },
      tx,
    );
    const at = dispatchAt(input.acceptedAt, input.prepTimeMinutes, timing.leadTimeMinutes);
    const pinRequired = await this.pins.requiredFor(tx, {
      marketId: input.marketId,
      paymentMethod: input.paymentMethod,
      cashToCollectMinor: input.expectedCashMinor,
    });
    const delivery = await tx.delivery.create({
      data: {
        orderId: input.orderId,
        storeId: input.storeId,
        marketId: input.marketId,
        serviceAreaId: input.serviceAreaId,
        mode: input.mode,
        dispatchAt: at,
        pickupLat: input.pickup.lat,
        pickupLng: input.pickup.lng,
        dropoffLat: input.dropoff.lat,
        dropoffLng: input.dropoff.lng,
        expectedCashMinor: input.expectedCashMinor,
        currency: input.currency,
        pinRequired,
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
   * The branch marked the order ready before the planned dispatch time: start the search now
   * (D-008). Moves dispatch_at to now only if it was later, and emits `delivery.dispatch_due` so
   * the worker starts at once (the sweep is the fallback). Same transaction as the READY change.
   */
  async readyForPickup(tx: TransactionClient, orderId: string): Promise<void> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      UPDATE deliveries SET dispatch_at = now(), updated_at = now()
       WHERE order_id = ${orderId}::uuid AND status = 'PENDING' AND mode = 'PLATFORM_ONLY'
         AND dispatch_at > now()
       RETURNING id`;
    for (const r of rows) {
      await this.outbox.append(tx, {
        eventType: 'delivery.dispatch_due',
        aggregateType: 'delivery',
        aggregateId: r.id,
        payload: { deliveryId: r.id, orderId, reason: 'ORDER_READY' },
      });
    }
  }

  /** Settlement market a courier works in (policy scopes, cash limits), or null if unknown. */
  async courierMarket(
    courierId: string,
    db: TransactionClient = this.prisma,
  ): Promise<string | null> {
    const p = await db.courierProfile.findUnique({
      where: { userId: courierId },
      select: { marketId: true },
    });
    return p?.marketId ?? null;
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
