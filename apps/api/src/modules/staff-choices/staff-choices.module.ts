import { Module } from '@nestjs/common';
import { DeliveryQueriesModule } from '../delivery/delivery.public.js';
import { GeoModule } from '../geo/geo.module.js';
import { IdentityModule } from '../identity/identity.module.js';
import { LedgerModule } from '../ledger/ledger.module.js';
import { MerchantsModule } from '../merchants/merchants.module.js';
import { OrderingQueriesModule } from '../ordering/ordering.public.js';
import { StaffChoices } from './application/staff-choices.service.js';
import { StaffChoicesController } from './presentation/staff-choices.controller.js';

/** The lists behind the pickers of the staff console (T-WEB-019). Owns no table. */
@Module({
  imports: [
    IdentityModule,
    GeoModule,
    MerchantsModule,
    DeliveryQueriesModule,
    LedgerModule,
    OrderingQueriesModule,
  ],
  controllers: [StaffChoicesController],
  providers: [StaffChoices],
})
export class StaffChoicesModule {}
