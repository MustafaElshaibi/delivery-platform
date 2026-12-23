import { Injectable } from '@nestjs/common';
import { type ListedStoreView, PublicStores } from '../../merchants/merchants.public.js';
import { CatalogQueries, type PublicProduct } from './catalog-queries.js';

export interface ProductSearchResult {
  store: ListedStoreView;
  matchCount: number;
  products: PublicProduct[];
}

const LIMIT = { stores: 30, perStore: 3 };

/**
 * Finds a dish or product across the branches a customer can order from (T-CATALOG-005): the
 * same branches as `GET /stores` for the point, so nothing found cannot be delivered.
 */
@Injectable()
export class ProductSearch {
  constructor(
    private readonly stores: PublicStores,
    private readonly catalog: CatalogQueries,
  ) {}

  async near(
    point: { lat: number; lng: number },
    query: string,
    marketId?: string,
  ): Promise<ProductSearchResult[]> {
    const serving = await this.stores.serving(point, { marketId });
    if (!serving) return [];
    const matches = await this.catalog.searchProducts([...serving.areas.keys()], query, LIMIT);
    const stores = await this.stores.list(
      serving,
      matches.map((m) => m.storeId),
    );
    return matches
      .map((m, i) => ({ store: stores[i]!, matchCount: m.matchCount, products: m.products }))
      .sort((a, b) => Number(b.store.openNow.open) - Number(a.store.openNow.open));
  }
}
