import { Module } from '@nestjs/common';
import { LedgerService } from './application/ledger.service.js';

/**
 * Ledger (D-013). Owns: ledger_accounts, ledger_transactions, ledger_entries.
 * Public contract: LedgerService in ledger.public.ts. No HTTP endpoints yet: postings come from
 * business modules once D-011/D-012 define the chart of accounts and posting rules.
 */
@Module({
  providers: [LedgerService],
  exports: [LedgerService],
})
export class LedgerModule {}
