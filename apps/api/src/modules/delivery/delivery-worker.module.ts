import { Module } from '@nestjs/common';
import { WorkerMessagingModule } from '../../platform/messaging/worker-messaging.module.js';
import { DeliveryCoreModule } from './delivery-core.module.js';
import {
  DispatchConsumer,
  DispatchScheduler,
  DispatchSweeper,
} from './infrastructure/dispatch-jobs.js';

/** Worker-side delivery: dispatch start, offer expiry and the recovery sweep (D-008). */
@Module({
  imports: [WorkerMessagingModule, DeliveryCoreModule],
  providers: [DispatchScheduler, DispatchConsumer, DispatchSweeper],
})
export class DeliveryWorkerModule {}
