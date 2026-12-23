import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { FileQueries } from '../../files/files.public.js';
import { searchWords } from '../domain/search-text.js';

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

/** What a search found in one branch: the best matches, and how many there are in all. */
export interface StoreMatches {
  storeId: string;
  matchCount: number;
  products: PublicProduct[];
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

  /**
   * Products of these branches with every word of `query` in the name or description, whatever
   * the Arabic spelling (T-CATALOG-005). Branches with a match in a name come first; each
   * carries at most `perStore` products.
   */
  async searchProducts(
    storeIds: readonly string[],
    query: string,
    limit: { stores: number; perStore: number },
  ): Promise<StoreMatches[]> {
    const words = searchWords(query);
    if (storeIds.length === 0 || words.length === 0) return [];
    const patterns = words.map((w) => `%${w.replace(/[\\%_]/g, '\\$&')}%`);
    const hits = await this.prisma.$queryRaw<{ id: string; storeId: string; matchCount: number }[]>`
      WITH found AS (
        SELECT p.id, p.store_id, p.sort_order, p.name,
               p.search_name LIKE ALL(${patterns}::text[]) AS named
        FROM products p
        JOIN categories c ON c.id = p.category_id
        WHERE p.store_id = ANY(${storeIds}::uuid[])
          AND p.deleted_at IS NULL AND p.is_active AND p.is_available AND c.is_active
          AND p.search_name || ' ' || p.search_details LIKE ALL(${patterns}::text[])
      ), ranked AS (
        SELECT f.*,
               row_number() OVER (
                 PARTITION BY store_id ORDER BY named DESC, sort_order, name, id
               ) AS place,
               count(*) OVER (PARTITION BY store_id)::int AS matches,
               bool_or(named) OVER (PARTITION BY store_id) AS store_named
        FROM found f
      ), stores AS (
        SELECT store_id FROM ranked WHERE place = 1
        ORDER BY store_named DESC, matches DESC, store_id
        LIMIT ${limit.stores}
      )
      SELECT r.id, r.store_id AS "storeId", r.matches AS "matchCount"
      FROM ranked r JOIN stores s USING (store_id)
      WHERE r.place <= ${limit.perStore}
      ORDER BY r.store_named DESC, r.matches DESC, r.store_id, r.place`;
    const rows = await this.prisma.product.findMany({
      where: { id: { in: hits.map((h) => h.id) } },
      include: productInclude,
    });
    const images = await this.images(rows);
    const products = new Map(rows.map((r) => [r.id, toPublic(r, images)]));
    const found = new Map<string, StoreMatches>();
    for (const hit of hits) {
      const product = products.get(hit.id);
      if (!product) continue;
      const store = found.get(hit.storeId) ?? {
        storeId: hit.storeId,
        matchCount: hit.matchCount,
        products: [],
      };
      store.products.push(product);
      found.set(hit.storeId, store);
    }
    return [...found.values()];
  }

  async publicProduct(productId: string): Promise<(PublicProduct & { storeId: string }) | null> {
    const p = await this.prisma.product.findFirst({
      where: { id: productId, deletedAt: null, isActive: true, category: { isActive: true } },
      include: productInclude,
    });
    return p ? { ...toPublic(p, await this.images([p])), storeId: p.storeId } : null;
  }

  /**
   * Checks every selection against the live catalog of `storeId` and returns current prices.
   * Throws ITEM_UNAVAILABLE (removed, inactive, hidden, sold out, or another branch's item) or
   * INVALID_SELECTION (variant missing or not allowed, unknown or duplicate options, choice
   * limits). Runs in the caller's transaction so order creation prices what it reserves.
   */
  async priceLines(
    db: TransactionClient,
    storeId: string,
    selections: readonly LineSelection[],
  ): Promise<CatalogLine[]> {
    const ids = [...new Set(selections.map((s) => s.productId))];
    const products = await db.product.findMany({
      where: { id: { in: ids }, storeId },
      include: productInclude,
    });
    const byId = new Map(products.map((p) => [p.id, p]));
    return selections.map((sel) => {
      const p = byId.get(sel.productId);
      if (!p || p.deletedAt) throw unavailable(sel.productId, 'not on this menu');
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
