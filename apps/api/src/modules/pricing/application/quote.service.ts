import { Injectable } from '@nestjs/common';
import { PolicyResolver } from '../../configuration/configuration.public.js';
import { createHash } from 'node:crypto';
import { DomainError } from '../../../common/errors/domain-error.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { canonicalJson } from '../../../platform/idempotency/request-hash.js';
import {
  type CatalogLine,
  CatalogQueries,
  type LineSelection,
} from '../../catalog/catalog.public.js';
import { MarketQueries, ServiceAreaQueries } from '../../geo/geo.public.js';
import { InventoryService, unitKey } from '../../inventory/inventory.public.js';
import {
  type ArrivalRange,
  arrivalRange,
  coarsePoint,
  type DeliveryProvider,
  deliveryProviderOf,
  distanceMeters,
  effectiveMinimumOrder,
  LaterOrders,
  MerchantQueries,
  type StoreContext,
  StoreCourierRegistry,
  StoreCoverageService,
  StoreService,
  type StoreTypeFacts,
  StoreTypeQueries,
  type WindowView,
  windowView,
} from '../../merchants/merchants.public.js';
import { PaymentRegistryService } from '../../payments/payments.public.js';
import {
  type AppliedDiscount,
  isPromoRefusal,
  PromotionPricing,
  type PromoNotice,
} from '../../promotions/promotions.public.js';
import { StoreDebts } from '../../store-debt/store-debt.public.js';
import { computeQuote, type QuoteComponents } from '../domain/quote.js';
import { onlineCompletionRules, PostingService } from '../../ledger/ledger.public.js';
import { PricingRulesService } from './pricing-rules.service.js';

export type PaymentMethodValue = 'CASH' | 'ONLINE';

export interface QuoteRequest {
  customerId: string;
  storeId: string;
  address: {
    addressId: string;
    location: { lat: number; lng: number };
    /** The market the address is bound to (DC-003); null = resolve from the pin. */
    marketId: string | null;
  };
  paymentMethod: PaymentMethodValue;
  lines: readonly LineSelection[];
  /** A platform code the customer entered (ADR-0048). */
  promoCode?: string | null;
  /** No earlier order that was not cancelled, rejected or expired; unknown means false. */
  firstOrder?: boolean;
  /** An order for a later time (T-ORDER-011): the start of the chosen window. */
  windowStartsAt?: Date | null;
}

/** The chosen window as it stands now, with what an order for it will carry. */
export interface PricedWindow {
  startsAt: Date;
  endsAt: Date;
  timeZone: string;
  answerFrom: Date;
  acceptanceDeadline: Date;
  cancellationDeadline: Date;
  travelAllowanceMinutes: number;
  /** D-107: how many orders the window takes (ordering counts them). */
  ordersPerWindow: number;
  completedOrdersForCash: number;
  newOpenOrders: number;
  establishedOpenOrders: number;
}

/** A priced line as shown to the customer and snapshotted on the quote and the order. */
export interface QuotedLine {
  productId: string;
  variantId: string | null;
  productName: string;
  productNameAr: string | null;
  variantName: string | null;
  options: { optionId: string; groupName: string; name: string; priceMinor: string }[];
  quantity: number;
  unitPriceMinor: string;
  lineTotalMinor: string;
  /** This line's part of the discount (ADR-0048). */
  discountShareMinor: string;
}

/** Everything a quote fixes: what order creation re-checks and snapshots (D-016, D-011). */
export interface PricedQuote {
  storeId: string;
  merchantId: string;
  marketId: string;
  cityId: string;
  currency: string;
  serviceAreaId: string;
  paymentMethod: PaymentMethodValue;
  cartHash: string;
  lines: QuotedLine[];
  catalogLines: CatalogLine[];
  components: QuoteComponents;
  /** The one discount of this quote, if any (ADR-0048). */
  discount: AppliedDiscount | null;
  promoCode: string | null;
  promoNotice: PromoNotice | null;
  deliveryFeeRule: { id: string; version: number };
  commissionRule: {
    id: string;
    version: number;
    strategy: 'PERCENTAGE' | 'FIXED';
    rateBps: number | null;
    fixedMinor: bigint | null;
  };
  prepTimeMinutes: number;
  inventoryMode: 'AVAILABILITY_ONLY' | 'TRACKED';
  storeKind: string;
  /** The type's rule when priced (D-015); what the order stores is the chosen policy. */
  asksMissingItems: boolean;
  deliveryMode: 'PLATFORM_ONLY' | 'STORE_ONLY' | 'STORE_FIRST_THEN_PLATFORM';
  /** Null: an order for now. */
  window: PricedWindow | null;
  /** What the customer is told (D-175); null for a later time or where it is switched off. */
  arrival: ArrivalRange | null;
}

export interface QuoteDiscountView {
  label: string;
  labelAr: string | null;
  amountMinor: string;
}

export interface QuoteView {
  quoteId: string;
  expiresAt: Date;
  storeId: string;
  /** Who sells and who delivers (T-ORDER-014). */
  storeName: string;
  storeNameAr: string | null;
  deliveryProvider: DeliveryProvider;
  currency: string;
  paymentMethod: PaymentMethodValue;
  /** Whether this order could be paid online, whatever method the quote is for. */
  onlineAvailable: boolean;
  lines: QuotedLine[];
  itemsSubtotalMinor: string;
  discountMinor: string;
  /** What the discount is called; who pays for it is not shown to the customer. */
  discount: QuoteDiscountView | null;
  /** Why an entered code is not the discount shown. */
  promoNotice: PromoNotice | null;
  deliveryFeeMinor: string;
  serviceFeeMinor: string;
  taxMinor: string;
  exactPayableMinor: string;
  cashRoundingMinor: string;
  payableMinor: string;
  /** The chosen delivery window of an order for a later time; null for an order for now. */
  deliveryWindow: WindowView | null;
  /** About when it arrives, counted from the store's acceptance (D-175). */
  arrival: ArrivalRange | null;
  /** Until when cancelling stays free once the store accepted (D-109); null for now. */
  cancellationDeadline: Date | null;
}

const rule = (code: string, message: string, issue?: string) =>
  new DomainError('RULE_VIOLATION', code, message, issue ? [{ issue }] : []);

/**
 * Server-side quotes (T-PRICING-002, D-016, D-006). `price` re-validates everything against live
 * data (branch open, coverage, catalog, stock, rules) and is reused by order creation inside its
 * transaction; `create` persists a quote valid for the `checkout.quote` policy.
 */
@Injectable()
export class QuoteService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly merchants: MerchantQueries,
    private readonly stores: StoreService,
    private readonly markets: MarketQueries,
    private readonly coverage: StoreCoverageService,
    private readonly catalog: CatalogQueries,
    private readonly inventory: InventoryService,
    private readonly rules: PricingRulesService,
    private readonly policies: PolicyResolver,
    private readonly areas: ServiceAreaQueries,
    private readonly paymentRoutes: PaymentRegistryService,
    private readonly storeCouriers: StoreCourierRegistry,
    private readonly storeTypes: StoreTypeQueries,
    private readonly promotions: PromotionPricing,
    private readonly storeDebts: StoreDebts,
    private readonly laterOrders: LaterOrders,
    private readonly postings: PostingService,
  ) {}

  async price(
    db: TransactionClient,
    request: QuoteRequest,
    at = new Date(),
    options: { lockProducts?: boolean } = {},
  ): Promise<PricedQuote> {
    if (request.lines.length === 0) throw rule('CART_EMPTY', 'The cart is empty.');
    const store = await this.merchants.storeContext(request.storeId, db);
    if (
      !store ||
      store.merchantStatus !== 'ACTIVE' ||
      store.storeStatus === 'SUSPENDED' ||
      store.storeStatus === 'CLOSED'
    ) {
      throw rule('STORE_UNAVAILABLE', 'This store is not taking orders.');
    }
    // D-068: the type is still offered in the market; a regulated one still has its documents.
    const storeType = await this.storeTypes.assertOrderable(store, db);
    // D-074: a store at its debt limit takes no order its own couriers would collect. The text
    // is neutral: the customer learns nothing about the store's account.
    if ((await this.storeDebts.effectFor(store, db)) === 'REFUSE') {
      throw rule('STORE_NOT_TAKING_ORDERS', 'This store cannot take orders right now.');
    }
    // D-014: a branch that only uses its own couriers needs an approved one; never switch to
    // platform couriers silently (payments §4.4). STORE_FIRST falls back on the record.
    if (store.deliveryMode === 'STORE_ONLY') {
      const served = await this.storeCouriers
        .get()
        .served([{ merchantId: store.merchantId, storeId: store.storeId }], db);
      if (!served.has(store.storeId)) {
        throw rule(
          'DELIVERY_UNAVAILABLE',
          'This store cannot take delivery orders right now.',
          store.deliveryMode,
        );
      }
    }
    await this.assertAddressMarket(db, request, store.marketId);
    const methods = await this.policies.require(
      'payment.methods',
      { marketId: store.marketId },
      db,
    );
    // D-113: the first version takes cash only for a later time.
    if (request.windowStartsAt && request.paymentMethod === 'ONLINE') {
      throw rule(
        'PAYMENT_METHOD_UNAVAILABLE',
        'Orders for a later time are paid in cash.',
        'later time',
      );
    }
    if (request.paymentMethod === 'ONLINE') {
      if (!(await this.onlineAllowedFor(db, store.marketId, store.deliveryMode))) {
        throw rule(
          'PAYMENT_METHOD_UNAVAILABLE',
          'Online payment is not available for this store.',
          store.deliveryMode,
        );
      }
      await this.assertOnlineAvailable(db, store.marketId, methods.card === true);
    } else {
      if (!methods.cashOnDelivery) {
        throw rule('PAYMENT_METHOD_UNAVAILABLE', 'Cash on delivery is not available in this area.');
      }
      // D-012: a market takes cash orders for platform couriers only once it has a courier cash
      // limit; otherwise the order could never be dispatched (no silent unlimited exposure). A
      // STORE_ONLY branch never uses platform couriers.
      const cashLimit =
        store.deliveryMode === 'STORE_ONLY' ||
        (await this.policies.get('courier.cash_limit', { marketId: store.marketId }, db));
      if (!cashLimit) {
        throw rule(
          'PAYMENT_METHOD_UNAVAILABLE',
          'Cash on delivery is not available in this area yet.',
          'no courier cash limit is configured for this market',
        );
      }
    }
    // An order for a later time is checked against its window, not against this moment: the
    // store may be closed or busy now (D-108). Prices below are still those of now (D-105).
    let window: PricedWindow | null = null;
    if (request.windowStartsAt) {
      window = await this.window(db, request.storeId, request.windowStartsAt);
    } else {
      const view = await this.stores.view(request.storeId, db, at);
      if (!view.openNow.open) {
        throw view.openNow.reason === 'BUSY'
          ? rule('STORE_BUSY', 'The store is busy and not taking new orders right now.')
          : rule('STORE_CLOSED', 'The store is closed right now.', view.openNow.reason);
      }
    }
    const market = await this.markets.get(store.marketId, db);
    if (!market?.active) throw rule('STORE_UNAVAILABLE', 'This store is not taking orders.');
    // Branch coverage (T-GEO-008): the area through which this branch serves the address.
    const area = await this.coverage.servingArea(request.storeId, request.address.location, db);
    if (!area) {
      throw rule('OUTSIDE_SERVICE_AREA', 'This address is outside the delivery area of the store.');
    }

    const catalogLines = await this.catalog.priceLines(db, request.storeId, request.lines, options);
    if (store.inventoryMode === 'TRACKED') {
      const items = await this.inventory.itemsFor(db, request.storeId, catalogLines);
      const wanted = new Map<string, number>();
      for (const l of catalogLines) {
        const key = unitKey(l.productId, l.variantId);
        wanted.set(key, (wanted.get(key) ?? 0) + l.quantity);
      }
      for (const [key, quantity] of wanted) {
        const item = items.get(key);
        if (!item || item.available < quantity) {
          throw new DomainError('RULE_VIOLATION', 'INSUFFICIENT_STOCK', 'Not enough stock.', [
            { field: key.split(':')[0], issue: `available ${item?.available ?? 0}` },
          ]);
        }
      }
    }

    // The zone the branch itself is in, for zone-to-zone delivery fees.
    const origin = await this.areas.coversInCity(store.location, store.cityId, db);
    const context = {
      originAreaId: origin?.areaId ?? null,
      storeId: store.storeId,
      merchantId: store.merchantId,
      serviceAreaId: area.areaId,
      cityId: store.cityId,
      marketId: store.marketId,
      storeKind: store.kind,
    };
    const fee = await this.rules.resolveDeliveryFee(context, market.currencyCode, at, db);
    const commission = await this.rules.resolveCommission(context, at, db);
    const floor = await this.policies.get(
      'order.minimum',
      { marketId: market.id, cityId: store.cityId, serviceAreaId: area.areaId },
      db,
    );
    const minimumOrderMinor = effectiveMinimumOrder(store.minimumOrderMinor, floor);
    const formula = {
      currency: market.currencyCode,
      marketId: market.id,
      lines: catalogLines.map((l) => ({
        unitPriceMinor: l.unitPriceMinor,
        optionPricesMinor: l.options.map((o) => o.priceMinor),
        quantity: l.quantity,
      })),
      deliveryFeeMinor: fee.fee.minor,
      commission,
      paymentMethod: request.paymentMethod,
      cashRoundingMinor: market.cashRoundingMinor,
      minimumOrderMinor,
    };
    const undiscounted = computeQuote(formula);
    const chosen = await this.promotions.choose(db, {
      marketId: market.id,
      currency: market.currencyCode,
      storeId: store.storeId,
      storeType: store.kind,
      customerId: request.customerId,
      firstOrder: request.firstOrder ?? false,
      storeMayUseOwnCouriers: store.deliveryMode !== 'PLATFORM_ONLY',
      promoCode: request.promoCode ?? null,
      lines: catalogLines.map((l, i) => ({
        productId: l.productId,
        lineTotalMinor: undiscounted.lineTotals[i]!.minor,
      })),
    });
    let discount = chosen.discount;
    let promoNotice = chosen.notice;
    let components = discount ? computeQuote({ ...formula, discount }) : undiscounted;
    // A discount never makes the payable amount zero: the order then gets none (ADR-0048).
    if (discount && components.payable.minor === 0n) {
      discount = null;
      promoNotice = 'PROMO_DISCOUNT_EXCEEDS_TOTAL';
      components = undiscounted;
    }
    const lines: QuotedLine[] = catalogLines.map((l, i) => ({
      productId: l.productId,
      variantId: l.variantId,
      productName: l.productName,
      productNameAr: l.productNameAr,
      variantName: l.variantName,
      options: l.options.map((o) => ({ ...o, priceMinor: o.priceMinor.toString() })),
      quantity: l.quantity,
      unitPriceMinor: l.unitPriceMinor.toString(),
      lineTotalMinor: components.lineTotals[i]!.minor.toString(),
      discountShareMinor: components.lineDiscounts[i]!.toString(),
    }));
    return {
      storeId: store.storeId,
      merchantId: store.merchantId,
      marketId: market.id,
      cityId: store.cityId,
      currency: market.currencyCode,
      serviceAreaId: area.areaId,
      paymentMethod: request.paymentMethod,
      cartHash: cartHash(request),
      lines,
      catalogLines,
      components,
      discount,
      promoCode: request.promoCode?.trim().toUpperCase() || null,
      promoNotice,
      deliveryFeeRule: { id: fee.ruleId, version: fee.version },
      commissionRule: {
        id: commission.ruleId,
        version: commission.version,
        strategy: commission.strategy,
        rateBps: commission.rateBps,
        fixedMinor: commission.fixedMinor,
      },
      prepTimeMinutes: store.prepTimeMinutes,
      inventoryMode: store.inventoryMode,
      storeKind: store.kind,
      asksMissingItems: storeType.asksMissingItems,
      deliveryMode: store.deliveryMode,
      window,
      arrival: window ? null : await this.arrival(db, store, storeType, request.address.location),
    };
  }

  /** As the store lists compute it: to the point the customer may know. */
  private async arrival(
    db: TransactionClient,
    store: StoreContext,
    type: StoreTypeFacts,
    to: { lat: number; lng: number },
  ): Promise<ArrivalRange | null> {
    const policy = await this.policies.require(
      'order.arrival',
      { marketId: store.marketId, cityId: store.cityId },
      db,
    );
    const from = type.hidesAddress ? coarsePoint(store.location) : store.location;
    return arrivalRange(policy, store.prepTimeMinutes, distanceMeters(from, to).meters);
  }

  /** The window starting then, as offered at this moment of the database clock. */
  private async window(
    db: TransactionClient,
    storeId: string,
    startsAt: Date,
  ): Promise<PricedWindow> {
    const clock = await db.$queryRaw<{ now: Date }[]>`SELECT now() AS now`;
    const now = clock[0]!.now;
    const facts = await this.laterOrders.facts(storeId, db, now);
    if (facts.reason) {
      throw rule(
        'LATER_ORDERS_UNAVAILABLE',
        'This store takes no orders for a later time.',
        facts.reason,
      );
    }
    const found = this.laterOrders
      .windowsOf(facts, now)
      .find((w) => w.startsAt.getTime() === startsAt.getTime());
    if (!found) {
      throw rule(
        'DELIVERY_WINDOW_UNAVAILABLE',
        'This delivery time is not available. Choose another one.',
      );
    }
    const { policy } = facts;
    return {
      ...found,
      timeZone: facts.store.timeZone,
      travelAllowanceMinutes: policy.travelAllowanceMinutes,
      ordersPerWindow: facts.ordersPerWindow,
      completedOrdersForCash: policy.completedOrdersForCash,
      newOpenOrders: policy.newOpenOrders,
      establishedOpenOrders: policy.establishedOpenOrders,
    };
  }

  /**
   * ADR-0036 §4.1: an online quote exists only when card payment is on for the market, Finance has
   * set the payment window (D-029) and an enabled provider route can start a hosted payment in
   * the current mode (SANDBOX; production stays disabled, D-018a). Otherwise it is unavailable.
   */
  private async assertOnlineAvailable(
    db: TransactionClient,
    marketId: string,
    cardOn: boolean,
  ): Promise<void> {
    const unavailable = (issue: string) =>
      rule('PAYMENT_METHOD_UNAVAILABLE', 'Online payment is not available in this area.', issue);
    if (!cardOn) throw unavailable('card payment is off for this market');
    const window = await this.policies.get('payments.online_collection', { marketId }, db);
    if (!window) throw unavailable('no online payment window is configured');
    const market = await this.markets.get(marketId, db);
    const route = market
      ? await this.paymentRoutes.resolveRoute({
          method: 'CARD',
          country: market.countryCode ?? '',
          marketId,
          currency: market.currencyCode,
          mode: 'SANDBOX',
          capability: 'initiate',
        })
      : null;
    if (!route) throw unavailable('no payment provider route is available');
  }

  /**
   * D-056: a branch that may deliver with its own couriers takes online payment only where Finance
   * switched it on. Completion does not ask again: a placed order is always recorded.
   */
  private async onlineAllowedFor(
    db: TransactionClient,
    marketId: string,
    deliveryMode: PricedQuote['deliveryMode'],
  ): Promise<boolean> {
    // D-055: never take money online for an order whose completion could not be recorded.
    const rules = onlineCompletionRules(deliveryMode);
    if (!rules.every((rule) => this.postings.allows(rule, marketId))) return false;
    if (deliveryMode === 'PLATFORM_ONLY') return true;
    const policy = await this.policies.get('payments.online_store_courier', { marketId }, db);
    return policy?.enabled === true;
  }

  /**
   * DC-003: the address decides the market and the branch must belong to it; a branch never
   * overrides it. The binding must still serve the pin; an unbound address is resolved here and
   * never guessed between markets.
   */
  private async assertAddressMarket(
    db: TransactionClient,
    request: QuoteRequest,
    storeMarketId: string,
  ): Promise<void> {
    const serving = await this.areas.marketsAt(request.address.location, db);
    const bound = request.address.marketId;
    if (bound && !serving.some((m) => m.marketId === bound)) {
      throw rule(
        'ADDRESS_MARKET_UNAVAILABLE',
        'The service region of this address no longer delivers there. Update the address.',
      );
    }
    if (!bound && serving.length > 1) {
      throw new DomainError(
        'CONFLICT',
        'MARKET_AMBIGUOUS',
        'Several service regions deliver here. Choose one for this address.',
        serving.map((m) => ({ field: 'marketId', issue: `${m.marketId} ${m.marketName}` })),
      );
    }
    const market = bound ?? serving[0]?.marketId;
    if (!market) {
      throw rule('OUTSIDE_SERVICE_AREA', 'This address is outside the delivery area of the store.');
    }
    if (market !== storeMarketId) {
      throw rule(
        'ADDRESS_MARKET_MISMATCH',
        'This store does not belong to the service region of this address.',
      );
    }
  }

  /**
   * Whether this order could be paid online instead (market, provider route, delivery mode). An
   * order for a later time takes cash only (D-113).
   */
  async onlineAvailable(
    db: TransactionClient,
    order: { marketId: string; deliveryMode: PricedQuote['deliveryMode']; window: unknown },
  ): Promise<boolean> {
    if (order.window) return false;
    if (!(await this.onlineAllowedFor(db, order.marketId, order.deliveryMode))) return false;
    const methods = await this.policies.require(
      'payment.methods',
      { marketId: order.marketId },
      db,
    );
    try {
      await this.assertOnlineAvailable(db, order.marketId, methods.card === true);
      return true;
    } catch (error) {
      if (error instanceof DomainError && error.code === 'PAYMENT_METHOD_UNAVAILABLE') return false;
      throw error;
    }
  }

  /**
   * Prices and stores a quote in its own transaction. `refuse` may throw on the priced quote
   * (the caller's per-customer rules); nothing is stored then.
   */
  async create(
    request: QuoteRequest,
    refuse?: (tx: TransactionClient, priced: PricedQuote) => Promise<void>,
  ): Promise<QuoteView> {
    return this.prisma.$transaction(async (tx) => {
      const priced = await this.price(tx, request);
      await refuse?.(tx, priced);
      const row = await this.persist(tx, request, priced);
      const { deliveryMode: _mode, ...seller } = await this.sellerFacts(
        priced.storeId,
        priced.deliveryMode,
        tx,
      );
      return {
        ...toView(row.id, row.expiresAt, priced),
        ...seller,
        onlineAvailable: await this.onlineAvailable(tx, priced),
      };
    });
  }

  async persist(tx: TransactionClient, request: QuoteRequest, priced: PricedQuote) {
    const c = priced.components;
    // Database clock: expiry is compared with now() in SQL at order time. Stored on the quote.
    const { validityMinutes } = await this.policies.require(
      'checkout.quote',
      { marketId: priced.marketId },
      tx,
    );
    const ttl = await tx.$queryRaw<{ expiresAt: Date }[]>`
      SELECT now() + make_interval(mins => ${validityMinutes}) AS "expiresAt"`;
    const expiresAt = ttl[0]!.expiresAt;
    return tx.priceQuote.create({
      data: {
        customerId: request.customerId,
        storeId: priced.storeId,
        marketId: priced.marketId,
        currency: priced.currency,
        addressId: request.address.addressId,
        serviceAreaId: priced.serviceAreaId,
        paymentMethod: priced.paymentMethod,
        cartHash: priced.cartHash,
        lines: priced.lines as unknown as object,
        promotionId: priced.discount?.promotionId ?? null,
        promoCode: priced.promoCode,
        promoNotice: priced.promoNotice,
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
        deliveryFeeRuleId: priced.deliveryFeeRule.id,
        deliveryFeeRuleVersion: priced.deliveryFeeRule.version,
        commissionRuleId: priced.commissionRule.id,
        commissionRuleVersion: priced.commissionRule.version,
        commissionStrategy: priced.commissionRule.strategy,
        commissionRateBps: priced.commissionRule.rateBps,
        commissionFixedMinor: priced.commissionRule.fixedMinor,
        expiresAt,
        windowStart: priced.window?.startsAt ?? null,
        windowEnd: priced.window?.endsAt ?? null,
        windowTimeZone: priced.window?.timeZone ?? null,
        windowCancellationDeadline: priced.window?.cancellationDeadline ?? null,
        arrivalFromMinutes: priced.arrival?.fromMinutes ?? null,
        arrivalToMinutes: priced.arrival?.toMinutes ?? null,
      },
    });
  }

  /**
   * What the customer chose on one of their quotes (re-quoting after QUOTE_CHANGED): the code
   * entered and the delivery window.
   */
  async choicesOf(
    customerId: string,
    quoteId: string,
  ): Promise<{ promoCode: string | null; windowStartsAt: Date | null }> {
    const q = await this.prisma.priceQuote.findFirst({
      where: { id: quoteId, customerId },
      select: { promoCode: true, windowStart: true },
    });
    return { promoCode: q?.promoCode ?? null, windowStartsAt: q?.windowStart ?? null };
  }

  private async sellerFacts(
    storeId: string,
    mode: PricedQuote['deliveryMode'] | undefined,
    db: TransactionClient,
  ) {
    const seller = await this.merchants.sellerNames(storeId, db);
    const current = mode ?? (await this.merchants.storeContext(storeId, db))?.deliveryMode;
    if (!seller || !current) throw new Error(`Store ${storeId} of a quote does not exist`);
    return {
      storeName: seller.storeName,
      storeNameAr: seller.storeNameAr,
      deliveryProvider: deliveryProviderOf(current),
      deliveryMode: current,
    };
  }

  /** A customer's own stored quote (e.g. the fresh one named by a QUOTE_CHANGED error). */
  async view(customerId: string, quoteId: string): Promise<QuoteView> {
    const q = await this.prisma.priceQuote.findFirst({ where: { id: quoteId, customerId } });
    if (!q) throw new DomainError('NOT_FOUND', 'QUOTE_NOT_FOUND', 'This quote does not exist.');
    const promotion = q.promotionId
      ? (await this.promotions.labels(this.prisma, [q.promotionId])).get(q.promotionId)
      : undefined;
    const discountMinor = (q.merchantDiscountMinor + q.platformDiscountMinor).toString();
    const { deliveryMode, ...seller } = await this.sellerFacts(q.storeId, undefined, this.prisma);
    return {
      quoteId: q.id,
      expiresAt: q.expiresAt,
      storeId: q.storeId,
      ...seller,
      currency: q.currency,
      paymentMethod: q.paymentMethod,
      onlineAvailable: await this.onlineAvailable(this.prisma, {
        marketId: q.marketId,
        deliveryMode,
        window: q.windowStart,
      }),
      lines: q.lines as unknown as QuotedLine[],
      itemsSubtotalMinor: q.itemsSubtotalMinor.toString(),
      discountMinor,
      discount: promotion
        ? { label: promotion.label, labelAr: promotion.labelAr, amountMinor: discountMinor }
        : null,
      promoNotice: q.promoNotice as PromoNotice | null,
      deliveryFeeMinor: q.deliveryFeeMinor.toString(),
      serviceFeeMinor: q.serviceFeeMinor.toString(),
      taxMinor: q.taxMinor.toString(),
      exactPayableMinor: q.exactPayableMinor.toString(),
      cashRoundingMinor: q.cashRoundingMinor.toString(),
      payableMinor: q.payableMinor.toString(),
      deliveryWindow:
        q.windowStart && q.windowEnd && q.windowTimeZone
          ? windowView({ startsAt: q.windowStart, endsAt: q.windowEnd }, q.windowTimeZone)
          : null,
      cancellationDeadline: q.windowCancellationDeadline,
      arrival: storedArrival(q),
    };
  }

  /**
   * Order creation (D-016): the stored quote must belong to the customer, must not have expired
   * (database clock), and a fresh pricing of the same request must match it exactly — every
   * component, line and rule version. Otherwise QUOTE_CHANGED (the caller issues a new quote).
   */
  async confirm(
    tx: TransactionClient,
    quoteId: string,
    request: QuoteRequest,
  ): Promise<{ quoteId: string; priced: PricedQuote }> {
    const rows = await tx.$queryRaw<{ id: string; expired: boolean }[]>`
      SELECT id, expires_at <= now() AS expired FROM price_quotes
       WHERE id = ${quoteId}::uuid AND customer_id = ${request.customerId}::uuid`;
    if (!rows[0]) {
      throw new DomainError('NOT_FOUND', 'QUOTE_NOT_FOUND', 'This quote does not exist.');
    }
    const stored = await tx.priceQuote.findUniqueOrThrow({ where: { id: quoteId } });
    // Order creation: hold the products until the order commits (D-069). The code is part of
    // what was quoted; one that stopped working is a changed quote.
    // The window too is part of what was quoted; one no longer offered is refused as such.
    const quoted = {
      ...request,
      promoCode: stored.promoCode,
      windowStartsAt: stored.windowStart,
    };
    const priced = await this.price(tx, quoted, new Date(), {
      lockProducts: true,
    }).catch((error: unknown) => {
      if (!isPromoRefusal(error)) throw error;
      // The store took its own couriers since the quote: said as it is (D-074b).
      if ((error as DomainError).code === 'PROMO_CODE_STORE_COURIER') throw error;
      throw quoteChanged(rows[0]!.expired);
    });
    const c = priced.components;
    const same =
      !rows[0].expired &&
      stored.cartHash === priced.cartHash &&
      stored.storeId === priced.storeId &&
      stored.payableMinor === c.payable.minor &&
      stored.exactPayableMinor === c.exactPayable.minor &&
      stored.itemsSubtotalMinor === c.itemsSubtotal.minor &&
      stored.deliveryFeeMinor === c.deliveryFee.minor &&
      stored.commissionMinor === c.commission.minor &&
      stored.promotionId === (priced.discount?.promotionId ?? null) &&
      stored.merchantDiscountMinor === c.merchantDiscounts.minor &&
      stored.platformDiscountMinor === c.platformDiscounts.minor &&
      stored.cashRoundingMinor === c.cashRoundingMinor &&
      stored.deliveryFeeRuleId === priced.deliveryFeeRule.id &&
      stored.deliveryFeeRuleVersion === priced.deliveryFeeRule.version &&
      stored.commissionRuleId === priced.commissionRule.id &&
      stored.commissionRuleVersion === priced.commissionRule.version &&
      stored.windowEnd?.getTime() === priced.window?.endsAt.getTime() &&
      stored.windowCancellationDeadline?.getTime() ===
        priced.window?.cancellationDeadline.getTime() &&
      canonicalJson(stored.lines) === canonicalJson(priced.lines);
    if (!same) throw quoteChanged(rows[0].expired);
    // The customer keeps the arrival time they were shown, even if it would be another one now.
    return { quoteId, priced: { ...priced, arrival: storedArrival(stored) } };
  }
}

const storedArrival = (q: {
  arrivalFromMinutes: number | null;
  arrivalToMinutes: number | null;
}): ArrivalRange | null =>
  q.arrivalFromMinutes === null || q.arrivalToMinutes === null
    ? null
    : { fromMinutes: q.arrivalFromMinutes, toMinutes: q.arrivalToMinutes };

const quoteChanged = (expired: boolean) =>
  new DomainError(
    'CONFLICT',
    'QUOTE_CHANGED',
    expired
      ? 'The quote has expired. Please review the new total.'
      : 'Prices or availability changed. Please review the new total.',
    [{ field: 'quoteId', issue: expired ? 'expired' : 'changed' }],
  );

/** Canonical selection hash: same store, address pin, lines and payment method ⇒ same hash. */
export function cartHash(request: QuoteRequest): string {
  const canonical = {
    storeId: request.storeId,
    addressId: request.address.addressId,
    lat: request.address.location.lat,
    lng: request.address.location.lng,
    marketId: request.address.marketId,
    paymentMethod: request.paymentMethod,
    // Only when a code was entered, so a quote without one keeps its hash.
    ...(request.promoCode ? { promoCode: request.promoCode.trim().toUpperCase() } : {}),
    // Likewise only for a later time.
    ...(request.windowStartsAt ? { windowStartsAt: request.windowStartsAt.toISOString() } : {}),
    lines: request.lines.map((l) => ({
      productId: l.productId,
      variantId: l.variantId ?? null,
      optionIds: [...(l.optionIds ?? [])].sort(),
      quantity: l.quantity,
    })),
  };
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

function toView(
  quoteId: string,
  expiresAt: Date,
  priced: PricedQuote,
): Omit<QuoteView, 'storeName' | 'storeNameAr' | 'deliveryProvider' | 'onlineAvailable'> {
  const c = priced.components;
  return {
    quoteId,
    expiresAt,
    storeId: priced.storeId,
    currency: priced.currency,
    paymentMethod: priced.paymentMethod,
    lines: priced.lines,
    itemsSubtotalMinor: c.itemsSubtotal.minor.toString(),
    discountMinor: (c.merchantDiscounts.minor + c.platformDiscounts.minor).toString(),
    discount: priced.discount
      ? {
          label: priced.discount.label,
          labelAr: priced.discount.labelAr,
          amountMinor: priced.discount.amountMinor.toString(),
        }
      : null,
    promoNotice: priced.promoNotice,
    deliveryFeeMinor: c.deliveryFee.minor.toString(),
    serviceFeeMinor: c.serviceFee.minor.toString(),
    taxMinor: c.tax.minor.toString(),
    exactPayableMinor: c.exactPayable.minor.toString(),
    cashRoundingMinor: c.cashRoundingMinor.toString(),
    payableMinor: c.payable.minor.toString(),
    deliveryWindow: priced.window ? windowView(priced.window, priced.window.timeZone) : null,
    cancellationDeadline: priced.window?.cancellationDeadline ?? null,
    arrival: priced.arrival,
  };
}
