import { Module } from '@nestjs/common';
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
  controllers: [AdminAccountingController, AdminLedgerReportsController],
  providers: [
    LedgerService,
    PostingService,
    LedgerSettlementReader,
    AccountingReportsService,
    LedgerReportsService,
  ],
  exports: [LedgerService, PostingService, LedgerSettlementReader],
})
export class LedgerModule {}
