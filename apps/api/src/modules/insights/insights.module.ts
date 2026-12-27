import { Module } from '@nestjs/common';
import { DeliveryQueriesModule } from '../delivery/delivery.public.js';
import { GeoModule } from '../geo/geo.module.js';
import { IdentityModule } from '../identity/identity.module.js';
import { MerchantQueriesModule } from '../merchants/merchants.public.js';
import { OrderingQueriesModule } from '../ordering/ordering.public.js';
import { ReviewQueriesModule } from '../reviews/reviews.public.js';
import { ReportingModule } from '../reporting/reporting.public.js';
import { InsightsDocuments } from './application/insights-documents.service.js';
import { InsightsService } from './application/insights.service.js';
import { InsightsController } from './presentation/insights.controller.js';

/** Business figures for staff (T-WEB-020). Owns no table; reads through public contracts. */
@Module({
  imports: [
    IdentityModule,
    GeoModule,
    MerchantQueriesModule,
    OrderingQueriesModule,
    DeliveryQueriesModule,
    ReviewQueriesModule,
    ReportingModule,
  ],
  controllers: [InsightsController],
  providers: [InsightsService, InsightsDocuments],
})
export class InsightsModule {}
