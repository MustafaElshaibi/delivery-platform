import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { CatalogQueries, type LineSelection } from '../../catalog/catalog.public.js';
import { PublicStores } from '../../merchants/merchants.public.js';
import { MAX_LINE_QUANTITY } from '../../pricing/pricing.public.js';

export const MAX_CART_LINES = 50;

export interface CartItemView {
  id: string;
  productId: string;
  variantId: string | null;
  optionIds: string[];
  quantity: number;
  /** Current catalog data; null fields and `available: false` when the item can no longer be sold. */
  productName: string | null;
  variantName: string | null;
  options: { optionId: string; name: string; priceMinor: string }[];
  unitPriceMinor: string | null;
  available: boolean;
  unavailableReason: string | null;
}

export interface CartView {
  storeId: string | null;
  items: CartItemView[];
}

export interface AddItemInput extends LineSelection {
  storeId: string;
  replaceCart?: boolean;
}

const sameSelection = (
  a: { productId: string; variantId: string | null; optionIds: string[] },
  b: { productId: string; variantId?: string | null; optionIds?: readonly string[] },
) =>
  a.productId === b.productId &&
  a.variantId === (b.variantId ?? null) &&
  [...a.optionIds].sort().join() === [...(b.optionIds ?? [])].sort().join();

/**
 * The customer's cart (T-CART-001): one branch at a time. Adding an item from another branch is
 * refused with CART_STORE_MISMATCH unless the customer explicitly replaces the cart. Items are
 * validated against the live catalog when added; prices come from the catalog at quote time.
 */
@Injectable()
export class CartService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly catalog: CatalogQueries,
    private readonly stores: PublicStores,
  ) {}

  async get(customerId: string): Promise<CartView> {
    const cart = await this.prisma.cart.findUnique({
      where: { customerId },
      include: { items: { orderBy: { createdAt: 'asc' } } },
    });
    if (!cart) return { storeId: null, items: [] };
    const items: CartItemView[] = [];
    for (const item of cart.items) {
      try {
        const [line] = await this.catalog.priceLines(this.prisma, cart.storeId, [item]);
        items.push({
          ...base(item),
          productName: line!.productName,
          variantName: line!.variantName,
          options: line!.options.map((o) => ({
            optionId: o.optionId,
            name: o.name,
            priceMinor: o.priceMinor.toString(),
          })),
          unitPriceMinor: line!.unitPriceMinor.toString(),
          available: true,
          unavailableReason: null,
        });
      } catch (error) {
        if (!(error instanceof DomainError)) throw error;
        items.push({
          ...base(item),
          // A prescription refusal names its line, so the customer knows which one to remove.
          productName:
            error.code === 'PRESCRIPTION_REQUIRED' ? (error.details[0]?.issue ?? null) : null,
          variantName: null,
          options: [],
          unitPriceMinor: null,
          available: false,
          unavailableReason: error.code,
        });
      }
    }
    return { storeId: cart.storeId, items };
  }

  async addItem(customerId: string, input: AddItemInput): Promise<CartView> {
    if (!(await this.stores.isVisible(input.storeId))) {
      throw new DomainError('NOT_FOUND', 'STORE_NOT_FOUND', 'This store is not available.');
    }
    await this.prisma.$transaction(async (tx) => {
      await this.catalog.priceLines(tx, input.storeId, [input]);
      const cart = await this.lockCart(tx, customerId, input.storeId);
      if (cart.storeId !== input.storeId) {
        const count = await tx.cartItem.count({ where: { cartId: cart.id } });
        if (count > 0 && !input.replaceCart) {
          throw new DomainError(
            'CONFLICT',
            'CART_STORE_MISMATCH',
            'Your cart has items from another store. Replace the cart to continue.',
            [{ field: 'storeId', issue: cart.storeId }],
          );
        }
        await tx.cartItem.deleteMany({ where: { cartId: cart.id } });
        await tx.cart.update({ where: { id: cart.id }, data: { storeId: input.storeId } });
      }
      const items = await tx.cartItem.findMany({ where: { cartId: cart.id } });
      const existing = items.find((i) => sameSelection(i, input));
      if (existing) {
        const quantity = existing.quantity + input.quantity;
        if (quantity > MAX_LINE_QUANTITY) throw tooMany();
        await tx.cartItem.update({ where: { id: existing.id }, data: { quantity } });
      } else {
        if (items.length >= MAX_CART_LINES) {
          throw new DomainError('RULE_VIOLATION', 'CART_FULL', 'The cart has too many lines.', [
            { issue: `at most ${MAX_CART_LINES}` },
          ]);
        }
        await tx.cartItem.create({
          data: {
            cartId: cart.id,
            productId: input.productId,
            variantId: input.variantId ?? null,
            optionIds: [...(input.optionIds ?? [])],
            quantity: input.quantity,
          },
        });
      }
      await tx.cart.update({ where: { id: cart.id }, data: { updatedAt: new Date() } });
    });
    return this.get(customerId);
  }

  /**
   * Fills the cart with these lines of one branch (T-MOBILE-011); the caller has checked them. A
   * cart that holds anything is emptied only with the customer's consent, also when it is the
   * same branch's: adding to it would double what a repeated request sends.
   */
  async fill(
    customerId: string,
    storeId: string,
    lines: readonly LineSelection[],
    replaceCart: boolean,
  ): Promise<CartView> {
    await this.prisma.$transaction(async (tx) => {
      const cart = await this.lockCart(tx, customerId, storeId);
      const held = await tx.cartItem.deleteMany({ where: { cartId: cart.id } });
      if (held.count > 0 && !replaceCart) {
        throw new DomainError(
          'CONFLICT',
          'CART_NOT_EMPTY',
          'Your cart already has items. Replace the cart to continue.',
          [{ field: 'storeId', issue: cart.storeId }],
        );
      }
      const now = Date.now();
      await tx.cart.update({ where: { id: cart.id }, data: { storeId, updatedAt: new Date(now) } });
      await tx.cartItem.createMany({
        data: lines.map((line, i) => ({
          cartId: cart.id,
          productId: line.productId,
          variantId: line.variantId ?? null,
          optionIds: [...(line.optionIds ?? [])],
          quantity: line.quantity,
          // The cart lists its lines by time: keep the order's own sequence.
          createdAt: new Date(now + i),
        })),
      });
    });
    return this.get(customerId);
  }

  async setQuantity(customerId: string, itemId: string, quantity: number): Promise<CartView> {
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_LINE_QUANTITY)
      throw tooMany();
    const line = await this.prisma.cartItem.findFirst({
      where: { id: itemId, cart: { customerId } },
      select: { productId: true },
    });
    if (line) await this.catalog.assertNoPrescription(line.productId);
    const updated = await this.prisma.cartItem.updateMany({
      where: { id: itemId, cart: { customerId } },
      data: { quantity },
    });
    if (updated.count === 0) throw itemNotFound();
    return this.get(customerId);
  }

  async removeItem(customerId: string, itemId: string): Promise<CartView> {
    const removed = await this.prisma.cartItem.deleteMany({
      where: { id: itemId, cart: { customerId } },
    });
    if (removed.count === 0) throw itemNotFound();
    return this.get(customerId);
  }

  async clear(customerId: string, db: TransactionClient = this.prisma): Promise<void> {
    await db.cart.deleteMany({ where: { customerId } });
  }

  /** The cart as selections for quoting and ordering (one branch). */
  async selections(
    customerId: string,
    db: TransactionClient = this.prisma,
  ): Promise<{ storeId: string; lines: LineSelection[] } | null> {
    const cart = await db.cart.findUnique({
      where: { customerId },
      include: { items: { orderBy: { createdAt: 'asc' } } },
    });
    if (!cart || cart.items.length === 0) return null;
    return {
      storeId: cart.storeId,
      lines: cart.items.map((i) => ({
        productId: i.productId,
        variantId: i.variantId,
        optionIds: i.optionIds,
        quantity: i.quantity,
      })),
    };
  }

  /** Creates the cart if needed and locks it, so concurrent adds for one customer serialise. */
  private async lockCart(tx: TransactionClient, customerId: string, storeId: string) {
    // Insert-if-missing never fails on a concurrent first add (unlike upsert's insert race).
    await tx.cart.createMany({ data: [{ customerId, storeId }], skipDuplicates: true });
    const rows = await tx.$queryRaw<{ id: string; storeId: string }[]>`
      SELECT id, store_id AS "storeId" FROM carts WHERE customer_id = ${customerId}::uuid FOR UPDATE`;
    return rows[0]!;
  }
}

function base(item: {
  id: string;
  productId: string;
  variantId: string | null;
  optionIds: string[];
  quantity: number;
}) {
  return {
    id: item.id,
    productId: item.productId,
    variantId: item.variantId,
    optionIds: item.optionIds,
    quantity: item.quantity,
  };
}

const tooMany = () =>
  new DomainError('INVALID_INPUT', 'INVALID_QUANTITY', 'The quantity is not valid.', [
    { field: 'quantity', issue: `1–${MAX_LINE_QUANTITY}` },
  ]);

const itemNotFound = () =>
  new DomainError('NOT_FOUND', 'CART_ITEM_NOT_FOUND', 'This cart item does not exist.');
