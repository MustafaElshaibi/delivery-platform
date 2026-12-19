import { Module } from '@nestjs/common';
import { ConfigurationCoreModule } from '../configuration/configuration.public.js';
import { FilesModule } from '../files/files.public.js';
import { AdjustmentService } from './application/adjustment.service.js';
import { AdminAdjustmentsController } from './presentation/admin-adjustments.controller.js';
import { PostingService } from './application/posting.service.js';
import { LedgerService } from './application/ledger.service.js';
import { AccountingReportsService } from './application/accounting-reports.service.js';
import { LedgerReportsService } from './application/ledger-reports.service.js';
import { LedgerSettlementReader } from './application/ledger-settlement-reader.js';
import { AdminLedgerReportsController } from './presentation/admin-ledger-reports.controller.js';
import { AdminAccountingController } from './presentation/admin-accounting.controller.js';

/**
 * Ledger (D-013). Owns: ledger_accounts, ledger_transactions, ledger_entries.
 * Public contract: LedgerService in ledger.public.ts. No HTTP endpoints yet: postings come from
 * business modules once D-011/D-012 define the chart of accounts and posting rules.
 */
@Module({
  imports: [ConfigurationCoreModule, FilesModule],
  controllers: [
    AdminAccountingController,
    AdminLedgerReportsController,
    AdminAdjustmentsController,
  ],
  providers: [
    LedgerService,
    PostingService,
    AdjustmentService,
    LedgerSettlementReader,
    AccountingReportsService,
    LedgerReportsService,
  ],
  exports: [LedgerService, PostingService, AdjustmentService, LedgerSettlementReader],
})
export class LedgerModule {}
