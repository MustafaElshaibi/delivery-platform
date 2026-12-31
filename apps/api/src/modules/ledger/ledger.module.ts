import { Module } from '@nestjs/common';
import { ConfigurationCoreModule } from '../configuration/configuration.public.js';
import { FilesModule } from '../files/files.public.js';
import { IdentityModule } from '../identity/identity.module.js';
import { GeoModule } from '../geo/geo.module.js';
import { MerchantsModule } from '../merchants/merchants.module.js';
import { ReportingModule } from '../reporting/reporting.module.js';
import { CourierDirectory } from './application/party-directory.js';
import { CashDrawer } from './application/cash-drawer.js';
import { DebtRepayments } from './application/debt-repayments.js';
import { LedgerParties } from './application/ledger-parties.js';
import { PartyNames } from './application/party-names.js';
import { AdjustmentService } from './application/adjustment.service.js';
import { AdminAdjustmentsController } from './presentation/admin-adjustments.controller.js';
import { POSTING_RULE_GATE, PostingService } from './application/posting.service.js';
import { productionPostingGate } from './application/production-posting-gate.js';
import { PostingRulesReadiness } from './application/posting-rules-readiness.js';
import { APP_ENV } from '../../config/config.module.js';
import type { AppEnv } from '../../config/env.js';
import { LedgerService } from './application/ledger.service.js';
import { AccountingReportsService } from './application/accounting-reports.service.js';
import { LedgerReportsService } from './application/ledger-reports.service.js';
import { LedgerSettlementReader } from './application/ledger-settlement-reader.js';
import { FinanceReportsService } from './application/finance-reports.service.js';
import { AdminFinanceReportsController } from './presentation/admin-finance-reports.controller.js';
import { AdminLedgerReportsController } from './presentation/admin-ledger-reports.controller.js';
import { AdminAccountingController } from './presentation/admin-accounting.controller.js';
import { LedgerDocuments } from './application/ledger-documents.service.js';
import { AdminLedgerDocumentsController } from './presentation/admin-ledger-documents.controller.js';
import { LedgerStaffWork } from './application/staff-work.js';

/**
 * Ledger (D-013). Owns: ledger_accounts, ledger_transactions, ledger_entries.
 * Public contract: LedgerService in ledger.public.ts. No HTTP endpoints yet: postings come from
 * business modules once D-011/D-012 define the chart of accounts and posting rules.
 */
@Module({
  imports: [
    ConfigurationCoreModule,
    FilesModule,
    GeoModule,
    MerchantsModule,
    IdentityModule,
    ReportingModule,
  ],
  controllers: [
    AdminAccountingController,
    AdminLedgerReportsController,
    AdminFinanceReportsController,
    AdminAdjustmentsController,
    AdminLedgerDocumentsController,
  ],
  providers: [
    LedgerService,
    PostingService,
    {
      provide: POSTING_RULE_GATE,
      useFactory: (env: AppEnv) => productionPostingGate(env.NODE_ENV),
      inject: [APP_ENV],
    },
    PostingRulesReadiness,
    CashDrawer,
    DebtRepayments,
    AdjustmentService,
    CourierDirectory,
    PartyNames,
    LedgerParties,
    LedgerSettlementReader,
    AccountingReportsService,
    LedgerReportsService,
    FinanceReportsService,
    LedgerDocuments,
    LedgerStaffWork,
  ],
  exports: [
    LedgerService,
    PostingService,
    DebtRepayments,
    AdjustmentService,
    CourierDirectory,
    PartyNames,
    LedgerParties,
    LedgerSettlementReader,
  ],
})
export class LedgerModule {}
