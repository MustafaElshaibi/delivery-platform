import { Module } from '@nestjs/common';
import { WorkerMessagingModule } from '../../platform/messaging/worker-messaging.module.js';
import { DeliveryCoreModule } from './delivery-core.module.js';
import { CashReconciliationSweeper } from './infrastructure/cash-reconciliation-job.js';
import {
  DispatchConsumer,
  DispatchScheduler,
  DispatchSweeper,
} from './infrastructure/dispatch-jobs.js';
import { DeliveryMetrics } from './infrastructure/delivery-metrics.js';

/**
 * Worker-side delivery: dispatch start, offer expiry and the recovery sweep (D-008); the daily
 * courier cash reconciliation (T-SETTLEMENT-003).
 */
@Module({
  imports: [WorkerMessagingModule, DeliveryCoreModule],
  providers: [
    DispatchScheduler,
    DispatchConsumer,
    DispatchSweeper,
    CashReconciliationSweeper,
    DeliveryMetrics,
  ],
})
export class DeliveryWorkerModule {}
