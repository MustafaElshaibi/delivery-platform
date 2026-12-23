import { Injectable } from '@nestjs/common';
import { escapeLike, type SearchTerms } from '../../../common/search/search-terms.js';
import { Prisma } from '../../../generated/prisma/client.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { containsEveryWord, withStatementTimeout } from '../../../platform/database/search.js';
import { CatalogQueries } from './catalog-queries.js';

/** The most matching products a search result shows per branch. */
export const SEARCH_PRODUCTS_PER_STORE = 3;

export interface SearchProduct {
  id: string;
  name: string;
  nameAr: string | null;
  /** What the menu lists: the cheapest available variant's price, or the product's. */
  priceMinor: string;
  imageUrl: string | null;
  requiresPrescription: boolean;
  /** False when every variant is sold out. */
  available: boolean;
}

export interface StoreProducts {
  products: SearchProduct[];
  /** More products of the branch match than are listed. */
  moreProducts: boolean;
}

/**
 * The products a customer may find (T-CATALOG-006): exactly the menu's (not deleted, active,
 * available, in an active category), matched by name in either language.
 */
const matching = (storeIds: string[], terms: SearchTerms) => Prisma.sql`
  FROM products p
  JOIN categories c ON c.id = p.category_id AND c.is_active
 WHERE p.store_id = ANY(${storeIds}::uuid[])
   AND p.deleted_at IS NULL AND p.is_active AND p.is_available
   AND ${containsEveryWord(Prisma.sql`p.search_text`, terms.words)}`;

@Injectable()
export class ProductSearch {
  constructor(
    private readonly prisma: PrismaService,
    private readonly catalog: CatalogQueries,
  ) {}

  /** Of these branches, the ones selling a matching product. */
  async storesSelling(
    db: TransactionClient,
    storeIds: string[],
    terms: SearchTerms,
  ): Promise<Set<string>> {
    const rows = await db.$queryRaw<{ storeId: string }[]>`
      SELECT DISTINCT p.store_id AS "storeId" ${matching(storeIds, terms)}`;
    return new Set(rows.map((r) => r.storeId));
  }

  /**
   * Per branch, its first matching products (a name starting with the text first, then menu
   * order), in two queries for the whole page.
   */
  async productsOf(storeIds: string[], terms: SearchTerms): Promise<Map<string, StoreProducts>> {
    if (storeIds.length === 0) return new Map();
    const prefix = `${escapeLike(terms.text)}%`;
    const found = await withStatementTimeout(
      this.prisma,
      (db) =>
        db.$queryRaw<{ id: string; storeId: string }[]>`
        SELECT id, store_id AS "storeId" FROM (
          SELECT p.id, p.store_id, row_number() OVER (
                   PARTITION BY p.store_id
                   ORDER BY (search_normalize(p.name) LIKE ${prefix}
                             OR search_normalize(COALESCE(p.name_ar, '')) LIKE ${prefix}) DESC,
                            p.sort_order, p.name, p.id) AS n
          ${matching(storeIds, terms)}
        ) ranked
        WHERE n <= ${SEARCH_PRODUCTS_PER_STORE + 1}
        ORDER BY store_id, n`,
    );
    const rows = await this.prisma.product.findMany({
      where: { id: { in: found.map((f) => f.id) } },
      include: {
        variants: { where: { isActive: true }, select: { priceMinor: true, isAvailable: true } },
      },
    });
    const images = await this.catalog.images(rows);
    const byId = new Map(rows.map((r) => [r.id, r]));
    const result = new Map<string, StoreProducts>();
    for (const { id, storeId } of found) {
      const entry = result.get(storeId) ?? { products: [], moreProducts: false };
      result.set(storeId, entry);
      if (entry.products.length === SEARCH_PRODUCTS_PER_STORE) {
        entry.moreProducts = true;
        continue;
      }
      const p = byId.get(id)!;
      const sellable = p.variants.filter((v) => v.isAvailable);
      const price = sellable.length
        ? sellable.reduce((a, v) => (v.priceMinor < a ? v.priceMinor : a), sellable[0]!.priceMinor)
        : p.priceMinor;
      entry.products.push({
        id: p.id,
        name: p.name,
        nameAr: p.nameAr,
        priceMinor: price.toString(),
        imageUrl: p.imageFileId ? (images.get(p.imageFileId) ?? null) : null,
        requiresPrescription: p.requiresPrescription,
        available: p.variants.length === 0 || sellable.length > 0,
      });
    }
    return result;
  }
}
