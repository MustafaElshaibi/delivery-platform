import { Module } from '@nestjs/common';
import { DeliveryCoreModule } from '../delivery/delivery.public.js';
import { MerchantsModule } from '../merchants/merchants.module.js';
import { OrderingQueriesModule } from '../ordering/ordering.public.js';
import { AdminPayoutsController } from './presentation/admin-payouts.controller.js';
import { AdminSettlementReportsController } from './presentation/admin-settlement-reports.controller.js';
import { AdminSettlementsController } from './presentation/admin-settlements.controller.js';
import { CourierEarningStatementsController } from './presentation/courier-earnings.controller.js';
import { MerchantSettlementsController } from './presentation/merchant-settlements.controller.js';
import { AdminPayoutProvidersController } from './presentation/admin-payout-providers.controller.js';
import { PayoutWebhooksController } from './presentation/payout-webhooks.controller.js';
import { GeoModule } from '../geo/geo.module.js';
import { ReportingModule } from '../reporting/reporting.module.js';
import { LedgerModule } from '../ledger/ledger.module.js';
import { SettlementDocuments } from './application/settlement-documents.service.js';
import { SettlementStaffWork } from './application/staff-work.js';
import { SettlementCoreModule } from './settlement-core.module.js';

/**
 * Settlement (T-SETTLEMENT-004, ADR-0038). Owns: settlement_* tables and payout_destinations.
 * Reads the ledger only through LedgerSettlementReader and posts only through PostingService.
 * Manual payouts (R6) record and post what people did. Provider payouts (R7) go through the
 * PayoutProvider port: only the in-process fake exists and it is refused in production.
 */
@Module({
  imports: [
    LedgerModule,
    SettlementCoreModule,
    MerchantsModule,
    DeliveryCoreModule,
    OrderingQueriesModule,
    GeoModule,
    ReportingModule,
  ],
  controllers: [
    AdminSettlementsController,
    AdminPayoutsController,
    AdminPayoutProvidersController,
    AdminSettlementReportsController,
    MerchantSettlementsController,
    CourierEarningStatementsController,
    PayoutWebhooksController,
  ],
  providers: [SettlementDocuments, SettlementStaffWork],
})
export class SettlementModule {}
