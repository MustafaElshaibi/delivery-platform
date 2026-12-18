import { Module } from '@nestjs/common';
import { ConfigurationCoreModule } from '../configuration/configuration.public.js';
import { GeoModule } from '../geo/geo.module.js';
import { LedgerModule } from '../ledger/ledger.module.js';
import { CollectionService } from './application/collection.service.js';
import { PayoutDestinationService } from './application/payout-destination.service.js';
import { PayoutReadService } from './application/payout-read.service.js';
import { PayoutService } from './application/payout.service.js';
import { RunSchedulingService } from './application/run-scheduling.service.js';
import { SettlementInvariantService } from './application/settlement-invariant.service.js';
import { SettlementReadService } from './application/settlement-read.service.js';
import { StatementApprovalService } from './application/statement-approval.service.js';
import { StatementBuilderService } from './application/statement-builder.service.js';

const SERVICES = [
  StatementBuilderService,
  StatementApprovalService,
  RunSchedulingService,
  SettlementReadService,
  SettlementInvariantService,
  PayoutDestinationService,
  PayoutService,
  CollectionService,
  PayoutReadService,
];

/** The settlement use cases, shared by the API (SettlementModule) and the worker. */
@Module({
  imports: [LedgerModule, GeoModule, ConfigurationCoreModule],
  providers: SERVICES,
  exports: SERVICES,
})
export class SettlementCoreModule {}
