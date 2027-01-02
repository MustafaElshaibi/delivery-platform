import { Injectable } from '@nestjs/common';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { OutboxWriter } from '../../../platform/messaging/outbox.writer.js';
import { PolicyResolver } from '../../configuration/configuration.public.js';
import { DomainError } from '../../../common/errors/domain-error.js';
import { type DeliveryLegValue, initialLeg } from '../domain/delivery-leg.js';
import {
  type DeliveryStatus,
  deliveryStateConflict,
  dispatchAt,
  laterDispatchAt,
} from '../domain/delivery-state.js';
import { DeliveryPinService } from './delivery-pin.service.js';

export interface NewDeliveryInput {
  orderId: string;
  storeId: string;
  /** The branch's merchant (policy scope). */
  merchantId: string;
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
  /** An order for a later time (D-110): the search waits for its window. */
  later?: { windowStartsAt: Date; travelAllowanceMinutes: number } | null;
}

/** The order's delivery as staff see it in the order monitor. */
export interface DeliverySummary {
  deliveryId: string;
  status: DeliveryStatus;
  mode: 'PLATFORM_ONLY' | 'STORE_ONLY' | 'STORE_FIRST_THEN_PLATFORM';
  /** Which couriers it is offered to now (D-014). */
  leg: DeliveryLegValue;
  version: number;
  courierId: string | null;
  assignmentId: string | null;
  escalatedAt: Date | null;
  escalationReason: string | null;
  pinRequired: boolean;
  closedReason: string | null;
}

/** A delivery cancelled with its order: what it was at that moment (D-007 record). */
export interface CancelledDelivery {
  deliveryId: string;
  status: DeliveryStatus;
  /** The courier who held it, when it was assigned. */
  courierId: string | null;
}

/** Before pickup: the goods are still at the store (D-007, matrix row 10). */
const CANCELLABLE: readonly DeliveryStatus[] = ['PENDING', 'SEARCHING', 'ASSIGNED', 'AT_STORE'];

/** What the branch needs to know about a failed delivery of one of its orders (D-009). */
export interface DeliveryIncidentSummary {
  cause: string;
  open: boolean;
  /** The branch already confirmed that the goods came back. */
  returnConfirmed: boolean;
  resolution: string | null;
}

/** What makes a failed delivery count against the customer (D-021, D-009). */
const customerFault = (since: Date) => ({
  status: 'RESOLVED' as const,
  responsibleParty: 'CUSTOMER' as const,
  // Delivered after all: not a failed delivery.
  resolution: { not: 'DELIVERED_LATER_BY_SUPPORT' as const },
  cause: {
    in: [
      'CUSTOMER_UNREACHABLE' as const,
      'INCORRECT_ADDRESS' as const,
      'CUSTOMER_REFUSED' as const,
    ],
  },
  createdAt: { gte: since },
});

export interface FeeOwnershipChange {
  orderId: string;
  deliveryFeeMinor: string;
  currency: string;
  reason: string;
  changedAt: string;
}

/**
 * Deliveries (T-DELIVERY-003…007). Created in the order's acceptance transaction (row 7 of the
 * cross-domain matrix) with a dispatch time (D-008). A branch with its own couriers (D-014) starts
 * on the STORE leg; only STORE_FIRST_THEN_PLATFORM may move to platform couriers, never silently
 * (fee ownership, payments §4.4).
 */
@Injectable()
export class DeliveryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: OutboxWriter,
    private readonly policies: PolicyResolver,
    private readonly pins: DeliveryPinService,
  ) {}

  /**
   * Among these orders, failed deliveries whose resolved incident puts the failure on the
   * customer (D-021, D-009): reported after `since`, resolved after `resolvedAfter`.
   */
  async customerFaultIncidents(
    db: TransactionClient,
    orderIds: string[],
    window: { since: Date; resolvedAfter: Date | null },
  ): Promise<number> {
    return db.deliveryIncident.count({
      where: {
        ...customerFault(window.since),
        delivery: { orderId: { in: orderIds } },
        ...(window.resolvedAfter ? { resolvedAt: { gt: window.resolvedAfter } } : {}),
      },
    });
  }

  /** The same failures across all customers, for the staff directory of blocked customers. */
  async customerFaultFailures(
    since: Date,
  ): Promise<{ orderId: string; resolvedAt: Date | null }[]> {
    const rows = await this.prisma.deliveryIncident.findMany({
      where: customerFault(since),
      select: { resolvedAt: true, delivery: { select: { orderId: true } } },
    });
    return rows.map((r) => ({ orderId: r.delivery.orderId, resolvedAt: r.resolvedAt }));
  }

  /**
   * The delivery fees that moved from the merchant to the platform (D-014) on these orders, for
   * the merchant's statement. Always scoped to the merchant.
   */
  async feeOwnershipChanges(
    merchantId: string,
    orderIds: readonly string[],
  ): Promise<FeeOwnershipChange[]> {
    if (orderIds.length === 0) return [];
    const rows = await this.prisma.deliveryFeeOwnershipChange.findMany({
      where: { merchantId, orderId: { in: [...orderIds] } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map((r) => ({
      orderId: r.orderId,
      deliveryFeeMinor: r.deliveryFeeMinor.toString(),
      currency: r.currency,
      reason: r.reason,
      changedAt: r.createdAt.toISOString(),
    }));
  }

  /** The dispatch time is computed once, here, and stored (DC-004: later policy edits keep it). */
  async createForOrder(tx: TransactionClient, input: NewDeliveryInput): Promise<string> {
    const timing = await this.policies.require(
      'dispatch.timing',
      {
        marketId: input.marketId,
        cityId: input.cityId,
        merchantId: input.merchantId,
        storeId: input.storeId,
      },
      tx,
    );
    const at = input.later
      ? laterDispatchAt(
          input.acceptedAt,
          input.later.windowStartsAt,
          input.later.travelAllowanceMinutes,
          timing.leadTimeMinutes,
        )
      : dispatchAt(input.acceptedAt, input.prepTimeMinutes, timing.leadTimeMinutes);
    const pinRequired = await this.pins.requiredFor(tx, {
      orderId: input.orderId,
      marketId: input.marketId,
      serviceAreaId: input.serviceAreaId,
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
        leg: initialLeg(input.mode),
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
  /** The order's latest delivery, for staff (the order monitor): no customer data. */
  async summaryForOrder(
    orderId: string,
    db: TransactionClient = this.prisma,
  ): Promise<DeliverySummary | null> {
    const d = await db.delivery.findFirst({
      where: { orderId },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        status: true,
        courierId: true,
        assignmentId: true,
        escalatedAt: true,
        escalationReason: true,
        pinRequired: true,
        closedReason: true,
        mode: true,
        leg: true,
        version: true,
      },
    });
    return d
      ? {
          deliveryId: d.id,
          status: d.status,
          mode: d.mode,
          leg: d.leg,
          version: d.version,
          courierId: d.courierId,
          assignmentId: d.assignmentId,
          escalatedAt: d.escalatedAt,
          escalationReason: d.escalationReason,
          pinRequired: d.pinRequired,
          closedReason: d.closedReason,
        }
      : null;
  }

  /**
   * The leg and status of the order's delivery that counts: the latest one that was not
   * cancelled. For a delivered order this is the courier side that really delivered (D-014).
   */
  async legForOrder(
    orderId: string,
    db: TransactionClient = this.prisma,
  ): Promise<{ leg: DeliveryLegValue; status: DeliveryStatus } | null> {
    return db.delivery.findFirst({
      where: { orderId, status: { not: 'CANCELLED' } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { leg: true, status: true },
    });
  }

  /** The status changes of that same delivery (statuses and times only), oldest first. */
  async changesForOrder(orderId: string): Promise<{ toStatus: DeliveryStatus; createdAt: Date }[]> {
    const delivery = await this.prisma.delivery.findFirst({
      where: { orderId, status: { not: 'CANCELLED' } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: {
        history: { orderBy: { createdAt: 'asc' }, select: { toStatus: true, createdAt: true } },
      },
    });
    return delivery?.history ?? [];
  }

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

  /** Each order's latest delivery: its status and courier, if it has one. */
  async courierByOrder(
    orderIds: readonly string[],
    db: TransactionClient = this.prisma,
  ): Promise<Map<string, { status: DeliveryStatus; courierId: string | null }>> {
    if (orderIds.length === 0) return new Map();
    const rows = await db.delivery.findMany({
      where: { orderId: { in: [...new Set(orderIds)] } },
      orderBy: { createdAt: 'asc' },
      select: { orderId: true, status: true, courierId: true },
    });
    return new Map(rows.map((r) => [r.orderId, r]));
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
   * The order was cancelled before pickup by staff (D-007, cross-domain matrix row 10) or, for a
   * later order, by its customer (D-109). In the
   * order's transaction, after the order row is locked (lock order: order, then delivery): pending
   * offers are withdrawn, an active assignment ends as CANCELLED, a delivery PIN stops working, and
   * the delivery becomes CANCELLED. Later courier actions get 409 (the assignment is no longer
   * current) and dispatch skips it (it acts on PENDING/SEARCHING only). After pickup the goods are
   * with the courier: 409 DELIVERY_ALREADY_PICKED_UP, the failed-delivery workflow applies.
   * Returns what the delivery was, or null when the order has none yet.
   */
  async cancelForOrder(
    tx: TransactionClient,
    orderId: string,
    actor: { type: 'SUPPORT' | 'ADMIN' | 'CUSTOMER'; id: string; reasonCode: string },
  ): Promise<CancelledDelivery | null> {
    const rows = await tx.$queryRaw<
      {
        id: string;
        status: DeliveryStatus;
        version: number;
        courierId: string | null;
        assignmentId: string | null;
      }[]
    >`
      SELECT id, status, version, courier_id AS "courierId", assignment_id AS "assignmentId"
        FROM deliveries WHERE order_id = ${orderId}::uuid FOR UPDATE`;
    const d = rows[0];
    if (!d) return null;
    if (!CANCELLABLE.includes(d.status)) {
      throw new DomainError(
        'CONFLICT',
        'DELIVERY_ALREADY_PICKED_UP',
        'The courier already has the goods. Handle it as a failed delivery instead.',
        [{ field: 'deliveryStatus', issue: d.status }],
      );
    }
    await tx.$executeRaw`
      UPDATE delivery_offers SET status = 'WITHDRAWN', responded_at = now()
       WHERE delivery_id = ${d.id}::uuid AND status = 'PENDING'`;
    if (d.assignmentId) {
      await tx.deliveryAssignment.updateMany({
        where: { id: d.assignmentId, status: 'ACTIVE' },
        data: { status: 'CANCELLED', endedAt: new Date(), endReason: 'ORDER_CANCELLED' },
      });
    }
    await this.pins.supersedeLive(tx, d.id);
    // Only held deliveries carry a courier (deliveries_courier_check); the ended assignment and
    // the order's cancellation record keep who held it.
    const version = d.version + 1;
    const changed = await tx.$executeRaw`
      UPDATE deliveries SET status = 'CANCELLED', closed_reason = 'ORDER_CANCELLED',
             courier_id = NULL, assignment_id = NULL,
             version = ${version}, updated_at = now()
       WHERE id = ${d.id}::uuid AND status = ${d.status}::"DeliveryStatus"`;
    if (changed !== 1) throw deliveryStateConflict(d.status, 'CANCELLED');
    await tx.deliveryStatusHistory.create({
      data: {
        deliveryId: d.id,
        fromStatus: d.status,
        toStatus: 'CANCELLED',
        actorType: actor.type,
        actorId: actor.id,
        reasonCode: actor.reasonCode,
      },
    });
    await this.outbox.append(tx, {
      eventType: 'delivery.cancelled',
      aggregateType: 'delivery',
      aggregateId: d.id,
      aggregateVersion: BigInt(version),
      payload: {
        deliveryId: d.id,
        orderId,
        from: d.status,
        to: 'CANCELLED',
        courierId: d.assignmentId ? d.courierId : null,
      },
    });
    return {
      deliveryId: d.id,
      status: d.status,
      courierId: d.assignmentId ? d.courierId : null,
    };
  }

  /** When Operations was told that no courier takes it, per order (the latest delivery). */
  async escalatedByOrder(
    orderIds: readonly string[],
    db: TransactionClient = this.prisma,
  ): Promise<Map<string, { status: DeliveryStatus; escalatedAt: Date | null }>> {
    if (orderIds.length === 0) return new Map();
    const rows = await db.delivery.findMany({
      where: { orderId: { in: [...new Set(orderIds)] } },
      orderBy: { createdAt: 'asc' },
      select: { orderId: true, status: true, escalatedAt: true },
    });
    return new Map(rows.map((r) => [r.orderId, r]));
  }

  /**
   * The branch marked the order ready before the planned dispatch time: start the search now
   * (D-008). Moves dispatch_at to now only if it was later, and emits `delivery.dispatch_due` so
   * the worker starts at once (the sweep is the fallback). Same transaction as the READY change.
   */
  async readyForPickup(tx: TransactionClient, orderId: string): Promise<void> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      UPDATE deliveries SET dispatch_at = now(), updated_at = now()
       WHERE order_id = ${orderId}::uuid AND status = 'PENDING' AND dispatch_at > now()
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
