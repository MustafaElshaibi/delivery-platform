import { Module } from '@nestjs/common';
import { WorkerMessagingModule } from '../../platform/messaging/worker-messaging.module.js';
import { PayoutExpiryJob } from './infrastructure/payout-expiry.job.js';
import { RunBuilderJob, RunBuildHandler } from './infrastructure/run-builder.job.js';
import { SettlementScheduler } from './infrastructure/settlement-scheduler.js';
import { SettlementCoreModule } from './settlement-core.module.js';

/** Worker-side settlement: the scheduler, the run builder and the payout proposal expiry. */
@Module({
  imports: [WorkerMessagingModule, SettlementCoreModule],
  providers: [SettlementScheduler, RunBuildHandler, RunBuilderJob, PayoutExpiryJob],
})
export class SettlementWorkerModule {}
