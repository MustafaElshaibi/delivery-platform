import { Module } from '@nestjs/common';
import { MerchantsModule } from '../merchants/merchants.module.js';
import {
  AdminStoreAccountController,
  MerchantStoreAccountController,
} from './presentation/store-account.controllers.js';
import { StoreDebtCoreModule } from './store-debt-core.module.js';

@Module({
  imports: [StoreDebtCoreModule, MerchantsModule],
  controllers: [AdminStoreAccountController, MerchantStoreAccountController],
})
export class StoreDebtModule {}
