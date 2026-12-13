import { Module } from '@nestjs/common';
import { MerchantsModule } from '../merchants/merchants.module.js';
import { AdminSettlementsController } from './presentation/admin-settlements.controller.js';
import { CourierEarningsController } from './presentation/courier-earnings.controller.js';
import { MerchantSettlementsController } from './presentation/merchant-settlements.controller.js';
import { SettlementCoreModule } from './settlement-core.module.js';

/**
 * Settlement (T-SETTLEMENT-004, ADR-0038). Owns: settlement_runs, settlement_statements,
 * settlement_statement_lines, settlement_entry_claims, settlement_carries. Reads the ledger only
 * through LedgerSettlementReader and posts only through PostingService. Payouts are slice R6;
 * nothing here moves money.
 */
@Module({
  imports: [SettlementCoreModule, MerchantsModule],
  controllers: [
    AdminSettlementsController,
    MerchantSettlementsController,
    CourierEarningsController,
  ],
})
export class SettlementModule {}
