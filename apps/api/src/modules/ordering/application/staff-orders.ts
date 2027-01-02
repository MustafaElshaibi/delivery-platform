import { Inject, Injectable } from '@nestjs/common';
import { type OrderArrival, orderArrival } from '../domain/order-arrival.js';
import { APP_ENV } from '../../../config/config.module.js';
import type { AppEnv } from '../../../config/env.js';
import { DomainError } from '../../../common/errors/domain-error.js';
import type { CancellationPaymentConsequence } from '../../../generated/prisma/client.js';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { IdempotencyService } from '../../../platform/idempotency/idempotency.service.js';
import { hashRequest } from '../../../platform/idempotency/request-hash.js';
import { DeliveryService } from '../../delivery/delivery.public.js';
import {
  AccountQueries,
  normalizePhone,
  type Principal,
  type RequestContext,
} from '../../identity/identity.public.js';
import { MarketQueries } from '../../geo/geo.public.js';
import { InventoryService } from '../../inventory/inventory.public.js';
import { LaterOrders, MerchantQueries, type WindowView } from '../../merchants/merchants.public.js';
import {
  type ClosingConsequence,
  OnlinePaymentsService,
  PaymentsService,
  RefundsService,
} from '../../payments/payments.public.js';
import {
  customerStatusOf,
  type DeliveryStatus,
  isTerminal,
  ORDER_STATUSES,
  type OrderStatus,
} from '../domain/order-state.js';
import { type LaterIssue, laterIssues, LATER_OPEN_STATUSES } from '../domain/later-order.js';
import { asciiSearchText, orderNumberText, parseOrderNumber } from '../domain/order-number.js';
import { deliveryWindowOf, startByOf } from './delivery-window.js';
import { OrderLifecycle, type TransitionResult } from './order-lifecycle.js';
import { acceptedAtOf, acceptedAtQuery, orderNotFound, OrderService } from './order.service.js';
import { lateOrders } from './late-orders.js';
import { waitingOrders } from './waiting-orders.js';

/** Why staff cancel an order (D-007). Never `CUSTOMER_REQUEST`: that is the customer's own act. */
export const STAFF_CANCEL_REASONS = [
  'CUSTOMER_ASKED_SUPPORT',
  'STORE_CANNOT_FULFIL',
  'NO_COURIER_AVAILABLE',
  'DUPLICATE_ORDER',
  'SUSPECTED_FRAUD',
  'OTHER',
] as const;
export type StaffCancelReason = (typeof STAFF_CANCEL_REASONS)[number];

export const INVENTORY_CHOICES = ['RELEASE', 'WRITE_OFF'] as const;
export type InventoryChoice = (typeof INVENTORY_CHOICES)[number];

export const RESPONSIBLE_PARTIES = [
  'UNDETERMINED',
  'CUSTOMER',
  'MERCHANT',
  'COURIER',
  'PLATFORM',
] as const;

/** Order states staff may cancel (D-007 matrix); READY only while the goods are at the store. */
const STAFF_CANCELLABLE: readonly OrderStatus[] = [
  'AWAITING_PAYMENT',
  'PLACED',
  'ACCEPTED',
  'PREPARING',
  'READY',
];
const NOT_PREPARED: readonly OrderStatus[] = ['AWAITING_PAYMENT', 'PLACED'];
const DELIVERY_BEFORE_PICKUP = ['PENDING', 'SEARCHING', 'ASSIGNED', 'AT_STORE'];

export interface StaffCancelBody {
  reasonCode: StaffCancelReason;
  note: string;
  /** Prepared goods: back on sale (RELEASE) or removed from stock (WRITE_OFF). Required. */
  inventory: InventoryChoice;
  /** Usually left undetermined until reviewed (D-007: never assumed). */
  responsibleParty?: (typeof RESPONSIBLE_PARTIES)[number];
  expectedStatus?: OrderStatus;
}

export interface StaffOrderRow {
  id: string;
  orderNumber: string;
  status: OrderStatus;
  customerStatus: string;
  deliveryStatus: string | null;
  storeId: string;
  storeName: string;
  marketId: string;
  paymentMethod: string;
  currency: string;
  /** Minor digits of [currency], so the console formats amounts without guessing. */
  currencyExponent: number;
  payableMinor: string;
  placedAt: Date | null;
  createdAt: Date;
  /** The delivery window of an order for a later time; null for an order for now. */
  deliveryWindow: WindowView | null;
  /** The arrival time the customer was shown (D-175). */
  arrival: OrderArrival | null;
}

export interface StaffOrderPage {
  items: StaffOrderRow[];
  /** Pass as `cursor` for the next (older) page; null on the last page. */
  nextCursor: string | null;
}

export interface StaffWaitingOrder {
  id: string;
  orderNumber: string;
  storeId: string;
  storeName: string;
  storePhone: string | null;
  placedAt: Date;
  secondsToAccept: number;
  reminderDue: boolean;
  deliveryWindow: WindowView | null;
}

export interface StaffLateOrder {
  id: string;
  orderNumber: string;
  status: OrderStatus;
  storeId: string;
  storeName: string;
  storePhone: string | null;
  courierName: string | null;
  deliveryStatus: string | null;
  latest: Date;
  minutesLate: number;
}

export interface StaffLateOrders {
  items: StaffLateOrder[];
  storePhoneVisible: boolean;
  /** More orders are late than the list shows. */
  truncated: boolean;
}

export interface StaffLaterOrder {
  id: string;
  orderNumber: string;
  status: OrderStatus;
  storeId: string;
  storeName: string;
  storePhone: string | null;
  deliveryStatus: string | null;
  deliveryWindow: WindowView;
  startBy: Date;
  issues: LaterIssue[];
}

export interface StaffLaterOrders {
  items: StaffLaterOrder[];
  storePhoneVisible: boolean;
  /** More open later orders exist than were examined. */
  truncated: boolean;
}

export interface StaffWaitingOrders {
  items: StaffWaitingOrder[];
  storePhoneVisible: boolean;
  /** More orders wait than the list shows. */
  truncated: boolean;
}

export interface StaffOrderFilter {
  status?: OrderStatus;
  storeId?: string;
  marketId?: string;
  /** Only orders for a later time. */
  later?: boolean;
  /** An order number, the end of an order id (4–36 characters) or the customer's phone. */
  q?: string;
  cursor?: string;
  limit?: number;
}

const PAGE = 50;
const WAITING_MAX = 100;
const LATE_MAX = 100;
const LATER_MAX = 1000;
const LATER_WATCHED = LATER_OPEN_STATUSES.filter((s) => s !== 'AWAITING_PAYMENT');
const REF = /^[0-9a-f-]{4,36}$/;

const CONSEQUENCE: Record<ClosingConsequence, CancellationPaymentConsequence> = {
  VOIDED: 'ONLINE_VOIDED',
  REFUND_REQUESTED: 'ONLINE_REFUND_REQUESTED',
  PENDING_RECONCILIATION: 'ONLINE_PENDING_RECONCILIATION',
};

const invalid = (field: string, issue: string, code = 'VALIDATION_FAILED') =>
  new DomainError('INVALID_INPUT', code, 'Some fields are not valid.', [{ field, issue }]);

/**
 * The order monitor and staff cancellation (T-WEB-003, T-ORDER-005; D-007, cross-domain matrix
 * row 10). Listing shows no customer contact; opening one order does and is audited (D-023).
 * Cancellation after acceptance is one transaction: the order (locked first), the delivery
 * (offers withdrawn, courier released, PIN void; refused after pickup), the stock (released or
 * written off, an explicit choice), the payment, the D-007 record and the audit. A cash obligation
 * is voided; an online one is voided or expired if unpaid, or refunded if captured (ADR-0036 §4.3).
 */
@Injectable()
export class StaffOrders {
  constructor(
    private readonly prisma: PrismaService,
    private readonly idempotency: IdempotencyService,
    private readonly lifecycle: OrderLifecycle,
    private readonly orders: OrderService,
    private readonly deliveries: DeliveryService,
    private readonly inventory: InventoryService,
    private readonly payments: PaymentsService,
    private readonly onlinePayments: OnlinePaymentsService,
    private readonly refunds: RefundsService,
    private readonly merchants: MerchantQueries,
    private readonly audit: AuditLogService,
    private readonly markets: MarketQueries,
    private readonly laterOrders: LaterOrders,
    private readonly accounts: AccountQueries,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  async list(filter: StaffOrderFilter): Promise<StaffOrderPage> {
    const limit = Math.min(Math.max(filter.limit ?? PAGE, 1), 100);
    if (filter.status && !ORDER_STATUSES.includes(filter.status)) {
      throw invalid('status', ORDER_STATUSES.join(', '));
    }
    const where: NonNullable<Parameters<PrismaService['order']['findMany']>[0]>['where'] = {
      ...(filter.status ? { status: filter.status } : {}),
      ...(filter.storeId ? { storeId: filter.storeId } : {}),
      ...(filter.marketId ? { marketId: filter.marketId } : {}),
      ...(filter.later ? { windowStart: { not: null } } : {}),
    };
    const q = filter.q ? asciiSearchText(filter.q) : '';
    if (q) {
      const ref = q.replace(/^#/, '').toLowerCase();
      if (REF.test(ref)) {
        // An order reference is the end of its id. This scans ids (bounded by the LIMIT); fine
        // for the pilot, an indexed reference column would replace it at scale.
        const ids = await this.prisma.$queryRaw<{ id: string }[]>`
          SELECT id FROM orders WHERE id::text LIKE ${'%' + ref}
           ORDER BY created_at DESC LIMIT 200`;
        const byId = { id: { in: ids.map((r) => r.id) } };
        const number = parseOrderNumber(q);
        // Eight digits are an order number; the id search of before still applies to them too.
        where.AND = [number === null ? byId : { OR: [{ orderNumber: number }, byId] }];
      } else {
        let phone: string;
        try {
          phone = normalizePhone(q, this.env.DEFAULT_PHONE_REGION);
        } catch {
          throw invalid('q', 'an order number or a phone number', 'INVALID_SEARCH');
        }
        where.contactPhone = phone;
      }
    }
    if (filter.cursor) {
      const at = await this.prisma.order.findUnique({
        where: { id: filter.cursor },
        select: { id: true, createdAt: true },
      });
      if (!at) throw invalid('cursor', 'unknown', 'INVALID_CURSOR');
      where.OR = [
        { createdAt: { lt: at.createdAt } },
        { createdAt: at.createdAt, id: { lt: at.id } },
      ];
    }
    const rows = await this.prisma.order.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      select: {
        id: true,
        orderNumber: true,
        status: true,
        storeId: true,
        marketId: true,
        paymentMethod: true,
        currency: true,
        payableMinor: true,
        placedAt: true,
        createdAt: true,
        windowStart: true,
        windowEnd: true,
        windowTimeZone: true,
        arrivalFromMinutes: true,
        arrivalToMinutes: true,
        history: acceptedAtQuery,
      },
    });
    const now = new Date();
    const page = rows.slice(0, limit);
    const names = await this.merchants.storeNames([...new Set(page.map((r) => r.storeId))]);
    const delivery = await this.deliveries.statusByOrder(page.map((r) => r.id));
    const exponents = await this.exponentsOf(page.map((r) => r.marketId));
    const refunds = await this.refunds.statusByOrder(page.map((r) => r.id));
    return {
      items: page.map((r) => {
        const d = delivery.get(r.id) as DeliveryStatus | undefined;
        return {
          id: r.id,
          orderNumber: orderNumberText(r.orderNumber),
          status: r.status,
          customerStatus: customerStatusOf({
            order: r.status,
            delivery: d,
            refund: refunds.get(r.id),
            later: r.windowStart !== null,
          }).customerStatus,
          deliveryStatus: d ?? null,
          storeId: r.storeId,
          storeName: names.get(r.storeId) ?? '',
          marketId: r.marketId,
          paymentMethod: r.paymentMethod,
          currency: r.currency,
          currencyExponent: exponents.get(r.marketId) ?? 0,
          payableMinor: r.payableMinor.toString(),
          placedAt: r.placedAt,
          createdAt: r.createdAt,
          deliveryWindow: deliveryWindowOf(r),
          arrival: orderArrival({ ...r, acceptedAt: acceptedAtOf(r) }, now),
        };
      }),
      nextCursor: rows.length > limit ? (page[page.length - 1]?.id ?? null) : null,
    };
  }

  /**
   * Orders whose store has not answered, the overdue reminders first, so staff can call
   * (T-ORDER-016). The store's phone is given only to [seesStorePhone]: Operations and Support
   * (D-121). No customer data.
   */
  async waiting(seesStorePhone: boolean): Promise<StaffWaitingOrders> {
    const rows = await waitingOrders(this.prisma, null, WAITING_MAX + 1);
    const page = rows.slice(0, WAITING_MAX);
    const stores = await this.merchants.storeContacts([...new Set(page.map((r) => r.storeId))]);
    return {
      items: page.map((r) => ({
        id: r.id,
        orderNumber: orderNumberText(r.orderNumber),
        storeId: r.storeId,
        storeName: stores.get(r.storeId)?.name ?? '',
        storePhone: seesStorePhone ? (stores.get(r.storeId)?.phone ?? null) : null,
        placedAt: r.placedAt,
        secondsToAccept: r.secondsToAccept,
        reminderDue: r.secondsToReminder === 0,
        deliveryWindow: deliveryWindowOf(r),
      })),
      storePhoneVisible: seesStorePhone,
      truncated: rows.length > WAITING_MAX,
    };
  }

  /**
   * Open orders past the arrival time their customer was shown, the most late first (D-175).
   * Staff decide what to do: nothing happens by itself. No customer data.
   */
  async late(seesStorePhone: boolean): Promise<StaffLateOrders> {
    const rows = await lateOrders(this.prisma, LATE_MAX + 1);
    const page = rows.slice(0, LATE_MAX);
    const [stores, delivery] = await Promise.all([
      this.merchants.storeContacts([...new Set(page.map((r) => r.storeId))]),
      this.deliveries.courierByOrder(page.map((r) => r.id)),
    ]);
    const couriers = await this.accounts.people(
      [...delivery.values()].flatMap((d) => d.courierId ?? []),
    );
    return {
      items: page.map((r) => {
        const d = delivery.get(r.id);
        return {
          id: r.id,
          orderNumber: orderNumberText(r.orderNumber),
          status: r.status,
          storeId: r.storeId,
          storeName: stores.get(r.storeId)?.name ?? '',
          storePhone: seesStorePhone ? (stores.get(r.storeId)?.phone ?? null) : null,
          courierName: (d?.courierId && couriers.get(d.courierId)?.displayName) || null,
          deliveryStatus: d?.status ?? null,
          latest: r.latest,
          minutesLate: r.minutesLate,
        };
      }),
      storePhoneVisible: seesStorePhone,
      truncated: rows.length > LATE_MAX,
    };
  }

  /**
   * Open later orders somebody should look at (T-ORDER-011): unanswered past the reminder, not
   * started when they had to be, without a courier when one should be on the way, or of a store
   * that is now closed or stopped. Nothing is cancelled by itself (D-108, D-110). No customer
   * data.
   */
  async laterAttention(seesStorePhone: boolean): Promise<StaffLaterOrders> {
    const rows = await this.prisma.order.findMany({
      where: { windowStart: { not: null }, status: { in: LATER_WATCHED } },
      orderBy: [{ windowStart: 'asc' }, { id: 'asc' }],
      take: LATER_MAX + 1,
      include: { amendments: { where: { status: 'PENDING' }, take: 1, select: { id: true } } },
    });
    const page = rows.slice(0, LATER_MAX);
    const now = (await this.prisma.$queryRaw<{ now: Date }[]>`SELECT now() AS now`)[0]!.now;
    const storeIds = [...new Set(page.map((r) => r.storeId))];
    const [stores, contacts, delivery] = await Promise.all([
      this.laterOrders.availability(storeIds, now),
      this.merchants.storeContacts(storeIds),
      this.deliveries.escalatedByOrder(page.map((r) => r.id)),
    ]);
    const items = page.flatMap((r) => {
      const window = deliveryWindowOf(r)!;
      const issues = laterIssues({
        status: r.status,
        now,
        windowStart: r.windowStart!,
        windowEnd: r.windowEnd!,
        reminderAt: r.reminderAt,
        customerDeciding: r.amendments.length > 0,
        acceptanceDeadline: r.acceptanceDeadline,
        travelAllowanceMinutes: r.travelAllowanceMinutes!,
        prepTimeMinutes: r.prepTimeMinutes,
        delivery: delivery.get(r.id),
        store: stores.get(r.storeId) ?? { active: false, closures: [] },
      });
      if (!issues.length) return [];
      return [
        {
          id: r.id,
          orderNumber: orderNumberText(r.orderNumber),
          status: r.status,
          storeId: r.storeId,
          storeName: contacts.get(r.storeId)?.name ?? '',
          storePhone: seesStorePhone ? (contacts.get(r.storeId)?.phone ?? null) : null,
          deliveryStatus: delivery.get(r.id)?.status ?? null,
          deliveryWindow: window,
          startBy: startByOf(r)!,
          issues,
        },
      ];
    });
    return { items, storePhoneVisible: seesStorePhone, truncated: rows.length > LATER_MAX };
  }

  /** One order with its customer contact, history, delivery and cancellation; audited (D-023). */
  async view(orderId: string, actor: { userId: string; requestId: string | null }) {
    const order = await this.orders.viewForStaff(orderId);
    const [history, cancellation, delivery] = await Promise.all([
      this.prisma.orderStatusHistory.findMany({
        where: { orderId },
        orderBy: { createdAt: 'asc' },
        select: {
          fromStatus: true,
          toStatus: true,
          actorType: true,
          reasonCode: true,
          note: true,
          createdAt: true,
        },
      }),
      this.prisma.orderCancellation.findUnique({ where: { orderId } }),
      this.deliveries.summaryForOrder(orderId),
    ]);
    await this.audit.record({
      actorType: 'USER',
      actorId: actor.userId,
      action: 'order.viewed',
      resourceType: 'order',
      resourceId: orderId,
      requestId: actor.requestId,
    });
    const deliveryStatus = delivery?.status ?? null;
    const exponent = (await this.exponentsOf([order.marketId])).get(order.marketId) ?? 0;
    return {
      ...order,
      currencyExponent: exponent,
      history,
      delivery,
      cancellation: cancellation
        ? {
            fromStatus: cancellation.fromStatus,
            actorType: cancellation.actorType,
            actorId: cancellation.actorId,
            reasonCode: cancellation.reasonCode,
            note: cancellation.note,
            inventoryDisposition: cancellation.inventoryDisposition,
            paymentConsequence: cancellation.paymentConsequence,
            deliveryStatus: cancellation.deliveryStatus,
            courierId: cancellation.courierId,
            responsibleParty: cancellation.responsibleParty,
            compensationReview: cancellation.compensationReview,
            createdAt: cancellation.createdAt,
          }
        : null,
      // What the console may offer; the cancel route re-checks everything under lock.
      canCancel:
        STAFF_CANCELLABLE.includes(order.status) &&
        (deliveryStatus === null || DELIVERY_BEFORE_PICKUP.includes(deliveryStatus)),
      inventoryChoiceNeeded: !NOT_PREPARED.includes(order.status),
    };
  }

  private async exponentsOf(marketIds: readonly string[]): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    for (const id of new Set(marketIds)) {
      const m = await this.markets.get(id);
      if (m) out.set(id, m.currencyExponent);
    }
    return out;
  }

  async cancel(
    principal: Principal,
    orderId: string,
    body: StaffCancelBody,
    key: string,
    ctx: RequestContext,
  ): Promise<TransitionResult> {
    const result = await this.idempotency.execute<TransitionResult>(
      {
        scope: `user:${principal.userId}`,
        operation: `POST /api/v1/admin/orders/${orderId}/cancel`,
        key,
        requestHash: hashRequest(body),
      },
      async (tx) => ({
        status: 200,
        body: await this.cancelInTx(tx, principal, orderId, body, ctx),
      }),
    );
    return result.body;
  }

  private async cancelInTx(
    tx: TransactionClient,
    principal: Principal,
    orderId: string,
    body: StaffCancelBody,
    ctx: RequestContext,
  ): Promise<TransitionResult> {
    const order = await tx.order.findUnique({
      where: { id: orderId },
      select: { paymentMethod: true },
    });
    if (!order) throw orderNotFound();
    const note = body.note.trim();
    const actorType = principal.roles.some((r) => r === 'SUPER_ADMIN' || r === 'OPS_ADMIN')
      ? 'ADMIN'
      : 'SUPPORT';
    // Locks the order row and validates the move (D-007 matrix; a stale view is a 409).
    const moved = await this.lifecycle.apply(tx, {
      orderId,
      to: 'CANCELLED',
      actor: { type: actorType, id: principal.userId },
      reasonCode: body.reasonCode,
      note,
      requestId: ctx.requestId,
      expectedStatus: body.expectedStatus,
    });
    const prepared = !NOT_PREPARED.includes(moved.from);
    if (!prepared && body.inventory === 'WRITE_OFF') {
      throw invalid('inventory', 'nothing was prepared before the store accepted: RELEASE');
    }
    // Then the delivery (refused after pickup: the whole cancellation rolls back).
    const delivery = await this.deliveries.cancelForOrder(tx, orderId, {
      type: actorType,
      id: principal.userId,
      reasonCode: body.reasonCode,
    });
    if (prepared) {
      // apply() releases and voids only for orders that were never accepted; here staff choose.
      if (body.inventory === 'WRITE_OFF') {
        await this.inventory.writeOff(tx, orderId, `STAFF_CANCEL:${body.reasonCode}`);
      } else {
        await this.inventory.release(tx, orderId, `STAFF_CANCEL:${body.reasonCode}`);
      }
      await this.payments.voidCash(tx, orderId, body.reasonCode);
      // apply() did this for an order that was never accepted; a captured payment is refunded.
      await this.onlinePayments.onOrderClosed(tx, orderId, {
        to: 'CANCELLED',
        reasonCode: body.reasonCode,
      });
    }
    const paymentConsequence: CancellationPaymentConsequence =
      order.paymentMethod === 'CASH'
        ? 'CASH_VOIDED'
        : CONSEQUENCE[await this.onlinePayments.closingConsequence(tx, orderId)];
    await tx.orderCancellation.create({
      data: {
        orderId,
        fromStatus: moved.from,
        actorType,
        actorId: principal.userId,
        reasonCode: body.reasonCode,
        note,
        inventoryDisposition: body.inventory === 'WRITE_OFF' ? 'WRITTEN_OFF' : 'RELEASED',
        paymentConsequence,
        deliveryId: delivery?.deliveryId ?? null,
        deliveryStatus: delivery?.status ?? null,
        courierId: delivery?.courierId ?? null,
        responsibleParty: body.responsibleParty ?? 'UNDETERMINED',
        requestId: ctx.requestId ?? null,
      },
    });
    await this.audit.record(
      {
        actorType: 'USER',
        actorId: principal.userId,
        action: 'order.cancelled_by_staff',
        resourceType: 'order',
        resourceId: orderId,
        requestId: ctx.requestId ?? null,
        metadata: {
          from: moved.from,
          reasonCode: body.reasonCode,
          inventory: body.inventory,
          paymentConsequence,
          deliveryStatus: delivery?.status ?? null,
          courierId: delivery?.courierId ?? null,
        },
      },
      tx,
    );
    if (!isTerminal(moved.to)) throw new Error('a cancellation must end the order');
    return moved;
  }
}
