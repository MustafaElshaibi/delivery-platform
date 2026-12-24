import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import { CatalogQueries, type LineSelection } from '../../catalog/catalog.public.js';
import { PublicStores, storeNotVisible } from '../../merchants/merchants.public.js';
import { CartService, type CartView } from './cart.service.js';

/** A line of the past order that the store does not sell that way any more. */
export interface SkippedLine {
  productName: string;
  productNameAr: string | null;
  variantName: string | null;
  quantity: number;
  /** ITEM_UNAVAILABLE, INVALID_SELECTION (its choices changed) or PRESCRIPTION_REQUIRED. */
  reason: string;
}

/**
 * "Order again" (T-MOBILE-011): fills the cart with what the customer asked for in a past order.
 * Every line is checked against today's catalog, so nothing of the old order's prices is used;
 * lines that cannot be sold now are left out and named. Places nothing: checkout still quotes.
 */
@Injectable()
export class OrderAgain {
  constructor(
    private readonly prisma: PrismaService,
    private readonly catalog: CatalogQueries,
    private readonly stores: PublicStores,
    private readonly carts: CartService,
  ) {}

  async fillCart(
    customerId: string,
    orderId: string,
    replaceCart: boolean,
  ): Promise<{ cart: CartView; skipped: SkippedLine[] }> {
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, customerId },
      select: {
        storeId: true,
        items: { orderBy: { position: 'asc' }, include: { options: true } },
      },
    });
    if (!order) throw new DomainError('NOT_FOUND', 'ORDER_NOT_FOUND', 'This order does not exist.');
    if (!(await this.stores.isVisible(order.storeId))) throw storeNotVisible();

    const lines: LineSelection[] = [];
    const skipped: SkippedLine[] = [];
    for (const item of order.items) {
      const reason = await this.whyNot(order.storeId, item);
      if (reason === null) {
        lines.push({
          productId: item.productId!,
          variantId: item.variantId,
          optionIds: item.options.map((o) => o.optionId!),
          quantity: item.quantity,
        });
      } else {
        skipped.push({
          productName: item.productName,
          productNameAr: item.productNameAr,
          variantName: item.variantName,
          quantity: item.quantity,
          reason,
        });
      }
    }
    if (lines.length === 0) {
      throw new DomainError(
        'RULE_VIOLATION',
        'ORDER_AGAIN_UNAVAILABLE',
        'Nothing from this order is available now.',
      );
    }
    return { cart: await this.carts.fill(customerId, order.storeId, lines, replaceCart), skipped };
  }

  /** Why today's catalog refuses the line, or null when it can be sold. */
  private async whyNot(
    storeId: string,
    item: {
      productId: string | null;
      variantId: string | null;
      quantity: number;
      options: { optionId: string | null }[];
    },
  ): Promise<string | null> {
    if (item.productId === null) return 'ITEM_UNAVAILABLE';
    const optionIds = item.options.flatMap((o) => (o.optionId ? [o.optionId] : []));
    if (optionIds.length !== item.options.length) return 'INVALID_SELECTION';
    try {
      await this.catalog.priceLines(this.prisma, storeId, [
        { productId: item.productId, variantId: item.variantId, optionIds, quantity: 1 },
      ]);
      return null;
    } catch (error) {
      if (error instanceof DomainError) return error.code;
      throw error;
    }
  }
}
