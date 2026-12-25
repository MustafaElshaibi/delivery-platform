import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import {
  CatalogLineRefusal,
  CatalogQueries,
  type LineRefusalReason,
  type LineSelection,
} from '../../catalog/catalog.public.js';
import { InventoryService, unitKey } from '../../inventory/inventory.public.js';
import {
  MerchantQueries,
  PublicStores,
  storeNotVisible,
} from '../../merchants/merchants.public.js';
import { isTerminal } from '../domain/order-state.js';
import { orderedLines, type OrderedLine } from '../domain/reorder.js';
import { revisionLines } from '../domain/order-revision.js';
import { CartService, type CartView } from './cart.service.js';

export type ReorderReason = LineRefusalReason | 'STOCK';

/** A line of the old order that is not in the cart as it was. */
export interface ReorderChange {
  productName: string;
  productNameAr: string | null;
  variantName: string | null;
  reason: ReorderReason;
  orderedQuantity: number;
  /** 0 = left out; less than ordered = reduced to the stock there is. */
  addedQuantity: number;
}

/** An added line whose price for one unit, with its options, is not what it was. */
export interface ReorderPriceChange {
  productName: string;
  productNameAr: string | null;
  variantName: string | null;
  oldUnitPriceMinor: string;
  newUnitPriceMinor: string;
}

export interface ReorderView {
  storeId: string;
  currency: string;
  /** False when nothing can be bought any more; the cart is then untouched. */
  filled: boolean;
  changes: ReorderChange[];
  priceChanges: ReorderPriceChange[];
  cart: CartView;
}

/**
 * Order again (T-MOBILE-011, D-070): the cart is filled from one of the customer's own finished
 * orders with what can still be bought. Each line is checked by the catalog's one validation
 * (`priceLines`) and, on tracked branches, against the stock there is now. Nothing of the old
 * order's money is used: the cart holds selections only and the quote prices them.
 */
@Injectable()
export class ReorderService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly carts: CartService,
    private readonly catalog: CatalogQueries,
    private readonly inventory: InventoryService,
    private readonly merchants: MerchantQueries,
    private readonly stores: PublicStores,
  ) {}

  async again(customerId: string, orderId: string, replaceCart: boolean): Promise<ReorderView> {
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, customerId },
      select: {
        storeId: true,
        status: true,
        currency: true,
        items: { orderBy: { position: 'asc' }, include: { options: true } },
        revisions: { orderBy: { revisionNumber: 'desc' }, take: 1, select: { lines: true } },
      },
    });
    if (!order) throw new DomainError('NOT_FOUND', 'ORDER_NOT_FOUND', 'This order does not exist.');
    if (!isTerminal(order.status)) {
      throw new DomainError(
        'RULE_VIOLATION',
        'ORDER_STILL_OPEN',
        'This order is not finished yet.',
      );
    }
    // The same rule as adding to the cart: a hidden store takes nothing, a closed one does.
    if (!(await this.stores.isVisible(order.storeId))) throw storeNotVisible();

    const revision = order.revisions[0];
    const lines = orderedLines(order.items, revision ? revisionLines(revision.lines) : null);
    const result = await this.prisma.$transaction(async (tx) => {
      const checked = await this.check(tx, order.storeId, lines);
      // Nothing to add: never empty the customer's cart for nothing.
      if (checked.selections.length > 0) {
        await this.carts.fill(tx, customerId, order.storeId, checked.selections, replaceCart);
      }
      return checked;
    });
    return {
      storeId: order.storeId,
      currency: order.currency,
      filled: result.selections.length > 0,
      changes: result.changes,
      priceChanges: result.priceChanges,
      cart: await this.carts.get(customerId),
    };
  }

  private async check(tx: TransactionClient, storeId: string, lines: readonly OrderedLine[]) {
    const selections: LineSelection[] = [];
    const changes: ReorderChange[] = [];
    const priceChanges: ReorderPriceChange[] = [];
    const store = await this.merchants.storeContext(storeId, tx);
    const tracked = store?.inventoryMode === 'TRACKED';
    /** What is left of each stock unit after the lines before this one. */
    const left = new Map<string, number>();
    for (const line of lines) {
      const change = (reason: ReorderReason, addedQuantity: number) =>
        changes.push({
          productName: line.productName,
          productNameAr: line.productNameAr,
          variantName: line.variantName,
          reason,
          orderedQuantity: line.quantity,
          addedQuantity,
        });
      const { productId, optionIds } = line;
      if (productId === null) {
        change('REMOVED', 0);
        continue;
      }
      // A choice recorded without an id cannot be picked again.
      if (optionIds === null) {
        change('OPTION_GONE', 0);
        continue;
      }
      const selection = {
        productId,
        variantId: line.variantId,
        optionIds,
        quantity: line.quantity,
      };
      let current;
      try {
        [current] = await this.catalog.priceLines(tx, storeId, [selection]);
      } catch (error) {
        if (!(error instanceof CatalogLineRefusal)) throw error;
        change(error.reason, 0);
        continue;
      }
      let quantity = line.quantity;
      if (tracked) {
        const key = unitKey(productId, line.variantId);
        if (!left.has(key)) {
          const items = await this.inventory.itemsFor(tx, storeId, [current!]);
          left.set(key, Math.max(items.get(key)?.available ?? 0, 0));
        }
        quantity = Math.min(quantity, left.get(key)!);
        left.set(key, left.get(key)! - quantity);
        if (quantity < line.quantity) change('STOCK', quantity);
        if (quantity === 0) continue;
      }
      selections.push({ ...selection, quantity });
      const price = current!.options.reduce(
        (sum, o) => sum + o.priceMinor,
        current!.unitPriceMinor,
      );
      if (price !== line.unitPriceMinor) {
        priceChanges.push({
          productName: line.productName,
          productNameAr: line.productNameAr,
          variantName: line.variantName,
          oldUnitPriceMinor: line.unitPriceMinor.toString(),
          newUnitPriceMinor: price.toString(),
        });
      }
    }
    return { selections, changes, priceChanges };
  }
}
