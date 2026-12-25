import { Module } from '@nestjs/common';
import { MerchantsModule } from '../merchants/merchants.module.js';
import { FavouriteStores } from './application/favourite-stores.service.js';
import { FavouriteStoresController } from './presentation/favourite-stores.controller.js';

/**
 * Favourite stores (T-MOBILE-011). Part of the customers module; owns favourite_stores. Kept
 * apart so that importing CustomersModule (address snapshots) does not pull in merchants.
 */
@Module({
  imports: [MerchantsModule],
  controllers: [FavouriteStoresController],
  providers: [FavouriteStores],
})
export class FavouriteStoresModule {}
