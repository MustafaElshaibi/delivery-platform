import { Module } from '@nestjs/common';
import { LedgerModule } from '../ledger/ledger.module.js';
import { MerchantsModule } from '../merchants/merchants.module.js';
import { SettlementInvariantService } from './application/settlement-invariant.service.js';
import { SettlementReadService } from './application/settlement-read.service.js';
import { StatementBuilderService } from './application/statement-builder.service.js';
import { AdminSettlementsController } from './presentation/admin-settlements.controller.js';
import { CourierEarningsController } from './presentation/courier-earnings.controller.js';
import { MerchantSettlementsController } from './presentation/merchant-settlements.controller.js';

/**
 * Settlement (T-SETTLEMENT-004, ADR-0038). Owns: settlement_runs, settlement_statements,
 * settlement_statement_lines, settlement_entry_claims, settlement_carries. Reads the ledger only
 * through LedgerSettlementReader. Slice R4: statements and read APIs; nothing moves money.
 */
@Module({
  imports: [LedgerModule, MerchantsModule],
  controllers: [
    AdminSettlementsController,
    MerchantSettlementsController,
    CourierEarningsController,
  ],
  providers: [StatementBuilderService, SettlementReadService, SettlementInvariantService],
})
export class SettlementModule {}
