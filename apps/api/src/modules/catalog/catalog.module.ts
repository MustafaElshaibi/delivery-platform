import { Module } from '@nestjs/common';
import { InventoryModule } from '../inventory/inventory.module.js';
import { MerchantsModule } from '../merchants/merchants.module.js';
import { CatalogService } from './application/catalog.service.js';
import { AdminCatalogController } from './presentation/admin-catalog.controller.js';
import { MerchantCatalogController } from './presentation/merchant-catalog.controller.js';

/**
 * Catalog (T-CATALOG-001/002). Owns: categories, products, product_variants,
 * product_option_groups, product_options. Products belong to branches; prices are minor units
 * of the branch's market currency. Public browse arrives with T-CATALOG-004.
 */
@Module({
  imports: [MerchantsModule, InventoryModule],
  controllers: [MerchantCatalogController, AdminCatalogController],
  providers: [CatalogService],
  exports: [CatalogService],
})
export class CatalogModule {}
