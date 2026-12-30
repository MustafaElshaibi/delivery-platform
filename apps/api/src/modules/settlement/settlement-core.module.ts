import { Module } from '@nestjs/common';
import { APP_ENV } from '../../config/config.module.js';
import type { AppEnv } from '../../config/env.js';
import { ConfigurationCoreModule } from '../configuration/configuration.public.js';
import { FilesModule } from '../files/files.public.js';
import { GeoModule } from '../geo/geo.module.js';
import { OutgoingMoneyModule } from '../outgoing-money/outgoing-money.public.js';
import { OrderingQueriesModule } from '../ordering/ordering.public.js';
import { PayoutOutgoingWaiting } from './infrastructure/payout-outgoing-waiting.js';
import { LedgerModule } from '../ledger/ledger.module.js';
import { CollectionService } from './application/collection.service.js';
import { PayoutDestinationService } from './application/payout-destination.service.js';
import { PayoutReadService } from './application/payout-read.service.js';
import { PayoutService } from './application/payout.service.js';
import { PayoutWaiting } from './application/payout-waiting.service.js';
import { RunSchedulingService } from './application/run-scheduling.service.js';
import { SettlementInvariantService } from './application/settlement-invariant.service.js';
import { SettlementReadService } from './application/settlement-read.service.js';
import { SettlementReportsService } from './application/settlement-reports.service.js';
import { StatementApprovalService } from './application/statement-approval.service.js';
import { PayoutProviderService } from './application/payout-provider.service.js';
import { PayoutProviderAccountService } from './application/payout-provider-account.service.js';
import { PAYOUT_PROVIDER } from './application/payout-provider.token.js';
import { PayoutReconciliationService } from './application/payout-reconciliation.service.js';
import { PayoutReturnService } from './application/payout-return.service.js';
import { PayoutWebhookApplyService } from './application/payout-webhook-apply.service.js';
import { PayoutWebhookInboxService } from './application/payout-webhook-inbox.service.js';
import { StatementBuilderService } from './application/statement-builder.service.js';
import { FakeSandboxPayoutAdapter } from './infrastructure/fake-sandbox-payout.adapter.js';

const SERVICES = [
  StatementBuilderService,
  StatementApprovalService,
  RunSchedulingService,
  SettlementReadService,
  SettlementReportsService,
  SettlementInvariantService,
  PayoutDestinationService,
  PayoutService,
  PayoutWaiting,
  CollectionService,
  PayoutReadService,
  PayoutProviderService,
  PayoutReconciliationService,
  PayoutReturnService,
  PayoutProviderAccountService,
  PayoutWebhookInboxService,
  PayoutWebhookApplyService,
];

/** The settlement use cases, shared by the API (SettlementModule) and the worker. */
@Module({
  imports: [
    LedgerModule,
    GeoModule,
    ConfigurationCoreModule,
    FilesModule,
    OutgoingMoneyModule,
    OrderingQueriesModule,
  ],
  providers: [
    ...SERVICES,
    PayoutOutgoingWaiting,
    {
      // The only payout provider that exists is the in-process fake (D-041); it is refused in
      // production by the environment schema and again by the adapter itself.
      provide: PAYOUT_PROVIDER,
      inject: [APP_ENV],
      useFactory: (env: AppEnv) =>
        env.PAYOUT_PROVIDER === 'fake-sandbox' ? new FakeSandboxPayoutAdapter(env) : null,
    },
  ],
  exports: [...SERVICES, PAYOUT_PROVIDER],
})
export class SettlementCoreModule {}
