import { Inject, Injectable } from '@nestjs/common';
import { APP_ENV } from '../../../config/config.module.js';
import type { AppEnv } from '../../../config/env.js';
import {
  assertUnderHourlyQuota,
  quotaWindowStart,
} from '../../../platform/rate-limit/account-quota.js';
import { PolicyResolver } from '../../configuration/configuration.public.js';
import { DomainError } from '../../../common/errors/domain-error.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { IdempotencyService } from '../../../platform/idempotency/idempotency.service.js';
import { hashRequest } from '../../../platform/idempotency/request-hash.js';
import { OutboxWriter } from '../../../platform/messaging/outbox.writer.js';
import { AddressQueries } from '../../customers/customers.public.js';
import { AccountQueries, type RequestContext } from '../../identity/identity.public.js';
import { InventoryService, unitKey } from '../../inventory/inventory.public.js';
import { DeliveryService } from '../../delivery/delivery.public.js';
import {
  type DeliveryProvider,
  deliveryProviderOf,
  laterReminderAt,
  MerchantQueries,
  StoreService,
  type WindowView,
} from '../../merchants/merchants.public.js';
import {
  CashAnswerService,
  type CashCheckView,
  OnlinePaymentsService,
  PaymentsService,
  RefundsService,
} from '../../payments/payments.public.js';
import {
  type PaymentMethodValue,
  type PricedQuote,
  QuoteService,
} from '../../pricing/pricing.public.js';
import {
  isPromoRefusal,
  PromotionPricing,
  PromotionRedemptions,
} from '../../promotions/promotions.public.js';
import { customerStatusOf, type OrderStatus } from '../domain/order-state.js';
import { CartService } from './cart.service.js';
import { orderNumberText } from '../domain/order-number.js';
import type { DeliveryInstruction } from '../domain/delivery-instructions.js';
import { checkPaysWith } from '../domain/pays-with.js';
import { revisionLines } from '../domain/order-revision.js';
import { type OrderArrival, orderArrival } from '../domain/order-arrival.js';
import { orderTimeline, readyAround } from '../domain/order-timeline.js';
import { addressNotFound, CheckoutService } from './checkout.service.js';
import { deliveryWindowOf } from './delivery-window.js';

export interface PlaceOrderInput {
  quoteId: string;
  addressId: string;
  paymentMethod: PaymentMethodValue;
  notes?: string | null;
  missingItemsPolicy?: 'REMOVE_AND_CONTINUE' | 'ASK_ME' | 'CANCEL_ORDER' | null;
  /** Cash only: which note the customer will pay with (null or absent: not said). */
  customerPaysWithMinor?: string | null;
  deliveryInstructions?: DeliveryInstruction[];
}

export interface OrderView {
  id: string;
  /** The reference people read out (ADR-0050); routes use [id]. */
  orderNumber: string;
  storeId: string;
  storeName: string;
  /** Who sells, as recorded on the order (T-ORDER-014). */
  seller: { storeName: string; storeNameAr: string | null };
  deliveryProvider: DeliveryProvider;
  status: OrderStatus;
  customerStatus: string;
  /** True while a courier holds the delivery before pickup (customer-status rule 12). */
  courierAssigned?: boolean;
  deliveryStatus: string | null;
  version: number;
  paymentMethod: 'CASH' | 'ONLINE';
  currency: string;
  confirmedPayableMinor: string;
  pendingAmendment: {
    id: string;
    deadlineAt: Date;
    /** What happens without an answer, as snapshotted on the proposal. */
    onExpiry: 'CANCEL' | 'REMOVE_AND_CONTINUE';
    proposedPayableMinor: string;
    proposedDiscountMinor: string;
    lines: {
      orderItemId: string;
      quantity: number;
      lineTotalMinor: string;
      discountShareMinor: string;
    }[];
  } | null;
  items: {
    orderItemId: string;
    productId: string | null;
    variantId: string | null;
    productName: string;
    productNameAr: string | null;
    variantName: string | null;
    options: { groupName: string; name: string; priceMinor: string }[];
    quantity: number;
    unitPriceMinor: string;
    lineTotalMinor: string;
    /** This line's part of the discount (ADR-0048). */
    discountShareMinor: string;
  }[];
  /** What the order's discount is called; who pays for it is not shown to the customer. */
  discount: { label: string; labelAr: string | null; amountMinor: string } | null;
  totals: {
    itemsSubtotalMinor: string;
    discountMinor: string;
    deliveryFeeMinor: string;
    serviceFeeMinor: string;
    taxMinor: string;
    exactPayableMinor: string;
    cashRoundingMinor: string;
    payableMinor: string;
  };
  address: {
    label: string;
    details: string;
    courierNotes: string | null;
    deliveryInstructions: DeliveryInstruction[];
    contactName: string | null;
    contactPhone: string;
    location: { lat: number; lng: number };
  };
  notes: string | null;
  missingItemsPolicy: string | null;
  payment: { method: string; status: string; expectedMinor: string } | null;
  customerPaysWithMinor: string | null;
  /** The customer chose "the exact amount": show the choice, not the old number. */
  customerPaysExact: boolean;
  /** The recorded cash and the customer's answer, once collected (T-PAY-CASH-005). */
  cashCheck: CashCheckView | null;
  placedAt: Date | null;
  acceptanceDeadline: Date | null;
  closedReason: string | null;
  createdAt: Date;
  /** The chosen window of an order for a later time; null for an order for now. */
  deliveryWindow: WindowView | null;
  /** Until when a later order can be cancelled free after acceptance (D-109). */
  cancellationDeadline: Date | null;
  /** Whether the customer can cancel it themself now. */
  customerCanCancel: boolean;
  /** About when the store will have it ready ({@link readyAround}). */
  readyAround: Date | null;
  /** The arrival time shown when ordering ({@link orderArrival}). */
  arrival: OrderArrival | null;
}

export interface OrderSummary {
  id: string;
  orderNumber: string;
  storeId: string;
  storeName: string;
  storeNameAr: string | null;
  storeLogoUrl: string | null;
  /** Icon key of the store's type, for a store without a logo. */
  storeIcon: string;
  /** What is still in the order: names as sold, quantities after changes. */
  items: { name: string; nameAr: string | null; quantity: number }[];
  /** About when the store will have it ready ({@link readyAround}). */
  readyAround: Date | null;
  /** The arrival time shown when ordering ({@link orderArrival}). */
  arrival: OrderArrival | null;
  status: OrderStatus;
  customerStatus: string;
  currency: string;
  currencyExponent: number;
  payableMinor: string;
  confirmedPayableMinor: string;
  createdAt: Date;
  deliveryWindow: WindowView | null;
}

const ACTIVE_CASH_STATUSES: OrderStatus[] = ['PLACED', 'ACCEPTED', 'PREPARING', 'READY'];

/** When the store accepted: {@link acceptedAtOf} reads it. */
export const acceptedAtQuery = {
  where: { toStatus: 'ACCEPTED' as const },
  orderBy: { createdAt: 'desc' as const },
  take: 1,
  select: { createdAt: true },
};
export const acceptedAtOf = (o: { history: { createdAt: Date }[] }) =>
  o.history[0]?.createdAt ?? null;

const orderInclude = {
  items: { orderBy: { position: 'asc' as const }, include: { options: true } },
  revisions: { orderBy: { revisionNumber: 'desc' as const }, take: 1 },
  amendments: { where: { status: 'PENDING' as const }, take: 1 },
  payments: { orderBy: { createdAt: 'desc' as const }, take: 1 },
  history: acceptedAtQuery,
};

import { CashBlockService } from './cash-block.service.js';
import { CashOrderLimits } from './cash-order-limits.service.js';
import { LaterOrderRules } from './later-order-rules.js';
import { isTerminal } from '../domain/order-state.js';

/**
 * Orders (T-ORDER-002/003, T-PAY-CASH-001, D-021). Placement runs in ONE transaction with the
 * idempotency record: phone and cash-limit checks under a per-customer lock, re-pricing against
 * the quote (D-016), the immutable snapshot, stock reservation (TRACKED), the cash obligation, the
 * history row and the `order.placed` outbox event. Any failure rolls everything back.
 */
@Injectable()
export class OrderService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(APP_ENV) private readonly env: AppEnv,
    private readonly idempotency: IdempotencyService,
    private readonly outbox: OutboxWriter,
    private readonly checkout: CheckoutService,
    private readonly carts: CartService,
    private readonly quotes: QuoteService,
    private readonly addresses: AddressQueries,
    private readonly accounts: AccountQueries,
    private readonly inventory: InventoryService,
    private readonly payments: PaymentsService,
    private readonly onlinePayments: OnlinePaymentsService,
    private readonly refunds: RefundsService,
    private readonly merchants: MerchantQueries,
    private readonly stores: StoreService,
    private readonly deliveries: DeliveryService,
    private readonly policies: PolicyResolver,
    private readonly cashBlocks: CashBlockService,
    private readonly cashLimits: CashOrderLimits,
    private readonly redemptions: PromotionRedemptions,
    private readonly promotions: PromotionPricing,
    private readonly cashAnswers: CashAnswerService,
    private readonly later: LaterOrderRules,
  ) {}

  /**
   * D-021 (policy `customer.cash_orders`): new customers may have N active cash orders, established
   * customers M. Then the optional value and frequency limits (CashOrderLimits). Runs under the
   * per-customer advisory lock.
   */
  private async assertCashOrderLimit(
    tx: TransactionClient,
    customerId: string,
    priced: PricedQuote,
  ): Promise<void> {
    const { policy, established } = await this.cashLimits.standing(tx, customerId, priced.marketId);
    // D-112: orders for a later time have their own allowance and do not count here.
    const active = await tx.order.count({
      where: {
        customerId,
        paymentMethod: 'CASH',
        status: { in: ACTIVE_CASH_STATUSES },
        windowStart: null,
      },
    });
    const limit = established ? policy.establishedActiveOrders : policy.newActiveOrders;
    if (active >= limit) {
      throw new DomainError(
        'RULE_VIOLATION',
        'CASH_ORDER_LIMIT',
        'You already have an active cash order. Wait until it is delivered.',
        [{ issue: `at most ${limit} active cash order(s)` }],
      );
    }
    await this.cashLimits.assert(tx, customerId, priced);
  }

  async place(
    customerId: string,
    input: PlaceOrderInput,
    idempotencyKey: string,
    ctx: RequestContext,
  ): Promise<{ status: number; body: OrderView; replayed: boolean }> {
    try {
      return await this.idempotency.execute<OrderView>(
        {
          scope: `user:${customerId}`,
          operation: 'POST /api/v1/orders',
          key: idempotencyKey,
          requestHash: hashRequest(input),
        },
        async (tx) => ({
          status: 201,
          body: await this.placeInTx(tx, customerId, input, idempotencyKey, ctx),
        }),
      );
    } catch (error) {
      if (error instanceof DomainError && error.code === 'QUOTE_CHANGED') {
        // The order transaction rolled back; issue the fresh quote in its own transaction.
        const fresh = await this.requote(customerId, input);
        throw new DomainError('CONFLICT', 'QUOTE_CHANGED', error.message, [
          { field: 'quoteId', issue: fresh.quoteId },
          { field: 'reason', issue: error.details[0]?.issue ?? 'changed' },
        ]);
      }
      const prismaError = error as { code?: string; meta?: { target?: unknown }; message?: string };
      if (
        prismaError.code === 'P2002' &&
        String(prismaError.meta?.target ?? prismaError.message ?? '').includes('quote')
      ) {
        throw new DomainError(
          'CONFLICT',
          'QUOTE_ALREADY_USED',
          'An order was already placed with this quote.',
        );
      }
      throw error;
    }
  }

  /** A fresh quote with the same code; without it when the code no longer works. */
  private async requote(customerId: string, input: PlaceOrderInput) {
    const { promoCode, windowStartsAt } = await this.quotes.choicesOf(customerId, input.quoteId);
    const next = {
      addressId: input.addressId,
      paymentMethod: input.paymentMethod,
      windowStartsAt,
    };
    try {
      return await this.checkout.quote(customerId, { ...next, promoCode });
    } catch (error) {
      if (!isPromoRefusal(error)) throw error;
      return this.checkout.quote(customerId, next);
    }
  }

  private async placeInTx(
    tx: TransactionClient,
    customerId: string,
    input: PlaceOrderInput,
    idempotencyKey: string,
    ctx: RequestContext,
  ): Promise<OrderView> {
    const contact = await this.accounts.contact(customerId, tx);
    if (!contact?.phoneVerified || !contact.phone) {
      throw new DomainError(
        'FORBIDDEN',
        'PHONE_NOT_VERIFIED',
        'Verify your phone number before placing an order.',
      );
    }

    // D-021: active cash orders per customer, enforced atomically under a per-customer lock.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`cash-orders:${customerId}`}))`;

    // Under the same lock, so parallel placements cannot pass the quota.
    assertUnderHourlyQuota(
      await tx.order.count({ where: { customerId, createdAt: { gt: quotaWindowStart() } } }),
      this.env.ACCOUNT_ORDERS_PER_HOUR,
      'ORDER_HOURLY_LIMIT',
      'You placed many orders in a short time. Please try again later.',
    );

    const request = await this.checkout.request(tx, customerId, input);
    const { quoteId, priced } = await this.quotes.confirm(tx, input.quoteId, request);
    if (priced.paymentMethod === 'CASH') {
      if ((await this.cashBlocks.status(customerId, tx)).blocked) {
        throw new DomainError(
          'RULE_VIOLATION',
          'CASH_ORDER_REVIEW_REQUIRED',
          'Cash orders are paused on your account until our team reviews it. Contact support.',
        );
      }
      if (priced.window) {
        // D-111 and D-112: the same block and value limit, its own eligibility and allowance.
        await this.later.assertCashEligible(tx, customerId, priced.window);
        await this.cashLimits.assert(tx, customerId, priced);
      } else {
        await this.assertCashOrderLimit(tx, customerId, priced);
      }
    }
    if (priced.window) {
      await this.later.assertAllowance(tx, customerId, priced.marketId, priced.window);
      await this.later.takePlace(tx, priced.storeId, priced.window);
    }

    const asks = priced.asksMissingItems;
    if (asks && !input.missingItemsPolicy) {
      throw new DomainError(
        'INVALID_INPUT',
        'MISSING_ITEMS_POLICY_REQUIRED',
        'Choose what to do if an item is unavailable.',
        [{ field: 'missingItemsPolicy', issue: 'required for this type of store (D-015)' }],
      );
    }
    const paysWith = checkPaysWith(input.customerPaysWithMinor, {
      paymentMethod: priced.paymentMethod,
      payableMinor: priced.components.payable.minor,
    });
    const address = await this.addresses.snapshotFor(tx, customerId, input.addressId);
    if (!address) throw addressNotFound();
    const seller = await this.merchants.sellerNames(priced.storeId, tx);
    if (!seller) throw new Error(`Store ${priced.storeId} of a priced quote does not exist`);

    const clock = await tx.$queryRaw<{ now: Date }[]>`SELECT now() AS now`;
    const now = clock[0]!.now;
    const minutes = (m: number) => new Date(now.getTime() + m * 60_000);
    const c = priced.components;
    const online = priced.paymentMethod === 'ONLINE';
    // Cash orders are PLACED at once. An online order waits for a confirmed capture
    // (AWAITING_PAYMENT, D-005/D-006): its acceptance deadline starts when it is paid.
    const acceptance = online
      ? null
      : await this.policies.require(
          'order.acceptance',
          {
            marketId: priced.marketId,
            cityId: priced.cityId,
            merchantId: priced.merchantId,
            storeId: priced.storeId,
          },
          tx,
        );
    const collection = online
      ? await this.policies.require('payments.online_collection', { marketId: priced.marketId }, tx)
      : null;
    const paymentDeadline = collection
      ? new Date(now.getTime() + collection.paymentWindowSeconds * 1000)
      : null;
    const later = priced.window;

    const order = await tx.order.create({
      data: {
        customerId,
        storeId: priced.storeId,
        merchantId: priced.merchantId,
        marketId: priced.marketId,
        quoteId,
        idempotencyKey,
        status: online ? 'AWAITING_PAYMENT' : 'PLACED',
        paymentMethod: priced.paymentMethod,
        currency: priced.currency,
        sellerStoreName: seller.storeName,
        sellerStoreNameAr: seller.storeNameAr,
        sellerMerchantName: seller.merchantName,
        sellerMerchantNameAr: seller.merchantNameAr,
        addressId: address.addressId,
        addressLabel: address.label,
        addressDetails: address.details,
        courierNotes: address.courierNotes,
        deliveryInstructions: input.deliveryInstructions ?? [],
        contactName: address.contactName,
        contactPhone: address.contactPhone ?? contact.phone,
        deliveryLat: address.location.lat,
        deliveryLng: address.location.lng,
        serviceAreaId: priced.serviceAreaId,
        notes: input.notes?.trim() || null,
        missingItemsPolicy: asks ? input.missingItemsPolicy : null,
        deliveryMode: priced.deliveryMode,
        inventoryMode: priced.inventoryMode,
        prepTimeMinutes: priced.prepTimeMinutes,
        itemsSubtotalMinor: c.itemsSubtotal.minor,
        merchantDiscountMinor: c.merchantDiscounts.minor,
        platformDiscountMinor: c.platformDiscounts.minor,
        commissionBaseMinor: c.commissionBase.minor,
        commissionMinor: c.commission.minor,
        deliveryFeeMinor: c.deliveryFee.minor,
        serviceFeeMinor: c.serviceFee.minor,
        taxMinor: c.tax.minor,
        exactPayableMinor: c.exactPayable.minor,
        cashRoundingMinor: c.cashRoundingMinor,
        payableMinor: c.payable.minor,
        customerPaysWithMinor: paysWith,
        promotionId: priced.discount?.promotionId ?? null,
        deliveryFeeRuleId: priced.deliveryFeeRule.id,
        deliveryFeeRuleVersion: priced.deliveryFeeRule.version,
        commissionRuleId: priced.commissionRule.id,
        commissionRuleVersion: priced.commissionRule.version,
        commissionStrategy: priced.commissionRule.strategy,
        commissionRateBps: priced.commissionRule.rateBps,
        commissionFixedMinor: priced.commissionRule.fixedMinor,
        arrivalFromMinutes: priced.arrival?.fromMinutes ?? null,
        arrivalToMinutes: priced.arrival?.toMinutes ?? null,
        ...(later
          ? {
              windowStart: later.startsAt,
              windowEnd: later.endsAt,
              windowTimeZone: later.timeZone,
              travelAllowanceMinutes: later.travelAllowanceMinutes,
              cancellationDeadline: later.cancellationDeadline,
            }
          : {}),
        ...(acceptance
          ? {
              placedAt: now,
              // Stored on the order (DC-004): later policy edits never move these deadlines.
              // A later order has its own answer time (D-103).
              acceptanceDeadline: later
                ? later.acceptanceDeadline
                : minutes(acceptance.timeoutMinutes),
              reminderAt: later
                ? laterReminderAt(later, acceptance.reminderMinutes, now)
                : minutes(acceptance.reminderMinutes),
            }
          : { paymentDeadline }),
      },
    });

    for (const [position, line] of priced.lines.entries()) {
      await tx.orderItem.create({
        data: {
          orderId: order.id,
          position,
          productId: line.productId,
          variantId: line.variantId,
          productName: line.productName,
          productNameAr: line.productNameAr,
          variantName: line.variantName,
          quantity: line.quantity,
          unitPriceMinor: BigInt(line.unitPriceMinor),
          lineTotalMinor: BigInt(line.lineTotalMinor),
          discountShareMinor: BigInt(line.discountShareMinor),
          options: {
            create: line.options.map((o) => ({
              optionId: o.optionId,
              groupName: o.groupName,
              name: o.name,
              priceMinor: BigInt(o.priceMinor),
            })),
          },
        },
      });
    }

    await tx.orderStatusHistory.create({
      data: {
        orderId: order.id,
        fromStatus: null,
        toStatus: online ? 'AWAITING_PAYMENT' : 'PLACED',
        actorType: 'CUSTOMER',
        actorId: customerId,
        requestId: ctx.requestId ?? null,
      },
    });

    if (priced.inventoryMode === 'TRACKED') {
      const items = await this.inventory.itemsFor(tx, priced.storeId, priced.catalogLines);
      await this.inventory.reserve(tx, {
        orderId: order.id,
        // Cash orders are PLACED at once: no payment window, so the reservation has no deadline.
        // An online order holds its stock only until its payment deadline.
        expiresAt: paymentDeadline,
        lines: priced.catalogLines.map((l) => {
          const item = items.get(unitKey(l.productId, l.variantId));
          if (!item) {
            throw new DomainError('RULE_VIOLATION', 'INSUFFICIENT_STOCK', 'Not enough stock.');
          }
          return { itemId: item.itemId, quantity: l.quantity };
        }),
      });
    }

    if (online && collection && paymentDeadline) {
      // The obligation is the exact payable (no cash rounding, D-003a), frozen for life.
      await this.onlinePayments.createOnlineObligation(tx, {
        orderId: order.id,
        marketId: priced.marketId,
        currency: priced.currency,
        expectedMinor: c.exactPayable.minor,
        paymentDeadline,
        expiryGraceSeconds: collection.expiryGraceSeconds,
        maxAttempts: collection.maxAttemptsPerPayment,
        actorId: customerId,
        requestId: ctx.requestId ?? null,
      });
    } else {
      await this.payments.createCashObligation(tx, {
        orderId: order.id,
        marketId: priced.marketId,
        currency: priced.currency,
        expectedMinor: c.payable.minor,
      });
    }
    await this.carts.clear(customerId, tx);
    if (!online) {
      await this.outbox.append(tx, {
        eventType: 'order.placed',
        aggregateType: 'order',
        aggregateId: order.id,
        aggregateVersion: BigInt(order.version),
        payload: {
          orderId: order.id,
          storeId: order.storeId,
          acceptanceDeadline: order.acceptanceDeadline?.toISOString() ?? null,
          reminderAt: order.reminderAt?.toISOString() ?? null,
        },
        headers: ctx.requestId ? { requestId: ctx.requestId } : {},
      });
    }

    // ADR-0048: the budget and the customer's use are taken here, the promotion row locked last.
    if (
      priced.discount &&
      !(await this.redemptions.reserve(tx, {
        promotionId: priced.discount.promotionId,
        orderId: order.id,
        storeId: priced.storeId,
        customerId,
        amountMinor: priced.discount.amountMinor,
      }))
    ) {
      throw new DomainError(
        'CONFLICT',
        'QUOTE_CHANGED',
        'The offer is no longer available. Please review the new total.',
        [{ field: 'quoteId', issue: 'changed' }],
      );
    }
    return this.view(order.id, customerId, tx);
  }

  // ── Customer reads (T-ORDER-003): own orders only; others are 404 ────────────

  async list(customerId: string): Promise<OrderSummary[]> {
    const rows = await this.prisma.order.findMany({
      where: { customerId },
      orderBy: { createdAt: 'desc' },
      take: 50,
      select: {
        id: true,
        orderNumber: true,
        storeId: true,
        status: true,
        currency: true,
        payableMinor: true,
        revisions: {
          orderBy: { revisionNumber: 'desc' },
          take: 1,
          select: { payableMinor: true, lines: true },
        },
        items: {
          orderBy: { position: 'asc' },
          select: { id: true, productName: true, productNameAr: true, quantity: true },
        },
        history: acceptedAtQuery,
        createdAt: true,
        windowStart: true,
        windowEnd: true,
        windowTimeZone: true,
        arrivalFromMinutes: true,
        arrivalToMinutes: true,
        amendments: { where: { status: 'PENDING' }, take: 1, select: { id: true } },
      },
    });
    const now = new Date();
    const stores = new Map(
      (await this.stores.views([...new Set(rows.map((r) => r.storeId))])).map((s) => [s.id, s]),
    );
    const delivery = await this.deliveries.statusByOrder(rows.map((r) => r.id));
    const refunds = await this.refunds.statusByOrder(rows.map((r) => r.id));
    return rows.map((r) => ({
      id: r.id,
      orderNumber: orderNumberText(r.orderNumber),
      storeId: r.storeId,
      storeName: stores.get(r.storeId)?.name ?? '',
      storeNameAr: stores.get(r.storeId)?.nameAr ?? null,
      storeLogoUrl: stores.get(r.storeId)?.logoUrl ?? null,
      storeIcon: stores.get(r.storeId)?.type.icon ?? 'other',
      items: keptItems(r.items, r.revisions[0]?.lines),
      readyAround: readyAround(
        { ...r, acceptedAt: acceptedAtOf(r) },
        stores.get(r.storeId)?.prepTimeMinutes,
        now,
      ),
      arrival: orderArrival({ ...r, acceptedAt: acceptedAtOf(r) }, now),
      status: r.status,
      customerStatus: customerStatusOf({
        order: r.status,
        delivery: delivery.get(r.id),
        pendingAmendment: r.amendments.length > 0,
        refund: refunds.get(r.id),
        later: r.windowStart !== null,
      }).customerStatus,
      currency: r.currency,
      currencyExponent: stores.get(r.storeId)?.currency.exponent ?? 0,
      payableMinor: (r.revisions[0]?.payableMinor ?? r.payableMinor).toString(),
      confirmedPayableMinor: r.payableMinor.toString(),
      createdAt: r.createdAt,
      deliveryWindow: deliveryWindowOf(r),
    }));
  }

  async view(
    orderId: string,
    customerId: string,
    db: TransactionClient = this.prisma,
  ): Promise<OrderView> {
    const o = await db.order.findFirst({
      where: { id: orderId, customerId },
      include: orderInclude,
    });
    if (!o) throw orderNotFound();
    return this.toView(o, db);
  }

  /**
   * Any order, for staff with `orders.read` (the order monitor). The caller checks the
   * permission and audits the view (D-023): the result holds the customer's contact and address.
   */
  async viewForStaff(orderId: string, db: TransactionClient = this.prisma) {
    const o = await db.order.findUnique({ where: { id: orderId }, include: orderInclude });
    if (!o) throw orderNotFound();
    const view = await this.toView(o, db);
    return {
      ...view,
      customerId: o.customerId,
      marketId: o.marketId,
      // Staff see who pays for the discount; the customer does not (ADR-0048).
      discountFunding: !view.discount
        ? null
        : o.merchantDiscountMinor > 0n
          ? ('MERCHANT' as const)
          : ('PLATFORM' as const),
    };
  }

  /** From the courier leg once a delivery exists, else from the mode recorded on the order. */
  private async providerOf(
    o: { id: string; deliveryMode: Parameters<typeof deliveryProviderOf>[0] },
    db: TransactionClient,
  ): Promise<DeliveryProvider> {
    const delivery = await this.deliveries.legForOrder(o.id, db);
    if (delivery?.leg === 'PLATFORM') return 'WASSEL';
    if (delivery?.status === 'DELIVERED') return 'STORE';
    return deliveryProviderOf(o.deliveryMode);
  }

  private async toView(
    o: NonNullable<Awaited<ReturnType<typeof this.loadOrder>>>,
    db: TransactionClient,
  ): Promise<OrderView> {
    const names = await this.merchants.storeNames([o.storeId], db);
    const delivery = (await this.deliveries.statusByOrder([o.id], db)).get(o.id);
    const payment = o.payments[0];
    const pending = o.amendments[0];
    const revision = o.revisions[0];
    const effectiveLines = new Map(
      revision ? revisionLines(revision.lines).map((l) => [l.orderItemId, l]) : [],
    );
    const promotion = o.promotionId
      ? (await this.promotions.labels(db, [o.promotionId])).get(o.promotionId)
      : undefined;
    const discountMinor = revision
      ? revision.merchantDiscountMinor + revision.platformDiscountMinor
      : o.merchantDiscountMinor + o.platformDiscountMinor;
    return {
      id: o.id,
      orderNumber: orderNumberText(o.orderNumber),
      storeId: o.storeId,
      storeName: names.get(o.storeId) ?? '',
      seller: { storeName: o.sellerStoreName, storeNameAr: o.sellerStoreNameAr },
      deliveryProvider: await this.providerOf(o, db),
      status: o.status,
      ...customerStatusOf({
        order: o.status,
        delivery,
        pendingAmendment: Boolean(pending),
        refund: (await this.refunds.statusByOrder([o.id], db)).get(o.id),
        later: o.windowStart !== null,
      }),
      deliveryStatus: delivery ?? null,
      version: o.version,
      paymentMethod: o.paymentMethod,
      currency: o.currency,
      confirmedPayableMinor: o.payableMinor.toString(),
      pendingAmendment: pending
        ? {
            id: pending.id,
            deadlineAt: pending.deadlineAt,
            onExpiry: pending.onExpiry,
            proposedPayableMinor: pending.payableMinor.toString(),
            proposedDiscountMinor: (
              pending.merchantDiscountMinor + pending.platformDiscountMinor
            ).toString(),
            lines: revisionLines(pending.lines),
          }
        : null,
      items: o.items.map((i) => ({
        orderItemId: i.id,
        productId: i.productId,
        variantId: i.variantId,
        productName: i.productName,
        productNameAr: i.productNameAr,
        variantName: i.variantName,
        options: i.options.map((op) => ({
          groupName: op.groupName,
          name: op.name,
          priceMinor: op.priceMinor.toString(),
        })),
        quantity: effectiveLines.get(i.id)?.quantity ?? i.quantity,
        unitPriceMinor: i.unitPriceMinor.toString(),
        lineTotalMinor: effectiveLines.get(i.id)?.lineTotalMinor ?? i.lineTotalMinor.toString(),
        discountShareMinor:
          effectiveLines.get(i.id)?.discountShareMinor ?? i.discountShareMinor.toString(),
      })),
      discount:
        promotion && discountMinor > 0n
          ? {
              label: promotion.label,
              labelAr: promotion.labelAr,
              amountMinor: discountMinor.toString(),
            }
          : null,
      totals: {
        itemsSubtotalMinor: (revision?.itemsSubtotalMinor ?? o.itemsSubtotalMinor).toString(),
        discountMinor: discountMinor.toString(),
        deliveryFeeMinor: (revision?.deliveryFeeMinor ?? o.deliveryFeeMinor).toString(),
        serviceFeeMinor: (revision?.serviceFeeMinor ?? o.serviceFeeMinor).toString(),
        taxMinor: (revision?.taxMinor ?? o.taxMinor).toString(),
        exactPayableMinor: (revision?.exactPayableMinor ?? o.exactPayableMinor).toString(),
        cashRoundingMinor: (revision?.cashRoundingMinor ?? o.cashRoundingMinor).toString(),
        payableMinor: (revision?.payableMinor ?? o.payableMinor).toString(),
      },
      address: {
        label: o.addressLabel,
        details: o.addressDetails,
        courierNotes: o.courierNotes,
        deliveryInstructions: o.deliveryInstructions,
        contactName: o.contactName,
        contactPhone: o.contactPhone,
        location: { lat: o.deliveryLat, lng: o.deliveryLng },
      },
      notes: o.notes,
      missingItemsPolicy: o.missingItemsPolicy,
      payment: payment
        ? {
            method: payment.method,
            status: payment.status,
            expectedMinor: payment.expectedMinor.toString(),
          }
        : null,
      customerPaysWithMinor: o.customerPaysWithMinor?.toString() ?? null,
      customerPaysExact: o.customerPaysWithMinor === o.payableMinor,
      cashCheck: await this.cashAnswers.view(db, o.id),
      placedAt: o.placedAt,
      acceptanceDeadline: o.acceptanceDeadline,
      closedReason: o.closedReason,
      createdAt: o.createdAt,
      deliveryWindow: deliveryWindowOf(o),
      cancellationDeadline: o.cancellationDeadline,
      readyAround: readyAround(
        { ...o, acceptedAt: acceptedAtOf(o) },
        await this.merchants.prepTimeMinutes(o.storeId, db),
        new Date(),
      ),
      arrival: orderArrival({ ...o, acceptedAt: acceptedAtOf(o) }, new Date()),
      customerCanCancel:
        o.status === 'AWAITING_PAYMENT' ||
        o.status === 'PLACED' ||
        (o.status === 'ACCEPTED' &&
          o.cancellationDeadline !== null &&
          o.cancellationDeadline > (await databaseNow(db))),
    };
  }

  /** 404 unless the order is this customer's (other customers' orders do not exist for them). */
  async ensureOwn(orderId: string, customerId: string): Promise<void> {
    const owned = await this.prisma.order.count({ where: { id: orderId, customerId } });
    if (owned !== 1) throw orderNotFound();
  }

  /** What live tracking needs of one of the customer's own orders (404 for any other). */
  async trackingSubject(orderId: string, customerId: string) {
    const o = await this.prisma.order.findFirst({
      where: { id: orderId, customerId },
      select: { id: true, status: true, marketId: true, deliveryLat: true, deliveryLng: true },
    });
    if (!o) throw orderNotFound();
    return {
      orderId: o.id,
      marketId: o.marketId,
      open: !isTerminal(o.status),
      destination: { lat: o.deliveryLat, lng: o.deliveryLng },
    };
  }

  private loadOrder(id: string, db: TransactionClient) {
    return db.order.findUnique({ where: { id }, include: orderInclude });
  }

  async history(orderId: string, customerId: string) {
    await this.ensureOwn(orderId, customerId);
    const rows = await this.prisma.orderStatusHistory.findMany({
      where: { orderId },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map((h) => ({
      fromStatus: h.fromStatus,
      toStatus: h.toStatus,
      actorType: h.actorType,
      reasonCode: h.reasonCode,
      createdAt: h.createdAt,
    }));
  }

  /** The steps my order has passed, with their times: the order's own and its delivery's. */
  async timeline(orderId: string, customerId: string) {
    await this.ensureOwn(orderId, customerId);
    const [order, delivery] = await Promise.all([
      this.prisma.orderStatusHistory.findMany({
        where: { orderId },
        select: { toStatus: true, createdAt: true },
      }),
      this.deliveries.changesForOrder(orderId),
    ]);
    return orderTimeline(order, delivery);
  }
}

/** The items still in the order: a revision names the lines it kept and their quantities. */
function keptItems(
  items: { id: string; productName: string; productNameAr: string | null; quantity: number }[],
  revised: unknown,
) {
  const kept = revised
    ? new Map(revisionLines(revised).map((l) => [l.orderItemId, l.quantity]))
    : null;
  return items
    .map((i) => ({
      name: i.productName,
      nameAr: i.productNameAr,
      quantity: kept ? (kept.get(i.id) ?? 0) : i.quantity,
    }))
    .filter((i) => i.quantity > 0);
}

const databaseNow = async (db: TransactionClient): Promise<Date> =>
  (await db.$queryRaw<{ now: Date }[]>`SELECT now() AS now`)[0]!.now;

export const orderNotFound = () =>
  new DomainError('NOT_FOUND', 'ORDER_NOT_FOUND', 'This order does not exist.');
