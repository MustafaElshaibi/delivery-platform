import { Module } from '@nestjs/common';
import { WorkerMessagingModule } from '../../platform/messaging/worker-messaging.module.js';
import { PayoutExecuteHandler } from './infrastructure/payout-execute.handler.js';
import { PayoutExpiryJob } from './infrastructure/payout-expiry.job.js';
import { PayoutReconciliationJob } from './infrastructure/payout-reconciliation.job.js';
import { PayoutWebhookApplyHandler } from './infrastructure/payout-webhook-apply.handler.js';
import { SettlementMetrics } from './infrastructure/settlement-metrics.js';
import { RunBuilderJob, RunBuildHandler } from './infrastructure/run-builder.job.js';
import { SettlementScheduler } from './infrastructure/settlement-scheduler.js';
import { SettlementCoreModule } from './settlement-core.module.js';

/**
 * Worker-side settlement: the scheduler, the run builder, the payout proposal expiry, the provider
 * call, the payout webhook apply and the payout reconciliation job (R7).
 */
@Module({
  imports: [WorkerMessagingModule, SettlementCoreModule],
  providers: [
    SettlementScheduler,
    RunBuildHandler,
    RunBuilderJob,
    PayoutExpiryJob,
    PayoutExecuteHandler,
    PayoutWebhookApplyHandler,
    PayoutReconciliationJob,
    SettlementMetrics,
  ],
})
export class SettlementWorkerModule {}
