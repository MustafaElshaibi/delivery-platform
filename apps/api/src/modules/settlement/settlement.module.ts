import { Module } from '@nestjs/common';
import { MerchantsModule } from '../merchants/merchants.module.js';
import { AdminPayoutsController } from './presentation/admin-payouts.controller.js';
import { AdminSettlementsController } from './presentation/admin-settlements.controller.js';
import { CourierEarningsController } from './presentation/courier-earnings.controller.js';
import { MerchantSettlementsController } from './presentation/merchant-settlements.controller.js';
import { SettlementCoreModule } from './settlement-core.module.js';

/**
 * Settlement (T-SETTLEMENT-004, ADR-0038). Owns: settlement_* tables and payout_destinations.
 * Reads the ledger only through LedgerSettlementReader and posts only through PostingService.
 * Payouts are manual (R6): the system records and posts what people did; it sends no money.
 */
@Module({
  imports: [SettlementCoreModule, MerchantsModule],
  controllers: [
    AdminSettlementsController,
    AdminPayoutsController,
    MerchantSettlementsController,
    CourierEarningsController,
  ],
})
export class SettlementModule {}
