import { Injectable } from '@nestjs/common';
import type { TransactionClient } from '../../../platform/database/prisma.service.js';
import {
  bestOffer,
  type DiscountCandidate,
  type DiscountCart,
  type DiscountLine,
  evaluate,
  type FundedBy,
  promoCodeRefusal,
  type PromoNotice,
} from '../domain/discount.js';

export interface PromotionQuery {
  marketId: string;
  currency: string;
  storeId: string;
  storeType: string;
  customerId: string;
  firstOrder: boolean;
  /**
   * The store may deliver with its own couriers (STORE_ONLY or STORE_FIRST_THEN_PLATFORM): it
   * keeps the cash, so a platform code never applies there (D-074b). Its own offers still do.
   */
  storeMayUseOwnCouriers: boolean;
  /** As typed; matched in upper case. */
  promoCode: string | null;
  lines: readonly DiscountLine[];
}

export interface AppliedDiscount {
  promotionId: string;
  fundedBy: FundedBy;
  label: string;
  labelAr: string | null;
  amountMinor: bigint;
  /** One per line, in the order given. */
  shares: bigint[];
}

type Row = NonNullable<Awaited<ReturnType<TransactionClient['promotion']['findFirst']>>> & {
  products: { productId: string }[];
};

/**
 * Which discount a priced cart gets (ADR-0048): the largest store offer, or the platform code when
 * it is worth more. Reads only; the budget is reserved at order creation.
 */
@Injectable()
export class PromotionPricing {
  async choose(
    db: TransactionClient,
    query: PromotionQuery,
  ): Promise<{ discount: AppliedDiscount | null; notice: PromoNotice | null }> {
    const [clock] = await db.$queryRaw<{ now: Date }[]>`SELECT now() AS now`;
    const now = clock!.now;
    const cart: DiscountCart = {
      storeId: query.storeId,
      storeType: query.storeType,
      firstOrder: query.firstOrder,
      lines: query.lines,
    };
    const offers = await db.promotion.findMany({
      where: {
        fundedBy: 'MERCHANT',
        storeId: query.storeId,
        marketId: query.marketId,
        currency: query.currency,
        status: 'ACTIVE',
        startsAt: { lte: now },
        endsAt: { gt: now },
      },
      include: { products: { select: { productId: true } } },
    });
    const candidates = await Promise.all(
      offers.map((o) => this.candidate(db, o, query.customerId)),
    );
    const offer = bestOffer(candidates, cart);
    const applied = (row: Row, amountMinor: bigint, shares: bigint[]): AppliedDiscount => ({
      promotionId: row.id,
      fundedBy: row.fundedBy,
      label: row.name,
      labelAr: row.nameAr,
      amountMinor,
      shares,
    });
    const fromOffer = offer
      ? applied(
          offers.find((o) => o.id === offer.candidate.id)!,
          offer.amountMinor,
          offer.shares,
        )
      : null;
    if (!query.promoCode) return { discount: fromOffer, notice: null };

    const row = await this.code(db, query, now);
    // After the code lookup: a code that is not running still answers as unknown or ended.
    if (query.storeMayUseOwnCouriers) throw promoCodeRefusal('STORE_COURIER');
    const result = evaluate(await this.candidate(db, row, query.customerId), cart);
    if (!result.ok) throw promoCodeRefusal(result.reason);
    if (fromOffer && result.amountMinor <= fromOffer.amountMinor) {
      return { discount: fromOffer, notice: 'PROMO_STORE_OFFER_BETTER' };
    }
    return { discount: applied(row, result.amountMinor, result.shares), notice: null };
  }

  /** The running code of the market, or the refusal that says the least a customer needs. */
  private async code(db: TransactionClient, query: PromotionQuery, now: Date): Promise<Row> {
    const rows = await db.promotion.findMany({
      where: { marketId: query.marketId, code: query.promoCode!.trim().toUpperCase() },
      orderBy: { createdAt: 'desc' },
      include: { products: { select: { productId: true } } },
    });
    const row = rows.find((r) => r.status !== 'ENDED');
    if (!row) {
      throw promoCodeRefusal(rows.some((r) => r.activatedAt) ? 'ENDED' : 'UNKNOWN');
    }
    if (row.status === 'DRAFT' || row.startsAt > now || row.currency !== query.currency) {
      throw promoCodeRefusal('UNKNOWN');
    }
    if (row.status === 'PAUSED' || row.endsAt <= now) throw promoCodeRefusal('ENDED');
    return row;
  }

  private async candidate(
    db: TransactionClient,
    row: Row,
    customerId: string,
  ): Promise<DiscountCandidate> {
    const customerUses =
      row.perCustomerLimit === null
        ? 0
        : await db.promotionRedemption.count({
            where: { promotionId: row.id, customerId, status: { in: ['RESERVED', 'SPENT'] } },
          });
    return {
      id: row.id,
      fundedBy: row.fundedBy,
      terms: {
        type: row.discountType,
        rateBps: row.rateBps,
        maxDiscountMinor: row.maxDiscountMinor,
        amountMinor: row.amountMinor,
      },
      productIds: row.productScope === 'ALL' ? null : row.products.map((p) => p.productId),
      minItemsMinor: row.minItemsMinor,
      firstOrderOnly: row.firstOrderOnly,
      storeIds: row.storeIds,
      storeTypes: row.storeTypes,
      budgetLeftMinor:
        row.budgetMinor === null ? null : row.budgetMinor - row.reservedMinor - row.spentMinor,
      perCustomerLimit: row.perCustomerLimit,
      customerUses,
    };
  }

  /** The customer-facing names of promotions (stored quotes and order views). */
  async labels(
    db: TransactionClient,
    ids: readonly string[],
  ): Promise<Map<string, { label: string; labelAr: string | null }>> {
    if (ids.length === 0) return new Map();
    const rows = await db.promotion.findMany({
      where: { id: { in: [...ids] } },
      select: { id: true, name: true, nameAr: true },
    });
    return new Map(rows.map((r) => [r.id, { label: r.name, labelAr: r.nameAr }]));
  }
}
