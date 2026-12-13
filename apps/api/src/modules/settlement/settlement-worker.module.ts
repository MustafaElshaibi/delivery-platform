import { Module } from '@nestjs/common';
import { WorkerMessagingModule } from '../../platform/messaging/worker-messaging.module.js';
import { RunBuilderJob, RunBuildHandler } from './infrastructure/run-builder.job.js';
import { SettlementScheduler } from './infrastructure/settlement-scheduler.js';
import { SettlementCoreModule } from './settlement-core.module.js';

/** Worker-side settlement (T-SETTLEMENT-004 R5): the scheduler and the run builder. */
@Module({
  imports: [WorkerMessagingModule, SettlementCoreModule],
  providers: [SettlementScheduler, RunBuildHandler, RunBuilderJob],
})
export class SettlementWorkerModule {}
