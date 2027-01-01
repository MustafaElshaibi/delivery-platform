import { Injectable } from '@nestjs/common';
import { type OrderArrival, orderArrival } from '../domain/order-arrival.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { IdempotencyService } from '../../../platform/idempotency/idempotency.service.js';
import { hashRequest } from '../../../platform/idempotency/request-hash.js';
import type { Principal, RequestContext } from '../../identity/identity.public.js';
import { type DeliveryIncidentSummary, DeliveryService } from '../../delivery/delivery.public.js';
import {
  MembershipAccess,
  MerchantQueries,
  type WindowView,
} from '../../merchants/merchants.public.js';
import { NotificationType, UnreadNotifications } from '../../notifications/notifications.public.js';
import { RefundsService } from '../../payments/payments.public.js';
import {
  customerStatusOf,
  type DeliveryStatus,
  type OrderStatus,
  type RefundStatus,
} from '../domain/order-state.js';
import { orderNumberText } from '../domain/order-number.js';
import { deliveryWindowOf, startByOf } from './delivery-window.js';
import { OrderLifecycle, type TransitionResult } from './order-lifecycle.js';
import { acceptedAtOf, acceptedAtQuery, orderNotFound } from './order.service.js';
import { OrderRevisions } from './order-revisions.js';
import { ordersToStart, waitingOrders } from './waiting-orders.js';
import { revisionLines } from '../domain/order-revision.js';
import type { UnavailableLine } from '../domain/order-revision.js';

export const REJECT_REASONS = [
  'OUT_OF_STOCK',
  'TOO_BUSY',
  'CLOSING',
  'CANNOT_PREPARE',
  'OTHER',
] as const;
export type RejectReason = (typeof REJECT_REASONS)[number];

/** The most waiting orders one alert read returns, and the most a board shows. */
const WAITING_MAX = 50;
const WAITING_BOARD_MAX = 500;
/** How far ahead the start list reads, so the portal can show an alert on time between reads. */
const START_AHEAD_MINUTES = 15;
/** Unread cancellations read before the branch check; far more than a member leaves unread. */
const CANCELLED_READ_MAX = 200;
const CANCELLED_MAX = 50;

export interface WaitingOrderSummary {
  orderId: string;
  orderNumber: string;
  storeId: string;
  storeName: string;
  secondsToAccept: number;
  secondsToReminder: number;
  /** Set for an order for a later time: its window and when to have started by. */
  deliveryWindow: WindowView | null;
  startBy: Date | null;
}

export interface OrderToStartSummary {
  orderId: string;
  orderNumber: string;
  storeId: string;
  storeName: string;
  deliveryWindow: WindowView;
  startBy: Date;
  secondsToStart: number;
}

/** A later order cancelled after the store accepted it, not yet dismissed. */
export interface CancelledOrderAlert {
  /** Mark it read to dismiss the alert. */
  notificationId: string;
  orderId: string;
  orderNumber: string;
  storeId: string;
  storeName: string;
  deliveryWindow: WindowView;
  cancelledBy: 'CUSTOMER' | 'SUPPORT';
  cancelledAt: Date;
}

export interface MerchantOrderSummary {
  id: string;
  orderNumber: string;
  status: OrderStatus;
  customerStatus: string;
  version: number;
  currency: string;
  payableMinor: string;
  confirmedPayableMinor: string;
  paymentMethod: string;
  /** Units to prepare (sum of line quantities). */
  itemCount: number;
  placedAt: Date | null;
  acceptanceDeadline: Date | null;
  /** Delivery status once the order is accepted (PENDING … DELIVERED), else null. */
  deliveryStatus: string | null;
  /** The failed-delivery incident, if any: the branch confirms when the goods are back (D-009). */
  deliveryIncident: { cause: string; open: boolean; returnConfirmed: boolean } | null;
  /** Seconds left to accept, by the database clock (PLACED only; never negative). */
  secondsToAccept: number | null;
  notes: string | null;
  /** The delivery window of an order for a later time; null for an order for now. */
  deliveryWindow: WindowView | null;
  /** Preparation may not start before this (the customer can still cancel, D-109). */
  cancellationDeadline: Date | null;
  /** The latest start that keeps the window (preparation and travel before it). */
  startBy: Date | null;
  /** The arrival time the customer was shown (D-175). */
  arrival: OrderArrival | null;
}

/**
 * What a branch sees of one order. Customer address and phone are left out (data minimisation,
 * D-023): the branch does not need them. The courier who delivers, a platform courier or the
 * merchant's own (D-014), sees the handover details in the courier app.
 */
export interface MerchantOrderDetail extends MerchantOrderSummary {
  storeId: string;
  deliveryMode: string;
  missingItemsPolicy: string | null;
  pendingAmendment: { id: string; deadlineAt: Date; proposedPayableMinor: string } | null;
  items: {
    orderItemId: string;
    productName: string;
    variantName: string | null;
    options: { groupName: string; name: string; priceMinor: string }[];
    quantity: number;
    unitPriceMinor: string;
    lineTotalMinor: string;
  }[];
  totals: {
    itemsSubtotalMinor: string;
    merchantDiscountMinor: string;
    platformDiscountMinor: string;
    deliveryFeeMinor: string;
    cashRoundingMinor: string;
    payableMinor: string;
  };
  payment: { method: string; status: string; expectedMinor: string } | null;
  closedReason: string | null;
  history: { toStatus: string; actorType: string; reasonCode: string | null; createdAt: Date }[];
}

type ActionBody = { expectedStatus?: OrderStatus; reasonCode?: string; note?: string | null };

/** Statuses (besides PLACED) in which a later order is still ahead of the store. */
const OPEN_LATER_BOARD: OrderStatus[] = ['ACCEPTED', 'PREPARING', 'READY'];

type SummaryRow = Parameters<typeof summary>[0] & {
  items: { quantity: number }[];
  revisions: { lines: unknown; payableMinor: bigint }[];
  history: { createdAt: Date }[];
};

/**
 * Customer and merchant order actions (T-ORDER-005, D-007; merchant accept/reject/progress).
 * Every action is idempotent by Idempotency-Key and goes through {@link OrderLifecycle}.
 * Merchant actions need the `orders.handle` capability in the order's branch (404 outside it).
 */
@Injectable()
export class OrderActions {
  constructor(
    private readonly prisma: PrismaService,
    private readonly idempotency: IdempotencyService,
    private readonly lifecycle: OrderLifecycle,
    private readonly access: MembershipAccess,
    private readonly deliveries: DeliveryService,
    private readonly revisions: OrderRevisions,
    private readonly refunds: RefundsService,
    private readonly merchants: MerchantQueries,
    private readonly notifications: UnreadNotifications,
  ) {}

  async unavailableItems(
    principal: Principal,
    orderId: string,
    body: { expectedStatus?: OrderStatus; items: UnavailableLine[] },
    key: string,
    ctx: RequestContext,
  ): Promise<TransitionResult> {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      select: { storeId: true, version: true },
    });
    if (!order) throw orderNotFound();
    await this.access.forStore(principal, order.storeId, 'orders.handle', {
      write: true,
      notFound: orderNotFound,
    });
    return this.run(
      `user:${principal.userId}`,
      `POST /api/v1/merchant/orders/${orderId}/unavailable-items`,
      key,
      body,
      (tx) =>
        this.revisions.unavailable(
          tx,
          orderId,
          principal.userId,
          body,
          order.version,
          ctx.requestId ?? undefined,
        ),
    );
  }

  async amendmentResponse(
    customerId: string,
    orderId: string,
    decision: 'approve' | 'decline',
    body: { expectedStatus?: OrderStatus; amendmentId?: string },
    key: string,
    ctx: RequestContext,
  ): Promise<TransitionResult> {
    const owned = await this.prisma.order.count({ where: { id: orderId, customerId } });
    if (owned !== 1) throw orderNotFound();
    return this.run(
      `user:${customerId}`,
      `POST /api/v1/orders/${orderId}/amendment/${decision}`,
      key,
      body,
      (tx) =>
        this.revisions.respond(tx, orderId, customerId, decision, body, ctx.requestId ?? undefined),
    );
  }

  /** D-007: customers cancel free of charge while the order is AWAITING_PAYMENT or PLACED. */
  async cancelByCustomer(
    customerId: string,
    orderId: string,
    body: { expectedStatus?: OrderStatus; note?: string | null },
    key: string,
    ctx: RequestContext,
  ): Promise<TransitionResult> {
    const owned = await this.prisma.order.count({ where: { id: orderId, customerId } });
    if (owned !== 1) throw orderNotFound();
    return this.run(
      `user:${customerId}`,
      `POST /api/v1/orders/${orderId}/cancel`,
      key,
      body,
      (tx) =>
        this.lifecycle.apply(tx, {
          orderId,
          to: 'CANCELLED',
          actor: { type: 'CUSTOMER', id: customerId },
          reasonCode: 'CUSTOMER_REQUEST',
          note: body.note,
          requestId: ctx.requestId,
          expectedStatus: body.expectedStatus,
        }),
    );
  }

  async merchant(
    principal: Principal,
    orderId: string,
    action: 'accept' | 'reject' | 'start-preparing' | 'ready',
    body: ActionBody,
    key: string,
    ctx: RequestContext,
  ): Promise<TransitionResult> {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      select: { storeId: true, version: true },
    });
    if (!order) throw orderNotFound();
    // Same answer (404) for another merchant's order and for an unknown id.
    await this.access.forStore(principal, order.storeId, 'orders.handle', {
      write: true,
      notFound: orderNotFound,
    });
    const to: OrderStatus = {
      accept: 'ACCEPTED' as const,
      reject: 'REJECTED' as const,
      'start-preparing': 'PREPARING' as const,
      ready: 'READY' as const,
    }[action];
    return this.run(
      `user:${principal.userId}`,
      `POST /api/v1/merchant/orders/${orderId}/${action}`,
      key,
      body,
      (tx) =>
        this.lifecycle.apply(tx, {
          orderId,
          to,
          actor: { type: 'MERCHANT', id: principal.userId },
          reasonCode: action === 'reject' ? body.reasonCode : null,
          note: body.note,
          requestId: ctx.requestId,
          expectedStatus: body.expectedStatus,
          expectedVersion: action === 'accept' ? order.version : undefined,
        }),
    );
  }

  /**
   * The orders waiting for an answer in every branch where the member may answer, the most urgent
   * first (T-ORDER-016): what the portal's alert shows on any page.
   */
  async waitingForMember(principal: Principal): Promise<WaitingOrderSummary[]> {
    const storeIds = await this.access.storeIdsWith(principal, 'orders.handle', { write: true });
    if (!storeIds.length) return [];
    const rows = await waitingOrders(this.prisma, storeIds, WAITING_MAX);
    const names = await this.merchants.storeNames([...new Set(rows.map((r) => r.storeId))]);
    return rows.map((r) => ({
      orderId: r.id,
      orderNumber: orderNumberText(r.orderNumber),
      storeId: r.storeId,
      storeName: names.get(r.storeId) ?? '',
      secondsToAccept: r.secondsToAccept,
      secondsToReminder: r.secondsToReminder,
      deliveryWindow: deliveryWindowOf(r),
      startBy: startByOf(r),
    }));
  }

  /**
   * Accepted later orders in the member's branches that are due to start now or soon (D-116):
   * what the portal's start alert shows on any page.
   */
  async toStartForMember(principal: Principal): Promise<OrderToStartSummary[]> {
    const storeIds = await this.access.storeIdsWith(principal, 'orders.handle', { write: true });
    if (!storeIds.length) return [];
    const rows = await ordersToStart(this.prisma, storeIds, START_AHEAD_MINUTES, WAITING_MAX);
    const names = await this.merchants.storeNames([...new Set(rows.map((r) => r.storeId))]);
    return rows.map((r) => ({
      orderId: r.id,
      orderNumber: orderNumberText(r.orderNumber),
      storeId: r.storeId,
      storeName: names.get(r.storeId) ?? '',
      deliveryWindow: deliveryWindowOf(r)!,
      startBy: startByOf(r)!,
      secondsToStart: r.secondsToStart,
    }));
  }

  /**
   * The member's unread alerts about later orders that the customer (D-134) or staff (D-140)
   * cancelled after acceptance, newest first. The branch and capability are checked now, not when the alert was written: a
   * member who no longer handles that branch's orders sees nothing of it.
   */
  async cancelledForMember(principal: Principal): Promise<CancelledOrderAlert[]> {
    const storeIds = new Set(
      await this.access.storeIdsWith(principal, 'orders.handle', { write: true }),
    );
    if (!storeIds.size) return [];
    const unread = await this.notifications.of(
      principal.userId,
      'MERCHANT_WEB',
      [NotificationType.orderCancelledByCustomer, NotificationType.orderCancelledBySupport],
      CANCELLED_READ_MAX,
    );
    const orders = await this.prisma.order.findMany({
      where: {
        id: { in: unread.flatMap((n) => String(n.data['orderId'] ?? '') || []) },
        storeId: { in: [...storeIds] },
      },
      select: {
        id: true,
        orderNumber: true,
        storeId: true,
        closedAt: true,
        windowStart: true,
        windowEnd: true,
        windowTimeZone: true,
      },
    });
    const byId = new Map(orders.map((o) => [o.id, o]));
    const names = await this.merchants.storeNames([...new Set(orders.map((o) => o.storeId))]);
    return unread
      .flatMap((n) => {
        const o = byId.get(String(n.data['orderId']));
        const window = o ? deliveryWindowOf(o) : null;
        if (!o || !window) return [];
        return {
          notificationId: n.id,
          orderId: o.id,
          orderNumber: orderNumberText(o.orderNumber),
          storeId: o.storeId,
          storeName: names.get(o.storeId) ?? '',
          deliveryWindow: window,
          cancelledBy:
            n.type === NotificationType.orderCancelledBySupport
              ? ('SUPPORT' as const)
              : ('CUSTOMER' as const),
          cancelledAt: o.closedAt ?? n.createdAt,
        };
      })
      .slice(0, CANCELLED_MAX);
  }

  /**
   * The branch's orders for the merchant portal: first every order waiting for an answer (PLACED),
   * the earliest deadline first, then the newest 100 of the others. Newer orders therefore never
   * push one that still needs an answer off the board.
   */
  async listForStore(
    principal: Principal,
    storeId: string,
    status?: OrderStatus,
  ): Promise<MerchantOrderSummary[]> {
    await this.access.forStore(principal, storeId, 'orders.handle', { write: false });
    const include = {
      items: { select: { quantity: true } },
      revisions: { orderBy: { revisionNumber: 'desc' as const }, take: 1 },
      amendments: { where: { status: 'PENDING' as const }, take: 1 },
      history: acceptedAtQuery,
    };
    const waiting =
      !status || status === 'PLACED'
        ? await this.prisma.order.findMany({
            where: { storeId, status: 'PLACED' },
            orderBy: [{ acceptanceDeadline: 'asc' }, { id: 'asc' }],
            // Far above what can wait at once: unanswered orders expire within minutes.
            take: WAITING_BOARD_MAX,
            include,
          })
        : [];
    const others =
      status === 'PLACED'
        ? []
        : await this.prisma.order.findMany({
            where: { storeId, status: status ?? { not: 'PLACED' } },
            orderBy: { createdAt: 'desc' },
            take: 100,
            include,
          });
    // Open later orders are old by creation when they fall due: they never drop off either.
    const shown = new Set(others.map((o) => o.id));
    const upcoming =
      status && !OPEN_LATER_BOARD.includes(status)
        ? []
        : await this.prisma.order.findMany({
            where: {
              storeId,
              windowStart: { not: null },
              status: status ?? { in: OPEN_LATER_BOARD },
            },
            orderBy: [{ windowStart: 'asc' }, { id: 'asc' }],
            take: WAITING_BOARD_MAX,
            include,
          });
    return this.summaries([...waiting, ...upcoming.filter((o) => !shown.has(o.id)), ...others]);
  }

  /**
   * The branch's later orders that are still open, the earliest window first (T-ORDER-011): what
   * is coming up, whatever day it was placed.
   */
  async upcomingForStore(principal: Principal, storeId: string): Promise<MerchantOrderSummary[]> {
    await this.access.forStore(principal, storeId, 'orders.handle', { write: false });
    return this.summaries(
      await this.prisma.order.findMany({
        where: {
          storeId,
          windowStart: { not: null },
          status: { in: ['PLACED', ...OPEN_LATER_BOARD] },
        },
        orderBy: [{ windowStart: 'asc' }, { id: 'asc' }],
        take: WAITING_BOARD_MAX,
        include: {
          items: { select: { quantity: true } },
          revisions: { orderBy: { revisionNumber: 'desc' }, take: 1 },
          history: acceptedAtQuery,
        },
      }),
    );
  }

  /**
   * The branch's open later orders a closure between [from] and [to] would affect; without a
   * period, all of them (before pausing the branch). Saving a closure or a pause cancels none of
   * them (D-108).
   */
  async affectedForStore(
    principal: Principal,
    storeId: string,
    period?: { startsAt: Date; endsAt: Date },
  ): Promise<MerchantOrderSummary[]> {
    await this.access.forStore(principal, storeId, 'store.hours', { write: false });
    const open = await this.upcomingForStore(principal, storeId);
    if (!period) return open;
    return open.filter((o) =>
      // Closed at any time between having to start and the end of the window.
      o.deliveryWindow && o.startBy
        ? period.startsAt < o.deliveryWindow.endsAt && o.startBy < period.endsAt
        : false,
    );
  }

  private async summaries(rows: SummaryRow[]): Promise<MerchantOrderSummary[]> {
    const now = await this.dbNow();
    const ids = rows.map((o) => o.id);
    const delivery = await this.deliveries.statusByOrder(ids);
    const incidents = await this.deliveries.incidentsByOrder(ids);
    const refunds = await this.refunds.statusByOrder(ids);
    return rows.map((o) =>
      summary(
        o,
        o.revisions[0]
          ? revisionLines(o.revisions[0].lines).reduce((n, l) => n + l.quantity, 0)
          : units(o.items),
        acceptedAtOf(o),
        now,
        delivery.get(o.id),
        incidents.get(o.id),
        o.revisions[0]?.payableMinor,
        refunds.get(o.id),
      ),
    );
  }

  /** One order of a branch the member works in (404 for any other order). */
  async detailForMerchant(principal: Principal, orderId: string): Promise<MerchantOrderDetail> {
    const o = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: {
        items: { orderBy: { position: 'asc' }, include: { options: true } },
        payments: { orderBy: { createdAt: 'desc' }, take: 1 },
        history: { orderBy: { createdAt: 'asc' } },
        revisions: { orderBy: { revisionNumber: 'desc' }, take: 1 },
        amendments: { where: { status: 'PENDING' }, take: 1 },
      },
    });
    if (!o) throw orderNotFound();
    await this.access.forStore(principal, o.storeId, 'orders.handle', {
      write: false,
      notFound: orderNotFound,
    });
    const payment = o.payments[0];
    const revision = o.revisions[0];
    const effectiveLines = new Map(
      revision ? revisionLines(revision.lines).map((l) => [l.orderItemId, l]) : [],
    );
    return {
      ...summary(
        o,
        revision
          ? revisionLines(revision.lines).reduce((n, l) => n + l.quantity, 0)
          : units(o.items),
        o.history.findLast((h) => h.toStatus === 'ACCEPTED')?.createdAt ?? null,
        await this.dbNow(),
        (await this.deliveries.statusByOrder([o.id])).get(o.id),
        (await this.deliveries.incidentsByOrder([o.id])).get(o.id),
        revision?.payableMinor,
        (await this.refunds.statusByOrder([o.id])).get(o.id),
      ),
      storeId: o.storeId,
      deliveryMode: o.deliveryMode,
      missingItemsPolicy: o.missingItemsPolicy,
      pendingAmendment: o.amendments[0]
        ? {
            id: o.amendments[0].id,
            deadlineAt: o.amendments[0].deadlineAt,
            proposedPayableMinor: o.amendments[0].payableMinor.toString(),
          }
        : null,
      items: o.items.map((i) => ({
        orderItemId: i.id,
        productName: i.productName,
        variantName: i.variantName,
        options: i.options.map((op) => ({
          groupName: op.groupName,
          name: op.name,
          priceMinor: op.priceMinor.toString(),
        })),
        quantity: effectiveLines.get(i.id)?.quantity ?? i.quantity,
        unitPriceMinor: i.unitPriceMinor.toString(),
        lineTotalMinor: effectiveLines.get(i.id)?.lineTotalMinor ?? i.lineTotalMinor.toString(),
      })),
      totals: {
        itemsSubtotalMinor: (revision?.itemsSubtotalMinor ?? o.itemsSubtotalMinor).toString(),
        merchantDiscountMinor: (
          revision?.merchantDiscountMinor ?? o.merchantDiscountMinor
        ).toString(),
        platformDiscountMinor: (
          revision?.platformDiscountMinor ?? o.platformDiscountMinor
        ).toString(),
        deliveryFeeMinor: (revision?.deliveryFeeMinor ?? o.deliveryFeeMinor).toString(),
        cashRoundingMinor: (revision?.cashRoundingMinor ?? o.cashRoundingMinor).toString(),
        payableMinor: (revision?.payableMinor ?? o.payableMinor).toString(),
      },
      payment: payment
        ? {
            method: payment.method,
            status: payment.status,
            expectedMinor: payment.expectedMinor.toString(),
          }
        : null,
      closedReason: o.closedReason,
      history: o.history.map((h) => ({
        toStatus: h.toStatus,
        actorType: h.actorType,
        reasonCode: h.reasonCode,
        createdAt: h.createdAt,
      })),
    };
  }

  private async dbNow(): Promise<Date> {
    const rows = await this.prisma.$queryRaw<{ now: Date }[]>`SELECT now() AS now`;
    return rows[0]!.now;
  }

  private async run(
    scope: string,
    operation: string,
    key: string,
    body: unknown,
    work: (tx: TransactionClient) => Promise<TransitionResult>,
  ): Promise<TransitionResult> {
    const result = await this.idempotency.execute<TransitionResult>(
      { scope, operation, key, requestHash: hashRequest(body ?? {}) },
      async (tx) => ({ status: 200, body: await work(tx) }),
    );
    return result.body;
  }
}

function summary(
  o: {
    id: string;
    orderNumber: number;
    status: OrderStatus;
    version: number;
    currency: string;
    payableMinor: bigint;
    paymentMethod: string;
    placedAt: Date | null;
    acceptanceDeadline: Date | null;
    notes: string | null;
    windowStart: Date | null;
    windowEnd: Date | null;
    windowTimeZone: string | null;
    travelAllowanceMinutes: number | null;
    prepTimeMinutes: number;
    cancellationDeadline: Date | null;
    arrivalFromMinutes: number | null;
    arrivalToMinutes: number | null;
  },
  itemCount: number,
  acceptedAt: Date | null,
  now: Date,
  delivery: DeliveryStatus | undefined,
  incident?: DeliveryIncidentSummary,
  effectivePayableMinor?: bigint,
  refund?: RefundStatus,
): MerchantOrderSummary {
  return {
    id: o.id,
    orderNumber: orderNumberText(o.orderNumber),
    status: o.status,
    customerStatus: customerStatusOf({
      order: o.status,
      delivery,
      refund,
      later: o.windowStart !== null,
    }).customerStatus,
    deliveryStatus: delivery ?? null,
    deliveryIncident: incident
      ? { cause: incident.cause, open: incident.open, returnConfirmed: incident.returnConfirmed }
      : null,
    version: o.version,
    currency: o.currency,
    payableMinor: (effectivePayableMinor ?? o.payableMinor).toString(),
    confirmedPayableMinor: o.payableMinor.toString(),
    paymentMethod: o.paymentMethod,
    itemCount,
    placedAt: o.placedAt,
    acceptanceDeadline: o.acceptanceDeadline,
    secondsToAccept:
      o.status === 'PLACED' && o.acceptanceDeadline
        ? Math.max(0, Math.floor((o.acceptanceDeadline.getTime() - now.getTime()) / 1000))
        : null,
    notes: o.notes,
    deliveryWindow: deliveryWindowOf(o),
    cancellationDeadline: o.cancellationDeadline,
    startBy: startByOf(o),
    arrival: orderArrival({ ...o, acceptedAt }, now),
  };
}

const units = (items: { quantity: number }[]) => items.reduce((n, i) => n + i.quantity, 0);
