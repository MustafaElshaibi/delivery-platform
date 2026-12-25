import { Module } from '@nestjs/common';
import { FilesModule } from '../files/files.module.js';
import { InventoryModule } from '../inventory/inventory.module.js';
import { MerchantsModule } from '../merchants/merchants.module.js';
import { CatalogQueries } from './application/catalog-queries.js';
import { CatalogImportService } from './application/catalog-import.service.js';
import { CatalogService } from './application/catalog.service.js';
import { ProductImageRemoval } from './application/product-image-removal.js';
import { ProductSearch } from './application/product-search.js';
import { AdminCatalogController } from './presentation/admin-catalog.controller.js';
import { CatalogImportController } from './presentation/catalog-import.controller.js';
import { MerchantCatalogController } from './presentation/merchant-catalog.controller.js';
import { PublicCatalogController } from './presentation/public-catalog.controller.js';
import { PublicSearchController } from './presentation/search.controller.js';

/**
 * Catalog (T-CATALOG-001/002). Owns: categories, products, product_variants,
 * product_option_groups, product_options. Products belong to branches; prices are minor units
 * of the branch's market currency. Public contract: catalog.public.ts (customer menu, line pricing).
 * Also serves GET /search (T-CATALOG-006): the branches come from merchants, the matches from here.
 */
@Module({
  imports: [MerchantsModule, InventoryModule, FilesModule],
  controllers: [
    MerchantCatalogController,
    CatalogImportController,
    AdminCatalogController,
    PublicCatalogController,
    PublicSearchController,
  ],
  providers: [
    CatalogService,
    CatalogImportService,
    CatalogQueries,
    ProductImageRemoval,
    ProductSearch,
  ],
  exports: [CatalogService, CatalogQueries],
})
export class CatalogModule {}
