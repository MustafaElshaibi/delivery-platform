import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { FileQueries } from '../../files/files.public.js';

/** What a customer selected for one cart or order line. */
export interface LineSelection {
  productId: string;
  variantId?: string | null;
  optionIds?: readonly string[];
  quantity: number;
}

/**
 * A selection checked against the live catalog, with the current prices and names. Pricing and
 * ordering use this (never catalog tables) and snapshot it on quotes and orders.
 */
export interface CatalogLine {
  productId: string;
  variantId: string | null;
  productName: string;
  productNameAr: string | null;
  variantName: string | null;
  unitPriceMinor: bigint;
  options: { optionId: string; groupName: string; name: string; priceMinor: bigint }[];
  quantity: number;
}

export interface PublicOption {
  id: string;
  name: string;
  nameAr: string | null;
  priceMinor: string;
  isAvailable: boolean;
}

export interface PublicProduct {
  id: string;
  categoryId: string;
  name: string;
  nameAr: string | null;
  description: string | null;
  priceMinor: string;
  /** Public URL of the picture, or null. */
  imageUrl: string | null;
  /** Listed, but not sold in the app (D-069). */
  requiresPrescription: boolean;
  variants: {
    id: string;
    name: string;
    nameAr: string | null;
    priceMinor: string;
    isAvailable: boolean;
  }[];
  optionGroups: {
    id: string;
    name: string;
    nameAr: string | null;
    minSelect: number;
    maxSelect: number;
    options: PublicOption[];
  }[];
}

export interface PublicCategory {
  id: string;
  name: string;
  nameAr: string | null;
}

const order = [{ sortOrder: 'asc' as const }, { name: 'asc' as const }];

const productInclude = {
  category: { select: { isActive: true } },
  variants: { where: { isActive: true }, orderBy: order },
  optionGroups: { orderBy: order, include: { options: { orderBy: order } } },
};

const unavailable = (productId: string, issue: string) =>
  new DomainError('RULE_VIOLATION', 'ITEM_UNAVAILABLE', 'An item is not available.', [
    { field: productId, issue },
  ]);

/** D-069: names the refused line (the product id and its name). */
const prescriptionRequired = (productId: string, name: string) =>
  new DomainError(
    'RULE_VIOLATION',
    'PRESCRIPTION_REQUIRED',
    `${name} needs a prescription and is not sold in the app.`,
    [{ field: productId, issue: name }],
  );

const invalidSelection = (productId: string, issue: string) =>
  new DomainError('RULE_VIOLATION', 'INVALID_SELECTION', 'The selected options are not valid.', [
    { field: productId, issue },
  ]);

/**
 * Public contract of the catalog for customers, carts, quotes and orders (T-CATALOG-004).
 * Customers see active categories and active, available products only; stock quantities are
 * never exposed.
 */
@Injectable()
export class CatalogQueries {
  constructor(
    private readonly prisma: PrismaService,
    private readonly files: FileQueries,
  ) {}

  /** Public picture URLs of these products (deleted or unfinished files are absent). */
  private async images(
    rows: readonly { imageFileId: string | null }[],
  ): Promise<Map<string, string>> {
    const found = await this.files.publicFiles(
      'PRODUCT_IMAGE',
      rows.flatMap((r) => (r.imageFileId ? [r.imageFileId] : [])),
    );
    return new Map([...found].map(([id, f]) => [id, f.url]));
  }

  /** Refuses a product that needs a prescription (changing a line already in a cart). */
  async assertNoPrescription(productId: string): Promise<void> {
    const p = await this.prisma.product.findUnique({
      where: { id: productId },
      select: { name: true, requiresPrescription: true },
    });
    if (p?.requiresPrescription) throw prescriptionRequired(productId, p.name);
  }

  async publicCategories(storeId: string): Promise<PublicCategory[]> {
    const rows = await this.prisma.category.findMany({
      where: { storeId, isActive: true },
      orderBy: order,
      select: { id: true, name: true, nameAr: true },
    });
    return rows;
  }

  async publicProducts(
    storeId: string,
    filter: { categoryId?: string; q?: string } = {},
  ): Promise<PublicProduct[]> {
    const q = filter.q?.trim();
    const rows = await this.prisma.product.findMany({
      where: {
        storeId,
        deletedAt: null,
        isActive: true,
        isAvailable: true,
        category: { isActive: true },
        ...(filter.categoryId ? { categoryId: filter.categoryId } : {}),
        ...(q
          ? {
              OR: [
                { name: { contains: q, mode: 'insensitive' as const } },
                { nameAr: { contains: q, mode: 'insensitive' as const } },
              ],
            }
          : {}),
      },
      orderBy: order,
      include: productInclude,
    });
    const images = await this.images(rows);
    return rows.map((r) => toPublic(r, images));
  }

  async publicProduct(productId: string): Promise<(PublicProduct & { storeId: string }) | null> {
    const p = await this.prisma.product.findFirst({
      where: { id: productId, deletedAt: null, isActive: true, category: { isActive: true } },
      include: productInclude,
    });
    return p ? { ...toPublic(p, await this.images([p])), storeId: p.storeId } : null;
  }

  /** Whether every id is a current product of the store (store offers, ADR-0048). */
  async allBelongTo(
    db: TransactionClient,
    storeId: string,
    productIds: readonly string[],
  ): Promise<boolean> {
    const found = await db.product.count({
      where: { id: { in: [...productIds] }, storeId, deletedAt: null },
    });
    return found === new Set(productIds).size;
  }

  /**
   * Checks every selection against the live catalog of `storeId` and returns current prices.
   * Throws PRESCRIPTION_REQUIRED (D-069), ITEM_UNAVAILABLE (removed, inactive, hidden, sold out, or another branch's item) or
   * INVALID_SELECTION (variant missing or not allowed, unknown or duplicate options, choice
   * limits). Runs in the caller's transaction so order creation prices what it reserves.
   *
   * `lockProducts` is for order creation only: the product rows are share-locked until the
   * transaction ends, so a mark (or any other product change) either committed before and is
   * seen here, or waits for the order. Cart and quote reads take no lock.
   */
  async priceLines(
    db: TransactionClient,
    storeId: string,
    selections: readonly LineSelection[],
    options: { lockProducts?: boolean } = {},
  ): Promise<CatalogLine[]> {
    const ids = [...new Set(selections.map((s) => s.productId))];
    if (options.lockProducts) {
      await db.$queryRaw`
        SELECT id FROM products
         WHERE id = ANY(${ids}::uuid[]) AND store_id = ${storeId}::uuid
         ORDER BY id FOR SHARE`;
    }
    const products = await db.product.findMany({
      where: { id: { in: ids }, storeId },
      include: productInclude,
    });
    const byId = new Map(products.map((p) => [p.id, p]));
    return selections.map((sel) => {
      const p = byId.get(sel.productId);
      if (!p || p.deletedAt) throw unavailable(sel.productId, 'not on this menu');
      if (p.requiresPrescription) throw prescriptionRequired(p.id, p.name);
      if (!p.isActive || !p.category.isActive) throw unavailable(p.id, 'not offered');
      if (!p.isAvailable) throw unavailable(p.id, 'sold out');

      let variant: (typeof p.variants)[number] | null = null;
      if (p.variants.length > 0) {
        if (!sel.variantId) throw invalidSelection(p.id, 'choose a variant');
        variant = p.variants.find((v) => v.id === sel.variantId) ?? null;
        if (!variant) throw invalidSelection(p.id, 'unknown variant');
        if (!variant.isAvailable) throw unavailable(p.id, `variant ${variant.name} sold out`);
      } else if (sel.variantId) {
        throw invalidSelection(p.id, 'this product has no variants');
      }

      const optionIds = sel.optionIds ?? [];
      if (new Set(optionIds).size !== optionIds.length) {
        throw invalidSelection(p.id, 'an option is selected twice');
      }
      const chosen: CatalogLine['options'] = [];
      for (const group of p.optionGroups) {
        const picked = group.options.filter((o) => optionIds.includes(o.id));
        if (picked.length < group.minSelect || picked.length > group.maxSelect) {
          throw invalidSelection(
            p.id,
            `${group.name}: choose ${group.minSelect}–${group.maxSelect}`,
          );
        }
        for (const o of picked) {
          if (!o.isAvailable) throw unavailable(p.id, `option ${o.name} sold out`);
          chosen.push({
            optionId: o.id,
            groupName: group.name,
            name: o.name,
            priceMinor: o.priceMinor,
          });
        }
      }
      if (chosen.length !== optionIds.length) {
        throw invalidSelection(p.id, 'an option does not belong to this product');
      }
      return {
        productId: p.id,
        variantId: variant?.id ?? null,
        productName: p.name,
        productNameAr: p.nameAr,
        variantName: variant?.name ?? null,
        unitPriceMinor: variant ? variant.priceMinor : p.priceMinor,
        options: chosen,
        quantity: sel.quantity,
      };
    });
  }
}

function toPublic(
  p: {
    id: string;
    categoryId: string;
    name: string;
    nameAr: string | null;
    description: string | null;
    priceMinor: bigint;
    imageFileId: string | null;
    requiresPrescription: boolean;
    variants: {
      id: string;
      name: string;
      nameAr: string | null;
      priceMinor: bigint;
      isAvailable: boolean;
    }[];
    optionGroups: {
      id: string;
      name: string;
      nameAr: string | null;
      minSelect: number;
      maxSelect: number;
      options: {
        id: string;
        name: string;
        nameAr: string | null;
        priceMinor: bigint;
        isAvailable: boolean;
      }[];
    }[];
  },
  images: ReadonlyMap<string, string>,
): PublicProduct {
  return {
    id: p.id,
    categoryId: p.categoryId,
    name: p.name,
    nameAr: p.nameAr,
    description: p.description,
    priceMinor: p.priceMinor.toString(),
    imageUrl: p.imageFileId ? (images.get(p.imageFileId) ?? null) : null,
    requiresPrescription: p.requiresPrescription,
    variants: p.variants.map((v) => ({
      id: v.id,
      name: v.name,
      nameAr: v.nameAr,
      priceMinor: v.priceMinor.toString(),
      isAvailable: v.isAvailable,
    })),
    optionGroups: p.optionGroups.map((g) => ({
      id: g.id,
      name: g.name,
      nameAr: g.nameAr,
      minSelect: g.minSelect,
      maxSelect: g.maxSelect,
      options: g.options.map((o) => ({
        id: o.id,
        name: o.name,
        nameAr: o.nameAr,
        priceMinor: o.priceMinor.toString(),
        isAvailable: o.isAvailable,
      })),
    })),
  };
}
