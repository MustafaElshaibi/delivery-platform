import { Module } from '@nestjs/common';
import { ConfigurationCoreModule } from '../configuration/configuration.public.js';
import { FilesModule } from '../files/files.public.js';
import { MerchantsModule } from '../merchants/merchants.module.js';
import { MerchantQueriesModule } from '../merchants/merchants.public.js';
import { OrderingQueriesModule } from '../ordering/ordering.public.js';
import { PaymentsModule } from '../payments/payments.module.js';
import { ClaimDecisionsService } from './application/claim-decisions.service.js';
import { ClaimRecords } from './application/claim-records.js';
import { ClaimsService } from './application/claims.service.js';
import { AdminClaimsController } from './presentation/admin-claims.controller.js';
import {
  CourierClaimsController,
  CustomerClaimsController,
  MerchantClaimsController,
} from './presentation/claims.controllers.js';

/** Claims for wrong or missing items of delivered cash orders (T-PAYMENT-009). */
@Module({
  imports: [
    ConfigurationCoreModule,
    FilesModule,
    MerchantsModule,
    MerchantQueriesModule,
    OrderingQueriesModule,
    PaymentsModule,
  ],
  controllers: [
    CustomerClaimsController,
    MerchantClaimsController,
    CourierClaimsController,
    AdminClaimsController,
  ],
  providers: [ClaimRecords, ClaimsService, ClaimDecisionsService],
})
export class ClaimsModule {}
